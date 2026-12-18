import { request } from 'node:https';
import { SOURCE_USER_AGENT } from './sourceRequest';
import { mitPageUrl } from './mitRegister';

export function mitConnectionFailure(error:unknown) {
  const e=error as {name?:string;cause?:{code?:string}};
  return e?.name==='TimeoutError' || ['UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET','ETIMEDOUT','ECONNRESET'].includes(e?.cause?.code || '');
}

// Never follow an upstream href as the next target. Accept only the exact
// canonical URL for one bounded page of the register, on both transports.
export function approvedMitPage(input: string, options: RequestInit, today?: string) {
  const reject = () => { throw new Error('Unapproved MIT page'); };
  if ((options.method ?? 'GET') !== 'GET' || options.body != null) return reject();
  const url = new URL(input);
  const page = Number(url.searchParams.get('page'));
  if (!Number.isInteger(page) || page < 1 || page > 20) return reject();
  const start = url.searchParams.get('dataInizio');
  const kind = start === null ? 'upcoming' : 'history';
  // The IPv4 helper may also be used with archived fixture dates. A relay
  // request must match the caller's date AND the worker's Rome date.
  if (!today && start !== null) {
    const at = Date.parse(start + 'T12:00:00Z');
    if (!Number.isFinite(at)) return reject();
    today = new Date(at + 7 * 86400000).toISOString().slice(0,10);
  }
  if (input !== mitPageUrl(kind, today ?? new Date().toISOString().slice(0,10), page)) return reject();
  return { kind, page, url };
}

// One alternate connection inside the existing retry bound. Same official
// host, normal DNS, IPv4 and normal certificate validation; no proxy or bypass.
export async function fetchMitIpv4(input:string,options:RequestInit,signal:AbortSignal):Promise<Response> {
  const { url } = approvedMitPage(input, options);
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:'GET',signal,family:4,agent:false,rejectUnauthorized:true,headers:{'User-Agent':SOURCE_USER_AGENT,Accept:'text/html'}},response=>{
      const parts:Buffer[]=[];let size=0;
      response.on('data',(part:Buffer)=>{size+=part.length;if(size>2_000_000){req.destroy(new Error('Primary source body exceeds size limit'));return;}parts.push(part);});
      response.on('error',reject);
      response.on('aborted',()=>reject(new Error('Primary source response interrupted')));
      response.on('end',()=>{const status=response.statusCode || 502;resolve(new Response([204,205,304].includes(status)?null:Buffer.concat(parts),{status,headers:{'Content-Type':String(response.headers['content-type'] || '')}}));});
    });
    req.on('error',reject);req.end();
  });
}
