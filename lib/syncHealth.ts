import { addDaysIso, romeTodayIso } from './romeDate';

export const SYNC_LEASE_MS = 6 * 60_000;
// Daily cron plus delivery slack: a success older than this is overdue.
export const FRESH_MS = 26 * 3600_000;

export function syncHealth(latest: { status: string; started_at: string } | null, lastSuccess?: string | null, now = Date.now()) {
  const stale = !lastSuccess || !Number.isFinite(Date.parse(lastSuccess)) || now - Date.parse(lastSuccess) > FRESH_MS;
  const timedOut = latest?.status === 'running' && (!Number.isFinite(Date.parse(latest.started_at)) || now - Date.parse(latest.started_at) > SYNC_LEASE_MS);
  return { healthy: !stale && !timedOut && latest?.status !== 'failed', stale, timedOut: Boolean(timedOut) };
}

// Announcements can change while a refresh is down. Keep the age visible.
export function syncCoverageEnd(startedAt?: string | null) {
  if (!startedAt || !Number.isFinite(Date.parse(startedAt))) return undefined;
  // Match the acquisition window, even across a Rome midnight or a DST change.
  return addDaysIso(romeTodayIso(new Date(startedAt)), 90);
}

export const SERVE_CEILING_MS = 72 * 3600_000;

export function syncServeable(lastSuccess?: string | null, now = Date.now()) {
  const at = lastSuccess ? Date.parse(lastSuccess) : NaN;
  return Number.isFinite(at) && at <= now && now - at <= SERVE_CEILING_MS;
}

// A running job has not recorded its warnings yet. Keep the last completed
// result's quality instead of advertising a blank in-progress result as clean.
export function syncDataQuality(healthy:boolean,latest:{status:string;warning_count:number;unknown_timing:number|null}|null,lastSuccess:typeof latest) {
  if(!healthy)return 'UNAVAILABLE';
  const result=latest?.status==='running'?lastSuccess:latest;
  return !result||result.warning_count||result.unknown_timing?'PARTIAL':'NO_RECORDED_ISSUES';
}
