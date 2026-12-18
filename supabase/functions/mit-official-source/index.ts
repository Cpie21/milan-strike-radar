// Private transport for the two public MIT views. Also bundled into the
// Cloudflare Worker. Do not forward credentials or accept a caller's URL.
declare const Deno:{env:{get(name:string):string|undefined};serve(handler:(req:Request)=>Promise<Response>):unknown};
type Dependencies = { serviceKey: string; fetcher: typeof fetch; now: () => Date };
type Payload = { kind: 'upcoming' | 'history'; date: string; nonce: string; page: number };

async function boundedText(input:Request|Response,max:number) {
  const reader = input.body?.getReader();
  if (!reader) throw new Error('Empty body');
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const {value,done} = await reader.read();
    if (done) break;
    length += value.length;
    if (length > max) {
      await reader.cancel();
      throw new Error('Body limit');
    }
    parts.push(value);
  }
  const buffer = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    buffer.set(part,offset);
    offset += part.length;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
}

const reply = (value:unknown,status=200) => Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});

export async function handleMitSource(req: Request, deps: Dependencies): Promise<Response> {
  if (!deps.serviceKey || req.headers.get('authorization') !== `Bearer ${deps.serviceKey}`) return reply({error:'Unauthorized'},401);
  if (req.method !== 'POST') return reply({error:'Method not allowed'},405);
  let payload: Payload;
  try { payload = JSON.parse(await boundedText(req,1024)); }
  catch { return reply({error:'Invalid request'},400); }
  const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit'}).format(deps.now());
  if (!payload || !['upcoming','history'].includes(payload.kind) || payload.date !== today ||
      !Number.isInteger(payload.page) || payload.page < 1 || payload.page > 20 ||
      typeof payload.nonce !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(payload.nonce)) {
    return reply({error:'Invalid source request'},400);
  }
  const {kind, page, nonce} = payload;
  const shift = (n: number) => new Date(Date.parse(today+'T12:00:00Z') + n * 86400000).toISOString().slice(0,10);
  const url = `https://scioperi.mit.gov.it/scioperi?per_page=100&page=${page}` +
    (kind === 'history' ? `&dataInizio=${shift(-7)}&dataFine=${shift(90)}&sort=dataInizio&direction=asc&stato=all` : '');
  try {
    // A redirect must fail even in Workers, where redirect:error is unavailable.
    const response = await deps.fetcher(url, {
      method:'GET', redirect:'manual', cache:'no-store', signal:AbortSignal.timeout(15000),
      headers:{'User-Agent':'ItalyStrike/1.0',Accept:'text/html'},
    });
    if (response.status !== 200 || !/^text\/html\b/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel();
      return reply({error:'Official source unavailable',failure:'UPSTREAM',status:response.status},502);
    }
    const html = await boundedText(response,2_000_000);
    const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(html));
    const sha256 = [...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');
    return reply({version:2,kind,date:today,page,nonce,url,method:'GET',form:null,fetchedAt:deps.now().toISOString(),sha256,html});
  } catch (error) {
    const failure = error instanceof Error ? error.name : 'Error';
    return reply({error:'Official source unavailable',failure},502);
  }
}

if(typeof Deno!=='undefined') Deno.serve(req=>handleMitSource(req,{
  serviceKey:Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',fetcher:fetch,now:()=>new Date(),
}));
