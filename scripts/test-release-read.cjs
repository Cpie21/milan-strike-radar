/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { createRequire } = require('node:module');

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2020 },
}).outputText;
require.extensions['.ts'] = (module, filename) => module._compile(compile(fs.readFileSync(filename, 'utf8')), filename);
function load(file, mocks, env = {}) {
  const filename = require.resolve(file);
  const local = createRequire(filename);
  const out = {};
  const code = compile(fs.readFileSync(filename, 'utf8'));
  new Function('require', 'exports', 'process', code)(id => Object.hasOwn(mocks, id) ? mocks[id] : local(id), out, { env });
  return out;
}

const { syncCoverageEnd } = require('../lib/syncHealth.ts');
const { romeTodayIso, addDaysIso } = require('../lib/romeDate.ts');
test('coverage uses the acquisition day in Rome, even if the run closes after midnight', () => {
  assert.equal(syncCoverageEnd('2026-03-28T23:59:00Z'), addDaysIso('2026-03-29', 90));
  assert.equal(syncCoverageEnd('2026-10-24T21:59:00Z'), addDaysIso('2026-10-24', 90));
  assert.equal(syncCoverageEnd(null), undefined);
  assert.equal(syncCoverageEnd('invalid'), undefined);
});

function releaseHarness() {
  const cache = new Map();
  const fake = { completed: new Date(Date.now() - 60000).toISOString(), reads: 0 };
  const db = { from(table) {
    return {
      select() { return this; }, order() { return this; }, eq() { return this; },
      limit() { return this; }, gte() { return this; }, in() { return this; }, neq() { return this; },
      async maybeSingle() {
        assert.equal(table, 'strike_sync_runs');
        return { data: { status: 'success', started_at: fake.completed, completed_at: fake.completed } };
      },
      async range() {
        assert.equal(table, 'strikes');
        fake.reads++;
        if (fake.next) fake.completed = fake.next;
        return { data: [{ id: fake.reads }] };
      },
    };
  }};
  const query = load('../lib/strikeQuery.ts', {
    '@supabase/supabase-js': { createClient: () => db },
    'next/server': { connection: async () => {} },
    'next/cache': { unstable_cache: fn => async (...args) => {
      const key = JSON.stringify(args);
      if (!cache.has(key)) cache.set(key, await fn(...args));
      return cache.get(key);
    } },
  }, { NEXT_PUBLIC_SUPABASE_URL: 'mock', SUPABASE_SERVICE_ROLE_KEY: 'mock' });
  return { fake, query };
}

test('a pinned read checks the version on cache hits and misses; each release has independent rows', async () => {
  const { fake, query } = releaseHarness();
  const pinned = await query.readSyncState();
  const read = state => query.readCityStrikes('MILANO', '2026-12-18', state);
  assert.equal((await read(pinned))[0].id, 1);
  assert.equal((await read(pinned))[0].id, 1);
  fake.completed = new Date(Date.now() - 30000).toISOString();
  await assert.rejects(read(pinned), /release changed/);
  assert.equal((await read())[0].id, 2);
  fake.next = new Date(Date.now() - 10000).toISOString();
  await assert.rejects(query.readCityStrikes('ROMA', '2026-12-18'), /release changed/);
  assert.equal((await read())[0].id, 4);
});

test('widgets may show older data but cannot mix release timestamps with new rows', async () => {
  const { fake, query } = releaseHarness();
  fake.completed = new Date(Date.now() - 80 * 3600000).toISOString();
  await assert.rejects(query.readCityStrikes('MILANO', '2026-12-18'), /outdated/);
  const saved = await query.readSavedCityStrikeSnapshot('MILANO', '2026-12-18');
  assert.equal(saved.healthy, false);
  assert.equal(saved.lastSuccessfulSync, fake.completed);
  fake.next = new Date().toISOString();
  await assert.rejects(query.readSavedCityStrikeSnapshot('ROMA', '2026-12-18'), /release changed/);
});

test('Ask stops before paid interpretation on outage and never extends a stale coverage window', async () => {
  let decisions = 0, reads = 0;
  const sync = { serveable: false, lastSuccessfulSync: '2026-12-16T05:10:00Z', coverageEnd: syncCoverageEnd('2026-12-16T05:09:00Z') };
  const pipeline = load('../lib/ask/pipeline.ts', {
    '../strikeQuery': { readSyncState: async () => sync, romeToday: () => '2026-12-18',
      readCityStrikes: async (_tag, _from, pinned) => { reads++; assert.equal(pinned, sync); return []; } },
    './jev': { decide: async () => { decisions++; return null; }, choice: () => null, noul: () => null },
  });
  const ask = date => pipeline.runAsk('明天地铁', 'MILANO', { date, modes: ['SUBWAY'] }, () => {});
  await assert.rejects(ask('2026-12-19'), /unavailable/);
  assert.equal(decisions, 0);
  sync.serveable = true;
  const tail = await ask(addDaysIso(sync.coverageEnd, 1));
  assert.equal(tail.kind, 'out_of_scope');
  assert.equal(tail.coverage.to, sync.coverageEnd);
  assert.equal(reads, 0);
  const result = await ask(sync.coverageEnd);
  assert.equal(result.kind, 'result');
  assert.equal(result.lastSync, sync.lastSuccessfulSync);
  assert.equal(reads, 1);
});

test('session reuse rejects a different release, a different Rome day or an expired publication', async () => {
  const src = fs.readFileSync(require.resolve('../components/lab/LabAsk.tsx'), 'utf8');
  const helper = compile(src.slice(src.indexOf('async function sameRelease('), src.indexOf('function readQuota(')));
  const last = new Date(Date.now() - 20000).toISOString(), day = romeTodayIso();
  const status = { last_success: { completed_at: last } };
  const fetch = async () => Response.json(status, { status: 503 });
  const sameRelease = new Function('syncServeable', 'romeTodayIso', 'fetch', helper + '\nreturn sameRelease;')(
    require('../lib/syncHealth.ts').syncServeable, romeTodayIso, fetch);
  const signal = new AbortController().signal;
  assert.equal(await sameRelease(last, day, signal), true);
  assert.equal(await sameRelease(last, addDaysIso(day, -1), signal), false);
  status.last_success.completed_at = new Date().toISOString();
  assert.equal(await sameRelease(last, day, signal), false);
  status.last_success.completed_at = new Date(Date.now() - 80 * 3600000).toISOString();
  assert.equal(await sameRelease(status.last_success.completed_at, day, signal), false);
});
