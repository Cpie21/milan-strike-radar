const fs = require('node:fs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const ts = require('typescript');

// Run the shared TypeScript logic without a separate test dependency.
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2020 },
  }).outputText, filename);
};
const { parseStrikeHtml, fetchAndFilter, transformRows } = require('../lib/strikeSync.ts');
const { classifyRegionTag } = require('../lib/strikeNormalization.ts');
const { primaryLifecycle, propagatePrimaryLifecycle } = require('../lib/strikeLifecycle.ts');
const usbPostponement = require('./fixtures/mit-usb-postponement.json');

test('MIT DIFFERIMENTO note overrides In Programma for the real USB declaration, preserving independent airport strikes', async () => {
  const active = (await transformRows([{ ...usbPostponement.general, note: '' }])).filter(r => r.region === 'NATIONAL');
  assert.ok(active.some(r => r.category === 'TRAIN' && r.date === '2026-10-29' && r.status === 'CONFIRMED'));
  const records = await transformRows([usbPostponement.general, usbPostponement.independentAirport]);
  const deferred = records.filter(r => r.source_key === usbPostponement.general.sourceKey);
  assert.ok(deferred.length >= 4);
  for (const record of deferred) {
    assert.equal(record.status, 'CANCELLED');
    assert.equal(record.timing_evidence.fields.lifecycle.value.action, 'POSTPONED');
    assert.equal(record.timing_evidence.fields.lifecycle.value.newDate, null);
    assert.match(record.timing_evidence.fields.lifecycle.excerpt, /DIFFERIMENTO/);
    assert.deepEqual(record.strike_windows, []);
    assert.deepEqual(record.guarantee_windows, []);
    assert.deepEqual(record.timing_evidence.windows, []);
    assert.match(record.display_time, /已延期.*新日期待公布/);
  }
  const independent = records.filter(r => r.source_key === usbPostponement.independentAirport.sourceKey);
  assert.ok(independent.length);
  assert.ok(independent.every(r => r.status !== 'CANCELLED' && r.strike_windows.length));
  const { applyTimingEvidence } = require('../lib/strikeEnrichment.ts');
  assert.deepEqual(applyTimingEvidence(deferred[0], []), deferred[0]);
  const { preserveHistoricalEvidence } = require('../lib/strikeHistory.ts');
  assert.ok(preserveHistoricalEvidence(deferred, active, '2026-10-31').every(r => r.status === 'CANCELLED'));
});

test('lifecycle nouns, scope, negation and requests do not cancel unrelated transport', () => {
  const row = { ...usbPostponement.general, sourceStatus: 'In Programma', modalita: '' };
  for (const [note, action] of [['DIFFERIMENTO','POSTPONED'],['Sciopero rinviato a data da destinarsi','POSTPONED'],['REVOCA','WITHDRAWN'],['SOSPENSIONE','SUSPENDED'],['Sciopero annullato','WITHDRAWN']]) {
    assert.equal(primaryLifecycle({ ...row, note }, 'TRAIN').action, action);
  }
  for (const note of ['Richiesta di differimento dello sciopero', 'Invito alla revoca dello sciopero', 'Sciopero non revocato', 'Eventuale rinvio dello sciopero', 'Revocato lo sciopero del 18/10/2026']) {
    assert.equal(primaryLifecycle({ ...row, note }, 'TRAIN'), null, note);
  }
  const rail = { ...row, note: 'DIFFERIMENTO INTERO SETTORE FERROVIARIO; AEREO CONFERMATO' };
  assert.equal(primaryLifecycle(rail, 'TRAIN').action, 'POSTPONED');
  assert.equal(primaryLifecycle(rail, 'AIRPORT'), null);
  assert.equal(primaryLifecycle(rail, 'BUS'), null);
  assert.equal(primaryLifecycle({ ...row, note: 'Differimento dei settori dei trasporti, escluso aereo' }, 'AIRPORT'), null);
  assert.equal(primaryLifecycle({ ...row, sourceStatus: 'Revocato', note: '' }, 'BUS').action, 'WITHDRAWN');
  assert.equal(primaryLifecycle({ ...row, note: '', modalita: 'SCIOPERO DIFFERITO' }, 'BUS').action, 'POSTPONED');
  assert.equal(primaryLifecycle({ ...row, note: 'Sciopero differito al 6 novembre 2026' }, 'TRAIN').newDate, '2026-11-06');
});

