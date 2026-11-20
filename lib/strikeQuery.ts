import { createClient } from '@supabase/supabase-js';
import { resolveCity } from './cities';
import { unstable_cache } from 'next/cache';
import { connection } from 'next/server';
import { syncHealth, syncServeable } from './syncHealth';
import { withOfficialRecord } from './officialStrikeRecord';

export function serverDatabase(options:{fresh?:boolean}={}) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Missing server Supabase configuration');
  return createClient(url, key, { auth: { persistSession: false },...(options.fresh?{global:{fetch:(input,init)=>fetch(input,{...init,cache:'no-store'})}}:{}) });
}

export function romeToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

const cachedCityStrikes = unstable_cache(async (tag: string, startDate: string) => {
  const city = resolveCity(tag);
  if (!city) throw new Error('Unsupported city');
  const aliases = [...new Set([city.tag, city.slug, city.en, city.en.toLowerCase(), city.zh, 'NATIONAL', '国家的', 'nazionale'])];
  const db = serverDatabase();
  const records = [];
  for (let offset = 0; offset < 10000; offset += 1000) {
    const { data, error } = await db.from('strikes').select('id,date,category,provider,region,status,display_time,duration_hours,strike_windows,guarantee_windows,affected_lines,data_source,source_url,source_key,timing_evidence,raw_payload,last_seen_at').gte('date', startDate).in('region', aliases).neq('status', 'STALE').order('date').order('id').range(offset, offset + 999);
    if (error) throw new Error(`Cannot read strikes: ${error.message}`);
    records.push(...(data || []).map(withOfficialRecord));
    if (!data || data.length < 1000) return records;
  }
  throw new Error('Strike query exceeded pagination bound; refusing to return truncated data');
}, ['city-strikes-v4'], { revalidate: 600, tags: ['strikes'] });

// Validate freshness outside the cache: a failed background refresh must not
// allow stale cached data to masquerade as a healthy synchronization.
export async function readSyncState() {
  // Establish request-time rendering before the SDK can catch Next's dynamic
  // control-flow exception and turn it into an apparent database failure.
  await connection();
  // Next can cache auto GETs during prerendering across builds. This health
  // read must observe recovery/failure immediately, outside the row cache.
  const db = serverDatabase({fresh:true});
  const [latest, success] = await Promise.all([
    db.from('strike_sync_runs').select('status,started_at').order('started_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('strike_sync_runs').select('completed_at').eq('status', 'success').order('completed_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (latest.error || success.error) throw new Error('Strike synchronization status unavailable');
  const lastSuccessfulSync = success.data?.completed_at as string | undefined;
  return { healthy: syncHealth(latest.data, lastSuccessfulSync).healthy, serveable: syncServeable(lastSuccessfulSync), lastSuccessfulSync };
}

// One failed run must not take the site down: the last successful snapshot
// is served for up to SERVE_CEILING_MS, and pages say how old it is when
// readSyncState().healthy is false. Past that, or when the state cannot be
// read, there is no data rather than old data passed off as current.
export async function readCityStrikes(tag: string, startDate: string) {
  const state = await readSyncState();
  if (!state.serveable) throw new Error('Strike synchronization is unavailable or outdated');
  return cachedCityStrikes(tag, startDate);
}

// Widgets can show saved announcements while a primary-source refresh fails,
// provided the response explicitly carries the real last-success timestamp.
export async function readSavedCityStrikeSnapshot(tag: string, startDate: string) {
  const state = await readSyncState();
  if (!state.lastSuccessfulSync || !Number.isFinite(Date.parse(state.lastSuccessfulSync))) throw new Error('No successful strike synchronization');
  return { ...state, records: await cachedCityStrikes(tag, startDate) };
}
