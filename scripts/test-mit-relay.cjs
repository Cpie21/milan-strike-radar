/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2020 },
}).outputText, filename);
const { fetchMitRelay } = require('../lib/mitRelay.ts');
const { fetchAndFilter, fetchRecentRows } = require('../lib/strikeSync.ts');

const worker = require('../workers/mit-source/worker.ts').default;
const { mitPageUrl } = require('../lib/mitRegister.ts');
const { handleMitSource } = require('../supabase/functions/mit-official-source/index.ts');
const TODAY = '2026-12-18';
const MIT = mitPageUrl('upcoming', TODAY, 1);
const RELAY = 'https://italystrike-mit-source.cloudflare-mit-source.workers.dev/source';
const token = 'test-only-secret'.repeat(3);
// Extracted register rows only, without page metadata or hidden inputs.
const html = `<table><tbody><tr data-inizio="18/12/2026" data-fine="18/12/2026"
 data-sindacato="USB LAVORO PRIVATO" data-settore="Trasporto merci"
 data-categoria="PERSONALE DIPENDENTE IMPRESE AUTOTRASPORTO MERCI"
 data-modalita="24 ORE: DALLE 00.00 ALLE 24.00" data-rilevanza="Nazionale"
 data-proclamazione="17/11/2026" data-ricezione="17/11/2026 18:53"
 data-note="BLOCCO DELLE PRESTAZIONI DI LAVORO STRAORDINARIO DAL 15 12 2026 AL 19 12 2026"
 data-stato="In Programma" data-regione=" Italia" data-provincia="Tutte"></tr>
 <tr data-inizio="08/01/2027" data-fine="08/01/2027" data-sindacato="OSP COBAS LAVORO PRIVATO"
 data-settore="Trasporto pubblico locale" data-categoria="PERSONALE SOC. GEST SERVIZIO TRANVIA DI FIRENZE"
 data-modalita="24 ORE" data-rilevanza="Locale" data-proclamazione="07/12/2026"
 data-ricezione="08/12/2026 13:47" data-note="" data-stato="In Programma"
 data-regione="Toscana" data-provincia="Firenze"></tr></tbody></table>`;

test('existing source relay is direct-first and binds original receipts to source, page, date and nonce', async () => {
  const original = global.fetch, oldUrl = process.env.MIT_RELAY_URL, oldToken = process.env.MIT_RELAY_TOKEN;
  process.env.MIT_RELAY_URL = RELAY;
  process.env.MIT_RELAY_TOKEN = token;
  let direct = 0, relay = 0, mutate = value => value;
  global.fetch = async (url, options) => {
    if (String(url).startsWith(MIT)) { direct++; throw new TypeError('fetch failed'); }
    assert.equal(url, RELAY);
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    const request = JSON.parse(options.body);
    relay++;
    const response = await handleMitSource(new Request(url,options), {
      serviceKey: token, now: () => new Date(TODAY + 'T12:00:00Z'),
      fetcher: async target => {
        assert.equal(target, mitPageUrl(request.kind,TODAY,request.page));
        return new Response(html, { headers:{'content-type':'text/html'} });
      },
    });
    assert.equal(response.status, 200);
    return Response.json(mutate({ ...await response.json(), fetchedAt: new Date().toISOString() }));
  };
  try {
    const receipts = [];
    assert.ok((await fetchAndFilter(TODAY, r => receipts.push(r))).length);
    assert.equal(direct, 1); assert.equal(relay, 1);
    assert.equal(receipts[0].transport, 'ITALY_RELAY');
    assert.equal(receipts[0].page, 1);
    assert.equal(receipts[0].rowCount, 2);
    assert.ok(!JSON.stringify(receipts).includes(token));
    assert.ok((await fetchRecentRows(TODAY)).length);
    assert.equal((await fetchMitRelay(mitPageUrl('history',TODAY,2),{},TODAY)).html, html);
    for (const patch of [{ nonce: 'bad' }, { sha256: 'bad' }, { version: 1 }, { page: 2 }, { fetchedAt: '2020-01-01T00:00:00Z' }, { url: 'https://evil.test' }, { method: 'POST' }, { date: '2020-01-01' }, { form: {} }]) {
      mutate = value => ({ ...value, ...patch });
      await assert.rejects(fetchMitRelay(MIT, {}, TODAY), /Invalid or stale/);
    }
    const before = relay;
    for (const target of ['https://evil.test', MIT+'&page=2', MIT+'#x', MIT+'&stato=1', mitPageUrl('history','2026-12-17',1)]) {
      await assert.rejects(fetchMitRelay(target, {}, TODAY), /Unapproved/);
    }
    await assert.rejects(fetchMitRelay(MIT, { method: 'POST', body: new URLSearchParams({ stato: '1' }) }, TODAY), /Unapproved/);
    assert.equal(relay, before);
    mutate = value => ({ ...value, html: '<main>Unavailable</main>', sha256: createHash('sha256').update('<main>Unavailable</main>').digest('hex') });
    await assert.rejects(fetchAndFilter(TODAY), /unavailable after 3 attempts/);
  } finally {
    global.fetch = original;
    if (oldUrl === undefined) delete process.env.MIT_RELAY_URL; else process.env.MIT_RELAY_URL = oldUrl;
    if (oldToken === undefined) delete process.env.MIT_RELAY_TOKEN; else process.env.MIT_RELAY_TOKEN = oldToken;
  }
});

test('worker requires a secret and returns only safe probe metadata', async () => {
  const env = {MIT_RELAY_TOKEN:token};
  const probe = RELAY.replace('/source','/probe');
  assert.equal((await worker.fetch(new Request(probe), env)).status,401);
  assert.equal((await worker.fetch(new Request(RELAY), {})).status,503);
  const old = global.fetch;
  global.fetch = async () => new Response(html,{headers:{'content-type':'text/html'}});
  try {
    const result = await worker.fetch(new Request(probe,{headers:{authorization:'Bearer '+token}}),env);
    const report = await result.json();
    assert.deepEqual(report.results.map(r => [r.kind,r.status,r.validTable]), [['upcoming',200,true],['history',200,true]]);
    assert.ok(!JSON.stringify(report).includes(token));
    assert.ok(!JSON.stringify(report).includes('data-inizio'));
  } finally { global.fetch = old; }
});
