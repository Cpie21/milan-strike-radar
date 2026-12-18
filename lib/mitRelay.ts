import { createHash, randomUUID } from 'node:crypto';
import { approvedMitPage } from './mitTransport';

const RELAY = 'https://italystrike-mit-source.cloudflare-mit-source.workers.dev/source';
export type MitAcquisition = {
  transport: 'DIRECT' | 'IPV4' | 'ITALY_RELAY' | 'SUPABASE_EDGE';
  kind: 'upcoming' | 'history';
  fetchedAt: string;
  sha256: string;
  records: number;
  page?: number;
  rowCount?: number;
};

// The service key is only ever sent to this project's own authenticated function.
const project = 'https://teahufdeavllgxnzxyvl.supabase.co';
function edgeConfigured() {
  return process.env.NEXT_PUBLIC_SUPABASE_URL === project && !!process.env.SUPABASE_SERVICE_ROLE_KEY;
}
export function mitRelayConfigured() {
  if (edgeConfigured()) return true;
  return process.env.MIT_RELAY_URL === RELAY && (process.env.MIT_RELAY_TOKEN?.length || 0) >= 32;
}

// The relay is a transport, never a substitute publisher or a cached data source.
export async function fetchMitRelay(url:string, options:RequestInit, today:string) {
  if (!mitRelayConfigured()) throw new Error('MIT relay is not configured');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('Invalid MIT relay date');
  const { kind, page } = approvedMitPage(url, options, today);
  const nonce = randomUUID(), began = Date.now();
  const edge = edgeConfigured();
  const response = await fetch(edge ? project+'/functions/v1/mit-register-v2' : RELAY, {
    method: 'POST',
    headers: { authorization: `Bearer ${edge ? process.env.SUPABASE_SERVICE_ROLE_KEY : process.env.MIT_RELAY_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, date: today, page, nonce }),
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`MIT relay returned HTTP ${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty MIT relay receipt');
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > 4_000_000) {
      await reader.cancel();
      throw new Error('MIT relay receipt too large');
    }
    parts.push(part.value);
  }
  const data = JSON.parse(Buffer.concat(parts).toString('utf8'));
  const fetched = Date.parse(data?.fetchedAt), now = Date.now();
  if (data?.version !== 2 || data.kind !== kind || data.date !== today || data.page !== page ||
      data.nonce !== nonce || data.url !== url || data.method !== 'GET' || data.form !== null ||
      !Number.isFinite(fetched) || fetched < began - 5000 || fetched > now + 5000 || now - fetched > 60000 ||
      typeof data.html !== 'string' || Buffer.byteLength(data.html) > 2_000_000 ||
      data.sha256 !== createHash('sha256').update(data.html).digest('hex')) {
    throw new Error('Invalid or stale MIT relay receipt');
  }
  return {edge,html:data.html as string,fetchedAt:data.fetchedAt as string,sha256:data.sha256 as string};
}