test('cancelled national declarations update previously published local calendar identities and cannot reactivate on replay', async () => {
  const active = await transformRows([{ ...usbPostponement.general, note: '' }]);
  const national = active.find(r => r.category === 'BUS' && r.region === 'NATIONAL');
  const prior = [{ ...national, region: 'NAPOLI', status: 'CONFIRMED' }, { ...national, region: 'NAPOLI', category: 'SUBWAY', status: 'CONFIRMED' }];
  const current = await transformRows([usbPostponement.general]);
  const once = propagatePrimaryLifecycle(current, prior);
  const local = once.find(r => r.region === 'NAPOLI');
  assert.equal(local.source_key, national.source_key);
  assert.equal(local.date, national.date);
  assert.equal(local.status, 'CANCELLED');
  assert.match(local.raw_payload.note, /DIFFERIMENTO/);
  assert.deepEqual(local.strike_windows, []);
  assert.equal(once.find(r => r.region === 'NAPOLI' && r.category === 'SUBWAY').status, 'CANCELLED');
  const twice = propagatePrimaryLifecycle(await transformRows([usbPostponement.general]), once);
  assert.equal(twice.length, once.length);
  assert.ok(twice.every(r => r.status === 'CANCELLED'));
  assert.equal(propagatePrimaryLifecycle(current, [{ ...prior[0], source_key: 'different-proclamation' }]).length, current.length);
});

const headers = ['Inizio', 'Fine', 'Sindacati', 'Settore*', 'Categoria', 'Modalità', 'Rilevanza', 'Note', 'Data proclamazione', 'Regione', 'Provincia'];
const row = ['09/10/2026', '09/10/2026', 'AL-COBAS', 'Trasporto pubblico locale', 'PERSONALE SOCC. GRUPPO ATM DI MILANO', '24 ORE: VARIE MODALITA', 'Provinciale', '', '27/07/2026', 'Lombardia', 'Tutte'];
const table = (rows) => `<table><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`;
test('all official local provinces normalize independently of the twenty page cities',async()=>{
 const {CITIES,resolveCity}=require('../lib/cities.ts');
 const {filterStrikesForRegion}=require('../components/utils.ts');
 for(const [province,region,provider,tag] of [
  ['Foggia','Puglia','PERSONALE SOC. ATAF DI FOGGIA','FOGGIA'],
  ['Udine','Friuli-Venezia Giulia','PERSONALE SOC. ARRIVA UDINE DI UDINE','UDINE'],
  ["Forli\u0027-Cesena",'Emilia-Romagna',"PERSONALE SOC. START ROMAGNA DEI BACINI DI FORLI\u0027-CESENA, RAVENNA E RIMINI",'FORLI_CESENA'],
  ['Savona','Liguria','PERSONALE SOC. TPL LINEA DI SAVONA','SAVONA'],
  ['Lecco','Lombardia','PERSONALE AZIENDA LOCALE','LECCO'],
  ['Lecce','Puglia','PERSONALE AZIENDA LOCALE','LECCE'],
 ]) {
  const r=[...row];r[4]=provider;r[5]='24 ORE';r[6]='Locale';r[9]=region;r[10]=province;
  const parsed=parseStrikeHtml(table([r])); assert.deepEqual(parsed.map(x=>x.region),[tag]);
  assert.equal(parsed[0].rawRegion,region);assert.equal(parsed[0].province,province);
  const [record]=await transformRows(parsed),fields=record.timing_evidence.fields;
  assert.equal(record.region,tag);assert.equal(record.status,'CONFIRMED');assert.equal(record.category,'BUS');
  assert.equal(fields.normalizedGeography.value.province.tag,tag);
  assert.equal(fields.normalizedGeography.source,'MIT');assert.equal(fields.locationStatus,'UNSUPPORTED_CITY');
  assert.deepEqual(fields.supportedCityProjection.value,[]);assert.equal(resolveCity(tag),undefined);
  for(const city of CITIES)assert.deepEqual(filterStrikesForRegion([record],city.tag),[]);
  const replay=await transformRows([{...parsed[0],region:'UNKNOWN'}]);
  assert.equal(replay[0].region,tag);assert.equal(replay[0].source_key,record.source_key);
  assert.deepEqual(replay[0].strike_windows,record.strike_windows);
 }
});
test('canonical official administrative IDs handle punctuation without inventing cities or nationwide scope',()=>{
 const {normalizeOfficialGeography}=require('../lib/officialGeography.ts');
 const {classifyRegionTags}=require('../lib/strikeNormalization.ts');
 assert.equal(normalizeOfficialGeography('Emilia-Romagna','Forlì–Cesena').province.tag,'FORLI_CESENA');
 assert.equal(normalizeOfficialGeography('Lombardia','Monza e della Brianza').province.tag,'MONZA_E_DELLA_BRIANZA');
 for(const p of ['', 'Tutte','Italia','unknown','n/d','Da definire','Territorio nazionale','123','<script>'])assert.equal(normalizeOfficialGeography('unknown',p).province,null);
 assert.deepEqual(classifyRegionTags({regionText:'Italia',provinceText:'Tutte',sectorText:'Aereo',providerText:'Personale aviation support',relevanceText:'Interregionale'}),['UNKNOWN']);
 assert.deepEqual(classifyRegionTags({regionText:'Abruzzo',provinceText:'Tutte',providerText:'Personale regionale',relevanceText:'Regionale'}),['REGION_ABRUZZO']);
 assert.deepEqual(classifyRegionTags({regionText:'Abruzzo',provinceText:'Tutte',providerText:'Unknown local operator',relevanceText:'Locale'}),['UNKNOWN']);
});
test('EAV DTF overrides the TPL bus fallback without inventing its affected network',async()=>{
 for(const [provider,modes] of [['PERSONALE VIAGGIANTE DTF SOC. EAV DI NAPOLI',['TRAIN']],['PERSONALE DTA SOC. EAV DI NAPOLI',['BUS']],['PERSONALE DTF/DTA SOC. EAV DI NAPOLI',['BUS','TRAIN']]]) {
  const input=[...row];input[4]=provider;input[5]='4 ORE: DALLE 19.40 ALLE 23.40';input[9]='Campania';input[10]='Napoli';
  const records=await transformRows(parseStrikeHtml(table([input])));assert.deepEqual(records.map(r=>r.category).sort(),modes);
  const train=records.find(r=>r.category==='TRAIN');if(train){assert.equal(train.timing_evidence.fields.scopeType.value,/VIAGGIANTE/.test(provider)?'RAIL_CREW':'RAIL_OPERATOR');assert.equal(train.timing_evidence.fields.passengerImpact.value,'DIRECT_SERVICE');assert.deepEqual(train.affected_lines,[]);assert.deepEqual(train.guarantee_windows,[]);assert.equal(train.timing_evidence.fields.serviceClassification.value.department,'DTF');}
 }
 const {eavDepartmentModes}=require('../lib/operatorDepartments.ts');assert.deepEqual(eavDepartmentModes('DTF SOC. OTHER DI NAPOLI'),[]);
});

