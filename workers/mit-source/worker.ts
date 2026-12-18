import { handleMitSource } from '../../supabase/functions/mit-official-source/index';

type Environment = { MIT_RELAY_TOKEN?: string };

// No database credentials or business logic. The protected transport preserves
// the original HTML/page/hash contract already covered by source tests.
const worker = {
  async fetch(request: Request, env: Environment) {
    const url = new URL(request.url);
    if (url.pathname !== '/probe' && url.pathname !== '/source') return new Response('Not found', {status:404});
    if (!env.MIT_RELAY_TOKEN || env.MIT_RELAY_TOKEN.length < 32) {
      return Response.json({error:'Source transport is not configured'}, {status:503});
    }
    if (request.headers.get('authorization') !== `Bearer ${env.MIT_RELAY_TOKEN}`) {
      return Response.json({error:'Unauthorized'}, {status:401,headers:{'Cache-Control':'no-store'}});
    }
    if (url.pathname === '/probe' && request.method === 'GET') {
      const now = new Date();
      const date = new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
      const results = await Promise.all(['upcoming', 'history'].map(async kind => {
        const began = Date.now();
        const response = await handleMitSource(new Request('https://diagnostic.invalid/', {
          method: 'POST', headers: {authorization:`Bearer ${env.MIT_RELAY_TOKEN}`},
          body: JSON.stringify({kind, date, page:1, nonce:crypto.randomUUID()}),
        }), {serviceKey:env.MIT_RELAY_TOKEN!,fetcher:(input,init)=>fetch(input,init),now:()=>new Date()});
        const result = await response.json();
        const html = typeof result.html === 'string' ? result.html : '';
        return {
          kind, status:response.status, bytes:new TextEncoder().encode(html).length,
          validTable:response.ok && /<table[\s>]/i.test(html) && /<tr[^>]*data-stato=/i.test(html) && /data-provincia=/i.test(html) && /data-categoria=/i.test(html),
          ...(response.ok ? {sha256:result.sha256} : {failure:result.failure || 'SOURCE_UNAVAILABLE'}),
          elapsedMs:Date.now()-began,
        };
      }));
      return Response.json({checkedAt:now.toISOString(),placement:request.headers.get('cf-placement'),results}, {headers:{'Cache-Control':'no-store'}});
    }
    if (url.pathname !== '/source') return new Response('Method not allowed', {status:405});
    return handleMitSource(request, {serviceKey:env.MIT_RELAY_TOKEN,fetcher:(input,init)=>fetch(input,init),now:()=>new Date()});
  },
};

export default worker;
