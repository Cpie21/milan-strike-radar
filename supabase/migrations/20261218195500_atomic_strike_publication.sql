-- Only public MIT data. Retain the preimage for every affected row, including
-- retired rows. No changes to ids referenced by doodles or other subscribers.
create table public.strike_publications (
  run_id uuid primary key references public.strike_sync_runs(id),
  window_start date not null, window_end date not null,
  archive jsonb not null, before_rows jsonb not null, added_ids uuid[] not null,
  published_at timestamptz not null default now(), reverted_at timestamptz
);
alter table public.strike_publications enable row level security;
revoke all on public.strike_publications from public, anon, authenticated;
grant select,insert,update on public.strike_publications to service_role;

create function public.publish_strike_snapshot(
  batch_id uuid, payload jsonb, evidence jsonb, fetched_count int,
  unknown_count int, run_warnings jsonb
) returns integer language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  started timestamptz; today date; previous_rows jsonb; inserted uuid[];
  old_count integer; retired_count integer; num integer;
begin
  perform pg_advisory_xact_lock(107042026);
  select r.started_at into started from strike_sync_runs r where id=batch_id and status='running' for update;
  if started is null or started < clock_timestamp()-interval '6 minutes' then
    raise exception 'Expired or superseded publication';
  end if;
  today := (started at time zone 'Europe/Rome')::date;
  num := jsonb_array_length(payload);
  if coalesce(num,0)=0 or coalesce(fetched_count,0)<=0 or
     coalesce(jsonb_array_length(evidence->'upcoming'),0)=0 or
     coalesce(jsonb_array_length(evidence->'history'),0)=0 or
     coalesce(jsonb_array_length(evidence->'pages'),0)<2 or
     (evidence->>'day') is distinct from today::text then
    raise exception 'Incomplete MIT snapshot';
  end if;
  if exists(select from jsonb_to_recordset(payload) x(source_key text, date date, region text, category text, data_source text, status text, raw_payload jsonb)
    where x.source_key is null or x.source_key !~ '^[0-9a-f]{64}$' or x.date is null or nullif(x.region,'') is null
       or nullif(x.category,'') is null or x.data_source is distinct from 'MIT_PRIMARY'
       or coalesce(x.status,'') not in ('CONFIRMED','UNCERTAIN','REQUIRES_DETAIL','CANCELLED')
       or x.raw_payload->>'sourceKey' is distinct from x.source_key) then
    raise exception 'Invalid MIT publication row';
  end if;

  -- Current production has no unsourced records in scope. Never silently
  -- replace or duplicate an ambiguous legacy identity.
  if exists(select from strikes where date>=today-7 and source_key is null and data_source='MIT_PRIMARY' and status<>'STALE') then
    raise exception 'Legacy MIT identity needs review';
  end if;
  select coalesce(jsonb_agg(to_jsonb(s)),'[]'),
    count(*) filter(where s.date between today-7 and today+90 and s.data_source='MIT_PRIMARY' and s.status in ('CONFIRMED','UNCERTAIN','REQUIRES_DETAIL'))
    into previous_rows,old_count from strikes s
    where (s.date between today-7 and today+90 and s.data_source='MIT_PRIMARY' and s.status<>'STALE')
    or exists(select from jsonb_to_recordset(payload) x(source_key text,date date,region text,category text)
      where (x.source_key,x.date,x.region,x.category)=(s.source_key,s.date,s.region,s.category));

  with changed as (
    insert into strikes as dest(source_key,date,region,category,provider,status,display_time,duration_hours,
      strike_windows,guarantee_windows,affected_lines,data_source,source_url,raw_payload,timing_evidence,last_seen_at,updated_at)
    select x.source_key,x.date,x.region,x.category,x.provider,x.status,x.display_time,x.duration_hours,
      x.strike_windows,x.guarantee_windows,x.affected_lines,x.data_source,x.source_url,x.raw_payload,x.timing_evidence,started,now()
      from jsonb_populate_recordset(null::strikes,payload) x
    on conflict(source_key,date,region,category) do update set
      provider=excluded.provider,status=excluded.status,display_time=excluded.display_time,duration_hours=excluded.duration_hours,
      strike_windows=excluded.strike_windows,guarantee_windows=excluded.guarantee_windows,affected_lines=excluded.affected_lines,
      data_source=excluded.data_source,source_url=excluded.source_url,raw_payload=excluded.raw_payload,
      timing_evidence=excluded.timing_evidence,last_seen_at=started,updated_at=now()
    returning dest.id
  ) select coalesce(array_agg(id),'{}') into inserted from changed
    where not exists(select from jsonb_array_elements(previous_rows) a where (a->>'id')::uuid=changed.id);

  retired_count := finish_strike_sync(batch_id,today-7,today+90,fetched_count,num,unknown_count,run_warnings);
  if retired_count>greatest(5,old_count*0.25) or (old_count>0 and retired_count=old_count)
     or started < clock_timestamp()-interval '6 minutes' then
    raise exception 'Publication blocked: unexpected retirements (%) or lease expired',retired_count;
  end if;
  insert into strike_publications(run_id,window_start,window_end,archive,before_rows,added_ids)
    values(batch_id,today-7,today+90,evidence,previous_rows,inserted);
  return retired_count;
end;
$$;

-- Revert only the most recent complete publication. Restore the original
-- success timestamp rather than advancing freshness on a rollback.
create function public.revert_strike_snapshot(batch_id uuid)
returns void language plpgsql security invoker set search_path=public,pg_temp as $$
declare release strike_publications;
begin
  perform pg_advisory_xact_lock(107042026);
  select * into release from strike_publications where run_id=batch_id and reverted_at is null for update;
  if not found or exists(select from strike_sync_runs where status='running')
     or batch_id is distinct from (select id from strike_sync_runs where status='success' order by completed_at desc limit 1) then
    raise exception 'Cannot revert non-current publication';
  end if;
  update strikes set status='STALE',updated_at=now() where id=any(release.added_ids);
  update strikes s set provider=x.provider,status=x.status,display_time=x.display_time,duration_hours=x.duration_hours,
    strike_windows=x.strike_windows,guarantee_windows=x.guarantee_windows,affected_lines=x.affected_lines,
    data_source=x.data_source,source_url=x.source_url,raw_payload=x.raw_payload,timing_evidence=x.timing_evidence,
    last_seen_at=x.last_seen_at,updated_at=x.updated_at
    from jsonb_populate_recordset(null::strikes,release.before_rows) x where x.id=s.id;
  update strike_publications set reverted_at=now() where run_id=batch_id;
  update strike_sync_runs set status='failed',error='Publication rolled back' where id=batch_id;
end;
$$;
revoke all on function public.publish_strike_snapshot(uuid,jsonb,jsonb,int,int,jsonb), public.revert_strike_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.publish_strike_snapshot(uuid,jsonb,jsonb,int,int,jsonb), public.revert_strike_snapshot(uuid) to service_role;