test('rejects an upstream error page instead of succeeding with no strikes', () => {
  assert.throws(() => parseStrikeHtml('<html>Temporarily unavailable</html>'), /table missing/);
});

test('accepts a valid empty official table', () => {
  assert.deepEqual(parseStrikeHtml(table([])), []);
});

test('handles accented headers and preserves Milan metro and bus records', async () => {
  const rows = parseStrikeHtml(table([row]));
  assert.equal(rows[0].modalita, row[5]);
  assert.equal(rows[0].region, 'MILANO');
  const records = (await transformRows(rows)).filter(r => r.date === '2026-10-09');
  assert.deepEqual(records.map(r => r.category).sort(), ['BUS', 'SUBWAY']);
});

test('all provinces in Marche does not mean a national strike', () => {
  assert.equal(classifyRegionTag({ regionText: 'Marche', provinceText: 'Tutte', providerText: 'PERSONALE AZIENDE TRASPORTO PUBBLICO LOCALE REGIONE MARCHE' }), 'OTHER');
});

test('regional strikes with all provinces still reach the target cities', () => {
  for (const [regionText, expected] of [['Lombardia', 'MILANO'], ['Lazio', 'ROMA'], ['Piemonte', 'TORINO']]) {
    assert.equal(classifyRegionTag({ regionText, provinceText: 'Tutte',relevanceText:'Regionale' }), expected);
  }
});

test('an excluded region does not hide a national strike', () => {
  assert.equal(classifyRegionTag({ regionText: 'Italia', provinceText: 'Tutte', providerText: 'SCIOPERO PLURISETTORIALE CATEGORIE PUBBLICHE E PRIVATE', noteText: 'ESCLUSO SOC. FS SECURITY SICILIA Nazionale' }), 'NATIONAL');
  assert.equal(classifyRegionTag({ regionText: 'Italia', provinceText: 'Tutte', providerText: 'PERSONALE SOC. ENAV APT LINATE' }), 'MILANO');
});

const liveTable = '<table><tbody><tr data-stato="In Programma" data-inizio="09/10/2026" data-fine="09/10/2026" data-categoria="PERSONALE ATM DI MILANO" data-settore="Trasporto pubblico locale" data-note="" data-modalita="24 ORE" data-rilevanza="Locale" data-sindacato="USB" data-regione="Lombardia" data-provincia="Milano" data-proclamazione="01/09/2026"></tr></tbody></table>';
test('fetch uses HTTPS, bypasses cache, has a timeout and retries transient failures', async () => {
  const original = global.fetch;
  let attempts = 0;
  global.fetch = async (url, options) => {
    assert.ok(url.startsWith('https://'));
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal instanceof AbortSignal);
    attempts += 1;
    return attempts === 1 ? new Response('unavailable', { status: 503 }) : new Response(liveTable);
  };
  try {
    assert.equal((await fetchAndFilter()).length, 1);
    assert.equal(attempts, 2);
  } finally {
    global.fetch = original;
  }
});

test('daily production schedule points at the real sync route', () => {
  const config = require('../vercel.json');
  assert.deepEqual(config.crons, [{ path: '/api/cron/sync-strikes', schedule: '0 5 * * *' }]);
  assert.ok(fs.existsSync(require('node:path').join(__dirname, '../app/api/cron/sync-strikes/route.ts')));
});

const { parseStrikeTiming } = require('../lib/strikeTiming.ts');
const { classifyRegionTags } = require('../lib/strikeNormalization.ts');
const { aggregateStrikes, filterStrikesForRegion } = require('../components/utils.ts');
const { CITIES, resolveCity, cityPath } = require('../lib/cities.ts');
const { getGuaranteeWindows } = require('../lib/guaranteeWindows.ts');

