import { attachFollowUpPlans } from '../../../../lib/recordFollowUp';
import { preserveHistoricalEvidence } from '../../../../lib/strikeHistory';
import { propagatePrimaryLifecycle } from '../../../../lib/strikeLifecycle';
import { optionalSyncStage } from '../../../../lib/syncStageBudget';
import { attachLineImpacts } from '../../../../lib/lineImpact';
import { revalidatePath, revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { fetchAndFilter, fetchRecentRows, syncDateWindow, transformRows, upsertToSupabase, auditSourceCoverage, type StrikeRecord, type RawStrikeRow } from '../../../../lib/strikeSync';
import { serverDatabase } from '../../../../lib/strikeQuery';
import { enrichStrikeTiming } from '../../../../lib/strikeEnrichment';
import { reviewStrikeSemantics } from '../../../../lib/strikeSemanticReview';
import { enrichTransitScope, enrichScheduledServiceTimes, enrichPotentialRouteCatalogs } from '../../../../lib/transitEnrichment';
import { CITIES, cityPath } from '../../../../lib/cities';
import type { MitAcquisition } from '../../../../lib/mitRelay';

export { fetchAndFilter, fetchRecentRows, transformRows, upsertToSupabase };
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: Request): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET;
  if (!secret && process.env.NODE_ENV === 'production') {
    return NextResponse.json({ error: 'Sync authorization is not configured' }, { status: 503 });
  }
  if (secret && request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const optionalDeadline=Date.now()+250000; // reserve at least 50s for database writes/log closure
  let runId: string | undefined;
  try {
    const db = serverDatabase({fresh:true});
    const { data: runs, error: startError } = await db.rpc('begin_strike_sync');
    if (startError) throw new Error(`Cannot record sync run: ${startError.message}; apply migration first`);
    const run = runs?.[0];
    if (!run) return NextResponse.json({ success: false, error: 'A synchronization is already running' }, { status: 409 });
    runId = run.id;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(run.started_at));
    const window = syncDateWindow(today);
    const acquisition:MitAcquisition[]=[];
    const acquired=(receipt:MitAcquisition)=>{acquisition.push(receipt);};
    const evidence = {day:today, pages:acquisition, upcoming:[] as RawStrikeRow[], history:[] as RawStrikeRow[]};
    const [upcoming, recent] = await Promise.all([
      fetchAndFilter(today,acquired,evidence.upcoming), fetchRecentRows(today,acquired,evidence.history),
    ]);
    const known = new Set(recent.map(r=>r.sourceKey));
    if (!recent.length || !upcoming.length || upcoming.some(r =>
      r.date.split('/').reverse().join('-') <= window.end && !known.has(r.sourceKey))) {
      throw new Error('MIT views incomplete or inconsistent; publication blocked');
    }
    const rawRows = [...upcoming, ...recent];
    let records:StrikeRecord[] = (await transformRows(rawRows)).map(record => ({ ...record, last_seen_at: run.started_at }));
    const warnings: string[] = [];
    // Future facts are always rechecked. Past operational snapshots may survive
    // a source outage only when the exact identity and MIT declaration match.
    const {data:prior,error:priorError}=await db.from('strikes').select('source_key,date,region,category,provider,status,display_time,duration_hours,strike_windows,guarantee_windows,affected_lines,data_source,raw_payload,timing_evidence').gte('date',window.start).limit(1000);
    if ((priorError || prior?.length === 1000) && records.some(r => r.date < today)) throw new Error('Historical evidence lookup incomplete; refusing to overwrite past records');
    if(priorError || prior?.length===1000)warnings.push('Previous notice address lookup incomplete; current indexes still checked');
    const enrichment = await optionalSyncStage('operator notices',optionalDeadline,100000,warnings,()=>enrichStrikeTiming(records,warnings,new Date(),Math.min(Date.now()+90000,optionalDeadline),prior || []),()=>{

      records=records.map(r=>r.timing_evidence?.fields?{...r,timing_evidence:{...r.timing_evidence,fields:{...r.timing_evidence.fields,noticeDiscovery:{checkedAt:new Date().toISOString(),status:'UNAVAILABLE' as const,sources:[]}}}}:r);
      return { records, enriched: 0, sourcesChecked: 0, conflicts: 0 };
    });
    records = enrichment.records;
    const transit = await optionalSyncStage('guarantees and route validation',optionalDeadline,45000,warnings,()=>enrichTransitScope(records,warnings),()=>{
      warnings.push('Operator guarantee / route enrichment unavailable');
      return {records,profilesApplied:0,routeCatalogs:0};
    });
    records = transit.records;
    const semantic = await optionalSyncStage('semantic QA',optionalDeadline,40000,warnings,()=>reviewStrikeSemantics(records,rawRows,db,warnings,new Date(),{deadline:Math.min(Date.now()+30000,optionalDeadline)}),()=>({records,stats:{failed:1},enabled:false}));
    records=semantic.records;
    const schedules=await optionalSyncStage('scheduled times',optionalDeadline,105000,warnings,()=>enrichScheduledServiceTimes(records,warnings),()=>({records,complete:0,feeds:0}));
    const memberships=await optionalSyncStage('route membership',optionalDeadline,85000,warnings,()=>enrichPotentialRouteCatalogs(schedules.records,warnings),()=>({records:schedules.records,catalogs:0,projected:0}));
    records=attachFollowUpPlans(attachLineImpacts(propagatePrimaryLifecycle(preserveHistoricalEvidence(memberships.records,prior || [],today),prior || [])));
    // The combined register status withdraws the old schedule, but does not
    // distinguish cancellation from postponement. Never export a definite
    // cancellation or recover old clocks from optional enrichment for it.
    records=records.map(record=>record.timing_evidence?.fields?.lifecycle?.value.action==='CHANGED'
      ? {...record,status:'UNCERTAIN',strike_windows:[],guarantee_windows:[]} : record);
    const coverage=auditSourceCoverage(rawRows,records);
    if(coverage.issues.some(issue=>issue.startsWith('Unmodeled passenger'))) {
      throw new Error('Incomplete passenger coverage; publication blocked');
    }
    warnings.push(...coverage.issues);
    const upserted = records.length;
    const unknownTiming = records.filter(record => record.status !== 'CANCELLED' && !record.strike_windows.length && !record.timing_evidence?.windows.length).length;
    const { data: retired, error: finishError } = await db.rpc('publish_strike_snapshot', {
      batch_id:runId, payload:records, evidence, fetched_count:rawRows.length, unknown_count:unknownTiming, run_warnings:warnings,
    });
    if (finishError) throw new Error('Cannot publish MIT snapshot: '+finishError.message);
    // A committed release is already readable under its new cache key.
    try {
      CITIES.forEach(city => revalidatePath(cityPath(city.tag)));
      revalidatePath('/[region]', 'page');
      revalidatePath('/api/strikes');
      revalidatePath('/api/calendar');
      revalidateTag('strikes', { expire: 0 });
    } catch { console.warn('[sync-strikes] cache invalidation deferred',runId); }
    console.log('[sync-strikes]', JSON.stringify({ runId, acquisition, fetched: rawRows.length, upserted, unknownTiming, retired, coverage, enriched: enrichment.enriched, sourcesChecked: enrichment.sourcesChecked, conflicts: enrichment.conflicts, semantic:semantic.stats, semanticEnabled:semantic.enabled, verification:'verification' in enrichment?enrichment.verification:undefined, warnings }));
    return NextResponse.json({ success: true, runId, acquisition, fetched: rawRows.length, upserted, unknownTiming, retired, coverage, enriched: enrichment.enriched, sourcesChecked: enrichment.sourcesChecked, conflicts: enrichment.conflicts, transit:{profilesApplied:transit.profilesApplied,routeCatalogs:transit.routeCatalogs,serviceSchedules:schedules.complete,scheduleFeeds:schedules.feeds,membershipCatalogs:memberships.catalogs,membershipProjections:memberships.projected},semantic:semantic.stats, semanticEnabled:semantic.enabled, verification:'verification' in enrichment?enrichment.verification:undefined, warningCount: warnings.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[sync-strikes] Error:', message);
    if (runId) {
      await serverDatabase().from('strike_sync_runs').update({ status: 'failed', completed_at: new Date().toISOString(), error: message }).eq('id', runId).eq('status', 'running');
    }
    return NextResponse.json({ success: false, error: 'Strike synchronization failed; check the sync run log' }, { status: 500 });
  }
}
