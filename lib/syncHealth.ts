export const SYNC_LEASE_MS = 6 * 60_000;
// Daily cron plus delivery slack: a success older than this is overdue.
export const FRESH_MS = 26 * 3600_000;

export function syncHealth(latest: { status: string; started_at: string } | null, lastSuccess?: string | null, now = Date.now()) {
  const stale = !lastSuccess || !Number.isFinite(Date.parse(lastSuccess)) || now - Date.parse(lastSuccess) > FRESH_MS;
  const timedOut = latest?.status === 'running' && (!Number.isFinite(Date.parse(latest.started_at)) || now - Date.parse(latest.started_at) > SYNC_LEASE_MS);
  return { healthy: !stale && !timedOut && latest?.status !== 'failed', stale, timedOut: Boolean(timedOut) };
}

// How long the last successful snapshot is still shown after later runs fail.
// Strikes in Italian essential services need at least ten days' notice, so a
// snapshot this old still holds every strike due in the coming week; the page
// says how old it is (syncHealth stays false) instead of going down.
export const SERVE_CEILING_MS = 72 * 3600_000;

export function syncServeable(lastSuccess?: string | null, now = Date.now()) {
  const at = lastSuccess ? Date.parse(lastSuccess) : NaN;
  return Number.isFinite(at) && now - at <= SERVE_CEILING_MS;
}

// A running job has not recorded its warnings yet. Keep the last completed
// result's quality instead of advertising a blank in-progress result as clean.
export function syncDataQuality(healthy:boolean,latest:{status:string;warning_count:number;unknown_timing:number|null}|null,lastSuccess:typeof latest) {
  if(!healthy)return 'UNAVAILABLE';
  const result=latest?.status==='running'?lastSuccess:latest;
  return !result||result.warning_count||result.unknown_timing?'PARTIAL':'NO_RECORDED_ISSUES';
}