test('Oct 2 official railway exception overrides general 24 hours', () => {
  const timing = parseStrikeTiming("FINO A 24 ORE: SETTORE FERROVIARIO 3 ORE: DALLE 11.00 ALLE 14.00; SETTORE MARITTIMO: MODALITA' NON SPECIFICATE", 'TRAIN', '2026-10-02');
  assert.equal(timing.hours, '3小时');
  assert.deepEqual(timing.windows, [{ start: '11:00', end: '14:00' }]);
});

test('explicit overnight times override 24-hour duration and split by date', () => {
  const text = '24 ORE: DALLE 21.01 DEL 12/10 ALLE 21.00 DEL 13/10';
  assert.deepEqual(parseStrikeTiming(text, 'TRAIN', '2026-10-12').windows, [{ start: '21:01', end: '24:00' }]);
  assert.deepEqual(parseStrikeTiming(text, 'TRAIN', '2026-10-13').windows, [{ start: '00:00', end: '21:00' }]);
  assert.deepEqual(parseStrikeTiming(text, 'TRAIN', '2026-10-14').windows, []);
});

test('general strikes isolate railway, bus and highway timing', () => {
  const text = 'INTERA GIORNATA - FERROVIARIO DALLE 21.00 DEL 3/12 ALLE 21.00 DEL 4/12; AUTOSTRADE: DALLE 22.00 DEL 3/12 ALLE 22.00 DEL 4/12 / TPL: 4 ORE VARIE MODALITA';
  assert.deepEqual(parseStrikeTiming(text, 'TRAIN', '2026-12-03').windows, [{ start: '21:00', end: '24:00' }]);
  assert.deepEqual(parseStrikeTiming(text, 'BUS', '2026-12-04').windows, []);
  assert.deepEqual(parseStrikeTiming(text, 'AIRPORT', '2026-12-04').windows, []);
});

test('general sector rows without a colon still include explicit railway timing', async () => {
  const general = [...row];
  general[0] = '04/12/2026'; general[1] = '04/12/2026';
  general[3] = 'Generale'; general[4] = 'SCIOPERO GENERALE CATEGORIE PUBBLICHE E PRIVATE';
  general[5] = 'INTERA GIORNATA - FERROVIARIO DALLE 21.00 DEL 3/12 ALLE 21.00 DEL 4/12; AUTOSTRADE: DALLE 22.00 DEL 3/12 ALLE 22.00 DEL 4/12';
  general[9] = 'Italia'; general[10] = 'Tutte';
  const records = (await transformRows(parseStrikeHtml(table([general])))).filter(record => record.category === 'TRAIN');
  assert.deepEqual(records.map(record => [record.date, record.display_time]), [['2026-12-03', '21:00 - 24:00'], ['2026-12-04', '00:00 - 21:00']]);
});

test('unspecified and varying timings are never invented as full days', () => {
  for (const text of ['4 ORE', 'DA DEFINIRE', '24 ORE: VARIE MODALITA', 'INTERO TURNO']) {
    assert.deepEqual(parseStrikeTiming(text, 'BUS', '2026-10-10').windows, []);
  }
  assert.deepEqual(parseStrikeTiming('24 ORE', 'AIRPORT', '2026-10-16').windows, [{ start: '00:00', end: '24:00' }]);
});

test('archive parsing preserves source identity across timing and status revisions', async () => {
  const archivedHeaders = ['Stato', ...headers];
  const old = ['Effettuato', ...row];
  old[6] = 'FINO A 24 ORE: SETTORE FERROVIARIO 3 ORE: DALLE 11.00 ALLE 14.00';
  old[4] = 'Plurisettoriale';
  const html = values => `<table><tr>${archivedHeaders.map(h => `<th>${h}</th>`).join('')}</tr><tr>${values.map(c => `<td>${c}</td>`).join('')}</tr></table>`;
  const initial = parseStrikeHtml(html(old));
  const revised = [...old]; revised[0] = 'Revocato'; revised[6] = 'FERROVIARIO: DALLE 12.00 ALLE 15.00';
  const next = parseStrikeHtml(html(revised));
  assert.equal(initial[0].sourceKey, next[0].sourceKey);
  assert.equal((await transformRows(next))[0].status, 'CANCELLED');
});

test('city routes, aliases and local scope support all 20 cities', () => {
  assert.equal(CITIES.length, 20);
  for (const city of CITIES) {
    assert.equal(resolveCity(city.en)?.tag, city.tag);
    assert.equal(resolveCity(city.zh)?.tag, city.tag);
    assert.equal(classifyRegionTags({ regionText: city.region, provinceText: city.slug, providerText: `PERSONALE DI ${city.tag}` })[0], city.tag);
    assert.equal(cityPath(city.tag), city.tag === 'MILANO' ? '/' : `/${city.slug}`);
  }
  assert.equal(resolveCity('unknown'), undefined);
});

