const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const { PGlite }=require('@electric-sql/pglite');

test('atomic publication protects old reads, fences stale leases, supports rollback and idempotent retry',async()=>{
  const db=new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.strikes(id uuid primary key default gen_random_uuid(),date date,region text,category text,
        provider text,display_time text,data_source text,status text,updated_at timestamptz,duration_hours text,
        strike_windows jsonb,guarantee_windows jsonb,affected_lines jsonb);
      create table public.feedback(id uuid primary key default gen_random_uuid(),content text);`);
    for(const file of ['20261003190000_strike_sources_and_sync_runs','20261004134223_sync_reconciliation_and_feedback','20261004142222_external_strike_timing','20261218195500_atomic_strike_publication']){
      await db.exec(fs.readFileSync(__dirname+'/../supabase/migrations/'+file+'.sql','utf8'));
    }
    const query=async(sql,args=[])=>(await db.query(sql,args)).rows;
    const start=async()=> (await query("select id, (started_at at time zone 'Europe/Rome')::date::text as day from begin_strike_sync()"))[0];
    const publish=(batch,rows,history=[1])=>query("select publish_strike_snapshot($1,$2,$3,10,0,'[]') retired",
      [batch.id,JSON.stringify(rows),JSON.stringify({day:batch.day,upcoming:[1],history,pages:[{},{}]})]);
    const one=await start();
    const row=i=>({provider:'one',date:one.day,region:'MILANO',category:'TRAIN',status:'CONFIRMED',source_key:String(i).padStart(64,'0'),data_source:'MIT_PRIMARY',raw_payload:{sourceKey:String(i).padStart(64,'0')}});
    const rows=Array.from({length:10},(_,i)=>row(i));
    const visible=()=>query("select id,status,provider,source_key from strikes where status<>'STALE' order by source_key");
    await assert.rejects(publish(one,rows,[]),/Incomplete/);
    await assert.rejects(publish(one,[row(1),row(1)]),/cannot affect row/);
    assert.deepEqual(await visible(),[]);
    await publish(one,rows);
    const old=await visible();
    await assert.rejects(publish(one,rows),/superseded/);
    const two=await start();
    await assert.rejects(publish(two,[{...row(1),provider:'bad'}]),/retirements/);
    assert.deepEqual(await visible(),old);
    await publish(two,[{...row(0),provider:'new'},...rows.slice(2),row(11)]);
    const after=await visible();
    assert.equal(after[0].id,old[0].id);
    assert.equal(after[0].provider,'new');
    assert.equal(after.length,10);
    await assert.rejects(query('select revert_strike_snapshot($1)',[one.id]),/non-current/);
    await query('select revert_strike_snapshot($1)',[two.id]);
    assert.deepEqual(await visible(),old);
    const three=await start();
    await publish(three,rows);
    assert.deepEqual(await visible(),old);
    const four=await start();
    await db.exec("update strike_sync_runs set started_at=now()-interval '10 minutes' where status='running'");
    await assert.rejects(publish(four,rows),/Expired/);
    assert.deepEqual(await visible(),old);
    assert.equal((await query("select has_function_privilege('anon','publish_strike_snapshot(uuid,jsonb,jsonb,int,int,jsonb)','execute') as granted"))[0].granted,false);
  } finally {await db.close();}
});
