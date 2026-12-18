/* eslint-disable @typescript-eslint/no-require-imports -- TypeScript test harness. */
const fs = require('node:fs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);

const { transformRows } = require('../lib/strikeSync.ts');
const { classifyRegionTags } = require('../lib/strikeNormalization.ts');
const { parseStrikeTiming, pendingTimingReason } = require('../lib/strikeTiming.ts');
const { filterStrikesForRegion } = require('../components/utils.ts');

// Ministry register retrieved Dec 18. The two table dates agree but only
// describe the first day. Keep these expectations independent of the parser.
const notice = {
  sourceKey: '6a8dc739543b4392c65d430426ec23c6a3dc6317f8681a006b49d1f5ba4c181b',
  date: '01/02/2027', endDate: '01/02/2027', sector: 'Plurisettoriale',
  unions: 'USB LAVORO PRIVATO', proclamationDate: '22/11/2026',
  rawRegion: 'Italia', province: 'Tutte', rilevanza: 'Nazionale',
  provider: "PERSONALE AZIENDE ATTIVITA' FERROVIARIE, TRASPORTO PUBBLICO LOCALE, MARITTIMO ED AEREO",
  modalita: "1/2 FERROVIARIO 8 ORE: DALLE 9.00 ALLE 17.00 - 2/2 TPL E MARITTIMO 4 ORE CON MODALITA' TERRITORIALI - 3/2 AEREO: 4 ORE: DALLE 10.00 ALLE 14.00",
  note: '', sourceStatus: 'In Programma',
};

function project(row) {
  return classifyRegionTags({
    regionText: row.rawRegion, provinceText: row.province, sectorText: row.sector,
    providerText: row.provider, noteText: row.note, relevanceText: row.rilevanza,
  }).map(region => ({...row, region}));
}

test('national declaration binds dates to sectors before splitting into passenger occurrences', async () => {
  const events = (await transformRows(project(notice))).sort((a,b) => a.date.localeCompare(b.date));
  assert.deepEqual(events.map(r => [r.date, r.category, r.region, r.status, r.strike_windows]), [
    ['2027-02-01', 'TRAIN', 'NATIONAL', 'CONFIRMED', [{start: '09:00', end: '17:00'}]],
    ['2027-02-02', 'BUS', 'NATIONAL', 'UNCERTAIN', []],
    ['2027-02-03', 'AIRPORT', 'NATIONAL', 'CONFIRMED', [{start: '10:00', end: '14:00'}]],
  ]);
  assert.match(events[1].duration_hours, /^4小时/);
  assert.equal(pendingTimingReason([notice.modalita], 'BUS').kind, 'LOCAL');
  assert.ok(events.every(r => !r.affected_lines.length && r.timing_evidence.fields.lineScope.value.kind === 'UNKNOWN'));
  assert.equal(filterStrikesForRegion(events, 'MILANO').length, 3);
  assert.ok(project({...notice, rilevanza: 'Locale'}).every(r => r.region !== 'NATIONAL'));
  assert.deepEqual(project({...notice, province: 'Torino'}).map(r => r.region), ['TORINO']);
});

test('date prefixes keep repeated sectors on their own days and resolve New Year consistently', () => {
  const text = '31/12 TPL DALLE 08.00 ALLE 10.00; 1/1 MARITTIMO E TPL DALLE 14.00 ALLE 16.00';
  const december = parseStrikeTiming(text, 'BUS', '2026-12-31');
  const january = parseStrikeTiming(text, 'BUS', '2027-01-01');
  assert.deepEqual(december.explicitDates, ['2026-12-31', '2027-01-01']);
  assert.deepEqual(january.explicitDates, december.explicitDates);
  assert.deepEqual(december.windows, [{start:'08:00', end:'10:00'}]);
  assert.deepEqual(january.windows, [{start:'14:00', end:'16:00'}]);
  assert.deepEqual(parseStrikeTiming(text, 'BUS', '2027-01-02').windows, []);
  assert.deepEqual(parseStrikeTiming('31/2 AEREO: DALLE 10 ALLE 14', 'AIRPORT', '2027-02-01').windows, []);
  assert.deepEqual(parseStrikeTiming('FERROVIARIO DALLE 21 DEL 3/2 ALLE 20 DEL 4/2 TPL: 4 ORE', 'BUS', '2027-02-03').explicitDates, []);
});

test('a date before the sector does not truncate its explicit overnight interval', () => {
  const text = '1/2 FERROVIARIO DALLE 21.00 DEL 1/2 ALLE 06.00 DEL 2/2 - 3/2 AEREO 4 ORE';
  const first = parseStrikeTiming(text, 'TRAIN', '2027-02-01');
  assert.deepEqual(first.explicitDates, ['2027-02-01', '2027-02-02']);
  assert.deepEqual(first.windows, [{ start: '21:00', end: '24:00' }]);
  assert.deepEqual(parseStrikeTiming(text, 'TRAIN', '2027-02-02').windows, [{ start: '00:00', end: '06:00' }]);
});

test('compound airport name constrains the Sicilian notice despite misspelled city', async () => {
  const airport = {
    ...notice, sourceKey: 'palermo-airport', sector: 'Aereo', unions: 'OSR UILTUCS-UIL',
    date: '15/01/2027', endDate: '15/01/2027', proclamationDate: '09/12/2026',
    provider: 'PERSONALE SERVIZI DI VIGILANZA E SICUREZZA SOC. SECURPOL PREAAO AEROPORTO FALCONE-BORSELLINO DI PALRMO',
    rawRegion: 'Sicilia', rilevanza: 'Interregionale', modalita: 'INTERA GIORNATA',
  };
  const events = await transformRows(project(airport));
  assert.deepEqual(events.map(r => [r.region, r.category, r.affected_lines]), [['PALERMO', 'AIRPORT', ['巴勒莫机场']]]);
  assert.deepEqual(filterStrikesForRegion(events, 'CATANIA'), []);
  assert.deepEqual(filterStrikesForRegion(events, 'MESSINA'), []);
});