test('regional Tuscany scope reaches Florence and Pisa; local Florence does not reach Pisa', () => {
  assert.deepEqual(classifyRegionTags({ regionText: 'Toscana', provinceText: 'Tutte', providerText: 'PERSONALE REGIONALE',relevanceText:'Regionale' }), ['FIRENZE', 'PISA']);
  assert.deepEqual(classifyRegionTags({ regionText: 'Toscana', provinceText: 'Firenze', providerText: 'GEST DI FIRENZE' }), ['FIRENZE']);
});

test('rail notices share a journey card while retaining separate statuses and timings', () => {
  const base = { date: '2026-10-02', category: 'TRAIN', region: 'NATIONAL', provider: 'Trenord', status: 'CONFIRMED', duration_hours: '3小时', display_time: '11:00 - 14:00', strike_windows: [{ start: '11:00', end: '14:00' }] };
  const cards = aggregateStrikes([base, { ...base, provider: 'Trenitalia', duration_hours: '24小时', display_time: '全天 24小时', strike_windows: [{ start: '00:00', end: '24:00' }] }, { ...base, status: 'CANCELLED' }]);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].strike_windows, [{start:'00:00',end:'24:00'}]);
  assert.equal(cards[0].strike_events.length,3);
  assert.equal(cards[0].strike_events.filter(e=>e.status==='CANCELLED').length,1);
  assert.deepEqual(cards[0].strike_events.find(e=>e.provider==='Trenord'&&e.status==='CONFIRMED').windows,[{...base.strike_windows[0],end_kind:'clock'}]);
});

test('new city filtering includes national events and rejects another city', () => {
  const base = { category: 'BUS', date: '2026-10-16', provider: 'ANM', status: 'CONFIRMED' };
  const rows = filterStrikesForRegion([{ ...base, region: 'NAPOLI' }, { ...base, region: 'ROMA' }, { ...base, region: 'NATIONAL' }], 'NAPOLI');
  assert.deepEqual(rows.map(row => row.region), ['NAPOLI', 'NATIONAL']);
});

test('unknown timings and new cities do not receive Milan guarantee windows', () => {
  for (const city of CITIES.filter(city => !['MILANO', 'ROMA', 'TORINO'].includes(city.tag))) {
    assert.deepEqual(getGuaranteeWindows({ category: 'BUS', dateIso: '2026-10-16', region: city.tag }), []);
  }
});

test('archive lookback sends ISO dates and requests all states, including withdrawals', async () => {
  const { fetchRecentRows } = require('../lib/strikeSync.ts');
  const original = global.fetch;
  global.fetch = async (url, options) => {
    const {pathname,searchParams}=new URL(url);
    assert.equal(pathname,'/scioperi');
    assert.equal(options.method, 'GET');
    assert.equal(searchParams.get('dataInizio'), '2026-09-26');
    assert.equal(searchParams.get('dataFine'), '2027-01-01');
    assert.equal(searchParams.get('stato'), 'all');
    return new Response(liveTable.replace('In Programma','Revocato'));
  };
  try { assert.equal((await fetchRecentRows('2026-10-03'))[0].sourceStatus,'Revocato'); }
  finally { global.fetch = original; }
});

test('rejects partial, shifted or unknown register pages', () => {
  const {parseRegisterPage}=require('../lib/mitRegister.ts');
  for(const bad of [liveTable.replace('data-note','alt'), liveTable.replace('In Programma','Unexpected'), liveTable+'<a rel="next">more</a>',liveTable.replace('</tbody>','<tr></tr></tbody>'),'<table></table>']) assert.throws(()=>parseRegisterPage(bad,1));
  assert.throws(()=>parseRegisterPage(liveTable,2));
  assert.equal(primaryLifecycle({...usbPostponement.general,note:'',sourceStatus:'Revocato (include le azioni di revoca, sospensione e differimento)'},'TRAIN').action,'CHANGED');
});

test('source upsert replaces stale time in the original row, preserves ID, and applies cancellation', async () => {
  const { upsertToSupabase } = require('../lib/strikeSync.ts');
  const stored = [{ id: 'original-id', date: '2026-10-02', category: 'TRAIN', region: 'NATIONAL', provider: '铁路相关人员', source_key: null, status: 'CONFIRMED', display_time: '全天 24小时' }];
  const db = { from: () => {
    let patch, predicates = [];
    const query = {
      select: () => query,
      in: (key, values) => { predicates.push(row => values.includes(row[key])); return query; },
      is: (key, value) => { predicates.push(row => (row[key] ?? null) === value); return query; },
      eq: (key, value) => { predicates.push(row => row[key] === value); return query; },
      update: value => { patch = value; return query; },
      then: resolve => {
        const matching = stored.filter(row => predicates.every(test => test(row)));
        if (patch) matching.forEach(row => Object.assign(row, patch));
        return Promise.resolve({ data: matching, error: null }).then(resolve);
      },
      upsert: async (rows, { onConflict }) => {
        const keys = onConflict.split(',');
        rows.forEach(row => {
          const existing = stored.find(item => keys.every(key => item[key] === row[key]));
          if (existing) Object.assign(existing, row);
          else stored.push({ id: `new-${stored.length}`, ...row });
        });
        return { error: null };
      },
    };
    return query;
  } };
  const corrected = { ...stored[0], source_key: 'official-event-key', display_time: '11:00 - 14:00', duration_hours: '3小时', strike_windows: [{ start: '11:00', end: '14:00' }], guarantee_windows: [], affected_lines: [] };
  delete corrected.id;
  assert.equal(await upsertToSupabase([corrected], db), 1);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, 'original-id');
  assert.equal(stored[0].display_time, '11:00 - 14:00');
  await upsertToSupabase([{ ...corrected, display_time: '12:00 - 15:00', strike_windows: [{ start: '12:00', end: '15:00' }], status: 'CANCELLED' }], db);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].status, 'CANCELLED');
  assert.equal(stored[0].display_time, '12:00 - 15:00');
});

test('generic railway events do not promise regional guarantees for high speed trains', () => {
  assert.deepEqual(getGuaranteeWindows({ category: 'TRAIN', dateIso: '2026-10-02', region: 'NATIONAL' }), []);
});

test('a named two-airport strike reaches both Florence and Pisa', () => {
  assert.deepEqual(classifyRegionTags({ regionText: 'Toscana', provinceText: 'Tutte', sectorText: 'Aereo', providerText: 'PERSONALE OPERANTE PRESSO GLI AEROPORTI DI PISA E FIRENZE' }), ['FIRENZE', 'PISA']);
});

test('rules support hour-only and comma-separated Italian clocks without AI', () => {
  for (const text of ['DALLE ORE 8 ALLE ORE 12', 'DALLE 8:00 ALLE 12:00', '8.00–12.00']) {
    assert.deepEqual(parseStrikeTiming(text, 'BUS', '2026-10-09').windows, [{ start: '08:00', end: '12:00' }]);
  }
  assert.deepEqual(parseStrikeTiming('DALLE 8,30 ALLE 12,30', 'BUS', '2026-10-09').windows, [{ start: '08:30', end: '12:30' }]);
  assert.deepEqual(parseStrikeTiming('DALLE 8.45 ALLE 15.00 E DALLE 18.00 ALLE 22.00', 'BUS').windows, [{ start: '08:45', end: '15:00' }, { start: '18:00', end: '22:00' }]);
});

test('end of service, shifts and invalid dates never become invented midnight endpoints', () => {
  for (const text of ['24 ORE: DALLE 18.00 A FINE SERVIZIO', '4 ORE A FINE TURNO', '24 ORE: DALLE 09.00 DEL 31/2 ALLE 12.00 DEL 31/2', '24 ORE: DALLE 25.00 ALLE 27.00', '24 ORE: DALLE 13.00 ALLE 13.00']) {
    assert.deepEqual(parseStrikeTiming(text, 'BUS', '2026-10-09').windows, [], text);
  }
});

test('unknown multi-day timings stay unknown on every date', async () => {
  const values = [...row]; values[1] = '10/10/2026'; values[5] = '24 ORE: VARIE MODALITA';
  const records = await transformRows(parseStrikeHtml(table([values])));
  assert.equal(records.length, 4);
  for (const record of records) { assert.deepEqual(record.strike_windows, []); assert.equal(record.status, 'UNCERTAIN'); }
});

test('invalid official dates stop reconciliation instead of silently normalizing', async () => {
  const values = [...row]; values[1] = '31/02/2026';
  assert.throws(()=>parseStrikeHtml(table([values])), /MIT strike row malformed/);
});

test('unknown cards preserve their label and retired records stay hidden', () => {
  const base = { category: 'BUS', date: '2026-10-09', region: 'MILANO', status: 'UNCERTAIN', provider: 'ATM', display_time: '具体时段待公布', strike_windows: [] };
  const merged = aggregateStrikes([base, { ...base, provider: 'Busitalia' }]);
  assert.equal(merged[0].display_time, '具体时段待公布');
  assert.deepEqual(filterStrikesForRegion([{ ...base, status: 'STALE' }], 'MILANO'), []);
});

test('distinct official railway notices survive alongside legacy placeholder cleanup', () => {
  const base = { category: 'TRAIN', date: '2020-01-01', region: 'NATIONAL', status: 'UNCERTAIN', provider: 'Trenitalia' };
  const rows = filterStrikesForRegion([base, { ...base, source_key: 'official-a' }, { ...base, region: 'MILANO', status: 'CONFIRMED', source_key: 'official-b' }], 'MILANO');
  assert.equal(rows.length, 2);
});

test('hung sync is unhealthy even when the last completed run was recent', () => {
  const { syncHealth } = require('../lib/syncHealth.ts');
  const now = Date.parse('2026-10-04T12:00:00Z');
  assert.equal(syncHealth({ status: 'running', started_at: '2026-10-04T11:50:00Z' }, '2026-10-04T10:00:00Z', now).healthy, false);
  assert.equal(syncHealth({ status: 'running', started_at: '2026-10-04T11:59:00Z' }, '2026-10-04T10:00:00Z', now).healthy, true);
  assert.equal(syncHealth({ status: 'success', started_at: '2026-10-02T00:00:00Z' }, '2026-10-02T00:00:00Z', now).healthy, false);
});

test('a failed run keeps the last good snapshot serveable for 72h, then nothing', () => {
  const { syncHealth, syncServeable } = require('../lib/syncHealth.ts');
  const now = Date.parse('2026-11-20T11:00:00Z');
  // Nov 18-20 outage: latest run failed, last success 21h earlier.
  const failed = { status: 'failed', started_at: '2026-11-20T05:10:31Z' };
  assert.equal(syncHealth(failed, '2026-11-19T13:46:55Z', now).healthy, false);
  assert.equal(syncServeable('2026-11-19T13:46:55Z', now), true);
  assert.equal(syncServeable('2026-11-17T11:00:00Z', now), true); // exactly 72h
  assert.equal(syncServeable('2026-11-17T10:59:59Z', now), false);
  for (const missing of [null, undefined, '', 'not a date']) assert.equal(syncServeable(missing, now), false);
});

test('feedback rejects empty, oversized and untyped input', () => {
  const { validateFeedback } = require('../lib/feedback.ts');
  for (const value of ['', ' ', 'x'.repeat(1001), {}, 123]) assert.equal(validateFeedback(value, undefined), null);
  assert.equal(validateFeedback('hello', 'x'.repeat(61)), null);
  assert.deepEqual(validateFeedback(' hello ', ' reader '), { content: 'hello', nickname: 'reader' });
});

test('calendar escaping and byte folds round-trip Chinese, punctuation and newlines', () => {
  const { escapeCalendarText, serializeCalendar } = require('../lib/ical.ts');
  const value = '公交,机场;线路\\名称\n中文'.repeat(20);
  const serialized = serializeCalendar(['BEGIN:VCALENDAR', `DESCRIPTION:${escapeCalendarText(value)}`, 'END:VCALENDAR']);
  assert.equal(serialized.replace(/\r\n /g, '').split('\r\n')[1], `DESCRIPTION:${escapeCalendarText(value)}`);
  for (const line of serialized.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75);
  assert.ok(!serialized.replace(/\r\n/g, '').includes('\n'));
  assert.equal(escapeCalendarText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
});

test('local transit categories distinguish Messina ATM, metro divisions and broad city networks', async()=>{
 const template=parseStrikeHtml(table([row]))[0];
 for(const [provider,region,expected] of [['ATM MESSINA','MESSINA',['BUS']],['ATAC ROMA','ROMA',['BUS','SUBWAY']],['GTT TORINO','TORINO',['BUS','SUBWAY']],['ANM NAPOLI','NAPOLI',['BUS','SUBWAY']],['BRESCIA MOBILITA','BRESCIA',['BUS','SUBWAY']],['ATM MILANO METROPOLITANA','MILANO',['SUBWAY']],['ATM MILANO AUTOBUS','MILANO',['BUS']]]){
 const records=await transformRows([{...template,provider,region,sourceKey:'category-'+region+provider,sector:'Trasporto pubblico locale'}]);assert.deepEqual([...new Set(records.map(r=>r.category))].sort(),expected,provider);
 if(region==='MESSINA') assert.ok(records.every(r=>r.provider==='ATM Messina人员'));
 }
});

// Real MIT rows of the 20 Nov 2026 general strikes that left cards stuck on "pending".
const pendingTiming = require('./fixtures/mit-2026-11-pending-timing.json');
const liveProfiles = () => require('../lib/operatorGuaranteeProfiles.ts').operatorGuaranteeProfiles.map(p => ({ ...p, validFrom: '2026-01-01', validTo: '2099-12-31' }));

test('general strikes that exclude transport or passenger service make no passenger cards', async () => {
  const { declarationExclusions } = require('../lib/transportDeclaration.ts');
  for (const name of ['transportExcluded', 'passengerServiceExcluded', 'precariousExcluded']) {
    assert.equal(declarationExclusions(pendingTiming[name]).size, 4, name);
    assert.deepEqual(await transformRows([pendingTiming[name]]), [], name);
  }
  // "Con esclusione trasporto ferroviario ... e varie aziende TPL" alone excludes rail only.
  assert.deepEqual([...declarationExclusions({ provider: 'SCIOPERO GENERALE CON ESCLUSIONE TRASPORTO FERROVIARIO E VARIE AZIENDE TPL', modalita: 'INTERA GIORNATA', note: '' })], ['TRAIN']);
  // A qualified exclusion still keeps the other modes.
  assert.equal(declarationExclusions({ provider: 'SCIOPERO GENERALE', modalita: '', note: 'ESCLUSO IL SETTORE TRASPORTI AEREO' }).size, 1);
});

test('FS group crews are a national strike with the regional rail guarantee bands', async () => {
  const { applyGuaranteeProfile } = require('../lib/operatorGuaranteeProfiles.ts');
  const rows = (await transformRows([pendingTiming.fsCrew])).map(r => applyGuaranteeProfile(r, liveProfiles()));
  assert.deepEqual(rows.map(r => [r.date, r.region, r.category, r.display_time]), [['2026-11-20', 'NATIONAL', 'TRAIN', '21:00 - 24:00'], ['2026-11-21', 'NATIONAL', 'TRAIN', '00:00 - 20:00']]);
  for (const r of rows) {
    assert.equal(r.timing_evidence.fields.guaranteeSource, 'OPERATOR_RULE');
    assert.equal(r.timing_evidence.fields.guaranteePolicy.operator, 'TRENITALIA_REGIONALE');
  }
  // Saturday 21 Nov is a weekday for rail; the strike ends at 20:00.
  assert.deepEqual(rows[1].timing_evidence.fields.guaranteeDuringStrike.value.map(w => [w.start, w.end]), [['06:00', '09:00'], ['18:00', '20:00']]);
});

test('sector-wide rail strikes and a general strike rail clause get the same bands', async () => {
  const { applyGuaranteeProfile } = require('../lib/operatorGuaranteeProfiles.ts');
  for (const name of ['railCompanies', 'generalWithRailClause']) {
    const trains = (await transformRows([pendingTiming[name]])).filter(r => r.category === 'TRAIN' && r.region === 'NATIONAL').map(r => applyGuaranteeProfile(r, liveProfiles()));
    assert.ok(trains.length, name);
    assert.ok(trains.every(r => r.timing_evidence.fields.guaranteePolicy?.operator === 'TRENITALIA_REGIONALE'), name);
  }
  // A general strike whose sectors carry no railway clause is not given rail bands.
  const { identifyOperatorIds } = require('../lib/operatorAdapters.ts');
  assert.deepEqual(identifyOperatorIds({ region: 'NATIONAL', category: 'TRAIN', provider: 'x', raw_payload: { provider: 'SCIOPERO GENERALE', modalita: 'INTERA GIORNATA' } }), []);
});

test('pending hours say why, from the MIT wording for that mode', () => {
  const { pendingTimingReason } = require('../lib/strikeTiming.ts');
  const general = pendingTiming.generalWithRailClause.modalita;
  assert.equal(pendingTimingReason([general], 'AIRPORT').kind, 'NOT_FILED');
  assert.equal(pendingTimingReason([general], 'BUS').kind, 'LOCAL');
  assert.equal(pendingTimingReason([pendingTiming.generalVariousModes.modalita], 'BUS').kind, 'LOCAL');
  assert.equal(pendingTimingReason([pendingTiming.railCompanies.modalita], 'BUS').kind, 'WHOLE_SHIFT');
  assert.equal(pendingTimingReason(['INTERA GIORNATA'], 'SUBWAY').kind, 'WHOLE_SHIFT');
  assert.equal(pendingTimingReason(['4 ORE: DALLE 10.00 ALLE 14.00', ''], 'BUS'), null);
});

test('MIT date ranges, guarantees and partial 24-hour notices cannot supply strike clocks', () => {
  for (const text of ['4 ORE: 12-13 NOVEMBRE', '24 ORE DALLE 21.00', 'FASCE GARANTITE DALLE 06.00 ALLE 09.00',
    'DALLE 21.00 DEL 4/12 ALLE 15.00 DEL 4/12']) {
    assert.deepEqual(parseStrikeTiming(text, 'BUS', '2026-12-04').windows, [], text);
  }
  assert.deepEqual(parseStrikeTiming('DALLE 10 ALLE 12; GARANTITO DALLE 6 ALLE 9', 'BUS').windows, [{start:'10:00',end:'12:00'}]);
});
test('pending reasons stay with their sector and declaration', () => {
  const {pendingTimingReason} = require('../lib/strikeTiming.ts');
  assert.equal(pendingTimingReason(["TPL: INTERO TURNO; AEREO: VARIE MODALITA"], 'BUS').kind, 'WHOLE_SHIFT');
  assert.equal(pendingTimingReason(["TPL: INTERO TURNO", "TPL: VARIE MODALITA"], 'BUS'), null);
});

test('yearless overnight hours follow the same declaration on either side of New Year', () => {
  const mode = 'DALLE 21.00 DEL 31/12 ALLE 06.00 DEL 01/01';
  assert.deepEqual(parseStrikeTiming(mode, 'TRAIN', '2026-12-31').windows, [{start:'21:00',end:'24:00'}]);
  assert.deepEqual(parseStrikeTiming(mode, 'TRAIN', '2027-01-01').windows, [{start:'00:00',end:'06:00'}]);
  const midnight = parseStrikeTiming(mode.replace('06.00','00.00'), 'TRAIN', '2027-01-01');
  assert.deepEqual(midnight.explicitDates, ['2026-12-31']);
  assert.deepEqual(midnight.windows, []);
});
