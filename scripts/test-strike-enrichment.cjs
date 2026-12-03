const fs = require('node:fs');
const ts = require('typescript');
const assert = require('node:assert/strict');
const { test } = require('node:test');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { parseExternalNotices, parseExternalWindows, matchesNotice, applyTimingEvidence, allowedSourceUrl, enrichStrikeTiming, projectCityStrikeNotices } = require('../lib/strikeEnrichment.ts');
const { preserveHistoricalEvidence } = require('../lib/strikeHistory.ts');
const { aggregateStrikes } = require('../components/utils.ts');
const record = (override = {}) => ({ date:'2026-10-09', region:'MILANO', category:'SUBWAY', provider:'米兰交通局人员', status:'UNCERTAIN', display_time:'具体时段待公布', duration_hours:'24小时（时段待公布）', strike_windows:[], guarantee_windows:[], affected_lines:['全部线路'], source_key:'same-mit-identity', source_url:'https://scioperi.mit.gov.it/mit2/public/scioperi', raw_payload:{ provider:'PERSONALE GRUPPO ATM DI MILANO', unions:'CONFIAL TRASPORTI', sector:'Trasporto pubblico locale', modalita:"24 ORE: VARIE MODALITA'", sourceStatus:'Programmato' }, ...override });
const source = (url = 'https://sciopero.net/123-event/') => ({ url, name:'Report', authority:'reported', checked_at:'2026-10-04T14:00:00Z', content_hash:'hash', excerpt:'timing' });
const notice = (override = {}) => ({ date:'2026-10-09', provider:'Atm Milano, Net', territory:'Milano, Monza', unions:'Confial Trasporti', sector:'Trasporto Pubblico Locale', timing:'Atm Milano e Net Trezzo dalle 8.45 alle 15.00 e dalle 18.00 a fine servizio, Net Monza dalle 9.00 alle 11.50 e dalle 14.50 a fine servizio', status:'CONFERMATO', source:source(), ...override });
const expected = [{ start:'08:45', end:'15:00', end_kind:'clock' },{ start:'18:00', end:null, end_kind:'end_of_service' }];
const gestFixture=fs.readFileSync(require('node:path').join(__dirname,'fixtures/gest-official-heading.html'),'utf8');
const cgsseFixture=fs.readFileSync(require('node:path').join(__dirname,'fixtures/cgsse-easyjet-2026-10-detail.html'),'utf8');
const cgsseUrl='https://cgsse.it/calendario-scioperi/dettaglio-sciopero/381220';
const easyJetRecord=()=>record({date:'2026-10-16',region:'NATIONAL',category:'AIRPORT',strike_windows:[{start:'00:00',end:'23:59'}],raw_payload:{provider:'PERSONALE NAVIGANTE SOC. EASYJET AIRLINES LIMITED',unions:'USB LAVORO PRIVATO',sector:'Aereo',modalita:'24 ORE: DALLE 00.00 ALLE 23.59'}});
test('live regulator detail separates company, union and geography and adopts matching official evidence',()=>{
 const notices=parseExternalNotices(cgsseFixture,cgsseUrl,['2026-10-16']);
 assert.equal(notices.length,1);const n=notices[0];
 assert.equal(n.territory,'Nazionale');assert.equal(n.unions,'Usb Lavoro Privato');assert.equal(n.sector,'Trasporto aereo');
 assert.equal(n.timing,'dalle ore 00.00 alle ore 23.59');assert.equal(n.status,'Attivo');
 assert.equal(matchesNotice(n,easyJetRecord()),true);
 const updated=applyTimingEvidence(easyJetRecord(),notices);
 assert.ok(updated.timing_evidence.sources.some(s=>s.url===cgsseUrl&&s.authority==='official'));
 assert.deepEqual(updated.strike_windows,[{start:'00:00',end:'23:59'}]);
 assert.deepEqual(updated.timing_evidence.conflicts,[]);
 const fromDatabase={...easyJetRecord(),strike_windows:[{end:'23:59',start:'00:00'}]};
 assert.deepEqual(applyTimingEvidence(fromDatabase,notices).timing_evidence.conflicts,[]);
 assert.equal(matchesNotice({...n,unions:'AL-COBAS'},easyJetRecord()),false);
 assert.equal(matchesNotice({...n,territory:'Venezia',provider:'SICURITALIA IVRI'},easyJetRecord()),false);
});
test('regulator ignores proclamation dates, unrelated decisions, revocations and malformed detail views',()=>{
 assert.deepEqual(parseExternalNotices(cgsseFixture,cgsseUrl,['2026-09-14']),[]);
 const revoked=cgsseFixture.replace('Attivo</span>','Revocato</span>');
 assert.equal(matchesNotice(parseExternalNotices(revoked,cgsseUrl,['2026-10-16'])[0],easyJetRecord()),false);
 for(const html of [cgsseFixture.replace('dettaglio-section','changed-section'),cgsseFixture+cgsseFixture,cgsseFixture.replace('EASYJET AIRLINE LIMITED',''),cgsseFixture.replace('Attivo</span>','Unknown</span>')])assert.deepEqual(parseExternalNotices(html,cgsseUrl,['2026-10-16']),[]);
 const other='<section id="intervento-section"><h2>Delibere</h2><p>16/10/2026 Roma ATAC USB dalle 8.30 alle 17.00</p></section>';
 assert.equal(parseExternalNotices(cgsseFixture+other,cgsseUrl,['2026-10-16'])[0].timing,'dalle ore 00.00 alle ore 23.59');
});
const gestUrl='https://www.gestramvia.it/10-ottobre-sciopero-aziendale-di-24-ore-indetto-da-cobas/';
const gestRecord=()=>record({date:'2026-10-10',region:'FIRENZE',category:'BUS',affected_lines:[],raw_payload:{provider:'PERSONALE SOC. GEST SERVIZIO TRANVIA DI FIRENZE',unions:'OSP COBAS LAVORO PRIVATO',sector:'Trasporto pubblico locale',modalita:'24 ORE'}});
test('GEST visible publication date, Divi content and heading-only guarantees preserve current lines',()=>{
 const notices=parseExternalNotices(gestFixture,gestUrl,['2026-10-10'],'2026-10-05T12:00:00Z',true);
 const r=applyTimingEvidence(gestRecord(),notices);assert.equal(r.timing_evidence.fields.guaranteeSource,'OFFICIAL_STRIKE_NOTICE');assert.deepEqual(r.guarantee_windows,[{start:'06:30',end:'09:30'},{start:'17:00',end:'20:00'}]);assert.deepEqual(r.affected_lines,['T1','T2']);assert.equal(r.timing_evidence.fields.lineScope.value.kind,'SPECIFIC_LINES');assert.deepEqual(r.timing_evidence.fields.lineScope.value.operatorIds,['GEST_FIRENZE']);assert.ok(r.timing_evidence.sources.some(s=>s.url===gestUrl));
 assert.equal(parseExternalNotices(gestFixture,gestUrl,['2027-10-10'],'2027-10-05T12:00:00Z',true).length,0);
 assert.equal(applyTimingEvidence({...gestRecord(),raw_payload:{...gestRecord().raw_payload,unions:'USB'}},notices).timing_evidence.fields.guaranteeSource,'UNKNOWN');
});
test('full live GEST article preserves T1/T2 before historical workforce grievances',()=>{
 const html=fs.readFileSync(require('node:path').join(__dirname,'fixtures/gest-official-2026-10-live.html'),'utf8');
 const notices=parseExternalNotices(html,gestUrl,['2026-10-10'],'2026-10-06T12:00:00Z',true);
 const r=applyTimingEvidence(gestRecord(),notices);
 assert.deepEqual(r.affected_lines,['T1','T2']);
 assert.equal(r.timing_evidence.fields.guaranteeSource,'OFFICIAL_STRIKE_NOTICE');
 assert.deepEqual(r.guarantee_windows,[{start:'06:30',end:'09:30'},{start:'17:00',end:'20:00'}]);
 assert.ok(r.timing_evidence.sources.some(s=>s.url===gestUrl));
});
test('GEST discovery follows the registered news index without hard-coding the event URL',async()=>{
 const original=global.fetch;const fetched=[];
 global.fetch=async url=>{fetched.push(String(url));return new Response(String(url)===gestUrl?gestFixture:String(url)==='https://www.gestramvia.it/news/'?`<main><a href="${gestUrl}">10 ottobre, sciopero aziendale COBAS</a></main>`:'<main>News</main>',{headers:{'content-type':'text/html'}});};
 try{const r=await enrichStrikeTiming([gestRecord()],[],new Date('2026-10-05T12:00:00Z'));assert.ok(fetched.includes(gestUrl));assert.deepEqual(r.records[0].affected_lines,['T1','T2']);assert.equal(r.records[0].timing_evidence.fields.guaranteeSource,'OFFICIAL_STRIKE_NOTICE');}finally{global.fetch=original;}
});
const detailHtml = (timing = notice().timing) => `<main><article class="detail-container"><h1>Sciopero Atm Milano, Net del 09-10-2026</h1>${Object.entries({"Data Dell'evento":'09-10-2026','Ambito Territoriale':'Milano, Monza','Sigle Sindacali':'Confial Trasporti','Settore Coinvolto':'Trasporto Pubblico Locale','Orari E Fasce':timing,'Stato Attuale':'CONFERMATO'}).map(([k,v])=>`<div class="detail-row"><div class="detail-label">${k}</div><div class="detail-value">${v}</div></div>`).join('')}</article></main>`;

test('city projections keep one row per source, date, city and mode', () => {
  const generic = {
    ...record().raw_payload,
    provider: 'SCIOPERO GENERALE CATEGORIE PUBBLICHE E PRIVATE',
  };
  const bus = record({ region: 'NATIONAL', category: 'BUS', raw_payload: generic });
  const subway = record({ region: 'NATIONAL', raw_payload: generic, last_seen_at: '2026-10-09T05:00:00Z' });
  const operator = notice({
    territory: 'Milano',
    provider: 'ATM Milano',
    timing: 'ATM Milano metropolitana: dalle 8 alle 15; autobus: dalle 9 alle 13',
    source: { ...source('https://www.atm.it/it/AtmNews/notice.aspx'), authority: 'official' },
  });
  const projections = projectCityStrikeNotices([bus, subway], [bus, subway], [operator]);
  assert.deepEqual(projections.filter(row => row.region === 'MILANO').map(row => [row.category, row.display_time]), [
    ['SUBWAY', '08:00 - 15:00'],
    ['BUS', '09:00 - 13:00'],
  ]);
  assert.equal(projections.find(row => row.region === 'MILANO' && row.category === 'SUBWAY').last_seen_at, subway.last_seen_at);
  const existing = record({ status: 'CANCELLED' });
  const independent = { ...bus, source_key: 'another-declaration' };
  const all = [existing, bus, subway, independent];
  const additional = projectCityStrikeNotices(all, [bus, subway, independent], [operator]);
  assert.equal(additional.some(row => row.source_key === existing.source_key && row.region === 'MILANO' && row.category === 'SUBWAY'), false);
  assert.equal(additional.some(row => row.source_key === independent.source_key && row.region === 'MILANO' && row.category === 'SUBWAY'), true);
});

test('scopes ATM hours away from Monza and preserves end-of-service without inventing midnight', () => {
  assert.deepEqual(parseExternalWindows(notice().timing, record()), expected);
});
test('whole-hour phrasing and separate metro/bus clauses have the correct scope', () => {
  assert.deepEqual(parseExternalWindows('Atm Milano metropolitana: dalle 8 alle 15; autobus: dalle 9 alle 13',record()), [{start:'08:00',end:'15:00',end_kind:'clock'}]);
  assert.deepEqual(parseExternalWindows('Atm Milano dalle 8:45 alle 15 e dalle 18 a fine servizio',record()), expected);
});
test('AL COBAS staff clause never imports the separate Trezzo evening window', () => {
  assert.deepEqual(parseExternalWindows('Gruppo Atm Personale Viaggiante Di Superficie, Metropolitana, Agenti Di Stazione, Serv. Poma 8.45-15.00 Net - Urbano Monza: 9.00-11.50 e 14.50-fine Servizio, Extraurbano Trezzo 8.45-15.00 e 18.00-fine Servizio', record()), expected.slice(0,1));
});
test('guarantees, previous strikes, impossible clocks, and unanchored overnight times remain unresolved', () => {
  for (const text of ['Servizi garantiti dalle 8.45 alle 15.00', 'Negli ultimi scioperi dalle 8.45 alle 15.00', '8.80-15.00', '25.00-26.00', '21.00-6.00']) assert.deepEqual(parseExternalWindows(text,record()), []);
});
test('calendar rows do not mix dates and unions of neighboring announcements', () => {
  const html = '<main><table><tr><td>9 Ottobre 2026 ATM Milano</td><td>Confial Trasporti</td><td>8:45–15:00 e 18:00–fine servizio</td></tr><tr><td>10 Ottobre 2026 ATM Milano</td><td>AL-COBAS</td><td>9:00–11:00</td></tr></table></main>';
  const parsed = parseExternalNotices(html,source().url,['2026-10-09']);
  assert.equal(parsed.length,1);assert.equal(parsed[0].unions,'Confial Trasporti');assert.deepEqual(parseExternalWindows(parsed[0].timing,record()),expected);
});
test('structured date and union are required, and cancellation wins over reports', () => {
  assert.equal(matchesNotice(notice(),record()),true);
  for (const n of [notice({date:'2027-10-09'}),notice({unions:'AL-COBAS'}),notice({territory:'Roma',provider:'Atac Roma',timing:'Atac 8:45-15:00'}),notice({status:'REVOCATO'})]) assert.equal(matchesNotice(n,record()),false);
  assert.equal(matchesNotice(notice(),record({status:'CANCELLED'})),false);
  assert.equal(matchesNotice(notice({unions:'AL COBAS'}),record({raw_payload:{...record().raw_payload,unions:'COBAS'}})),false);
});
test('matching external notice fills operational hours, preserves MIT identity and leaves guarantees empty', () => {
  const updated = applyTimingEvidence(record(),[notice()]);
  assert.equal(updated.source_key,'same-mit-identity');assert.equal(updated.source_url,record().source_url);assert.equal(updated.status,'CONFIRMED');assert.equal(updated.timing_evidence.confidence,'reported');assert.deepEqual(updated.timing_evidence.windows,expected);assert.deepEqual(updated.guarantee_windows,[]);assert.equal(updated.display_time,'08:45 - 15:00, 18:00 - 运营结束');assert.deepEqual(updated.strike_windows,[{start:'08:45',end:'15:00'}]);
});
test('same-authority disagreements are retained for review and never adopted by majority', () => {
  const changed = notice({timing:'Atm Milano 9.00-15.00',source:source('https://www.virgilio.it/notizie/test')});
  const updated = applyTimingEvidence(record(),[notice(),notice(),changed]);
  assert.equal(updated.status,'UNCERTAIN');assert.equal(updated.timing_evidence.confidence,'conflict');assert.equal(updated.strike_windows.length,0);assert.equal(updated.timing_evidence.conflicts.length,2);
});
test('explicit MIT clocks win; an unqualified 24-hour duration can receive operational detail', () => {
  const explicit=record({status:'CONFIRMED',strike_windows:[{start:'09:00',end:'15:00'}]});
  assert.deepEqual(applyTimingEvidence(explicit,[notice()]).strike_windows,explicit.strike_windows);
  const whole=record({status:'CONFIRMED',strike_windows:[{start:'00:00',end:'24:00'}],raw_payload:{...record().raw_payload,modalita:'24 ORE'}});
  assert.deepEqual(applyTimingEvidence(whole,[notice()]).timing_evidence.windows,expected);
});
test('operator announcement outranks media, but the media disagreement remains visible in evidence', () => {
  const official=notice({source:{...source('https://www.atm.it/it/AtmNews/notice.aspx'),authority:'official'},timing:'Atm Milano 9.00-15.00'});
  const updated=applyTimingEvidence(record(),[notice(),official]);
  assert.equal(updated.display_time,'09:00 - 15:00');assert.equal(updated.timing_evidence.confidence,'official');assert.equal(updated.timing_evidence.conflicts.length,1);
});
test('dated operator operational timing outranks a shorter regulator proclamation but retains its conflict',()=>{
 const operator=notice({source:{...source('https://www.atm.it/it/ViaggiaConNoi/InfoTraffico/Pagine/Sciopero9ottobre.aspx'),authority:'official'}});
 const regulator=notice({timing:'ATM Milano 8.45-15.00',source:{...source('https://cgsse.it/calendario-scioperi/dettaglio-sciopero/380241'),authority:'official'}});
 for(const notices of [[operator,regulator],[regulator,operator]]){const updated=applyTimingEvidence(record(),notices);assert.deepEqual(updated.timing_evidence.windows,expected);assert.equal(updated.timing_evidence.confidence,'official');assert.equal(updated.timing_evidence.fields.timing.url,operator.source.url);assert.ok(updated.timing_evidence.conflicts.some(c=>c.url===regulator.source.url));assert.ok(updated.timing_evidence.sources.some(s=>s.url===regulator.source.url));}
 assert.deepEqual(applyTimingEvidence(record(),[regulator]).timing_evidence.windows,[{start:'08:45',end:'15:00',end_kind:'clock'}]);
 const disagreeing=notice({timing:'ATM Milano 9.00-15.00',source:{...source('https://www.atm.it/it/AtmNews/second.aspx'),authority:'official'}});
 assert.equal(applyTimingEvidence(record(),[operator,disagreeing,regulator]).timing_evidence.confidence,'conflict');
});
test('journey aggregation preserves symbolic endpoints and underlying distinct notices', () => {
  const a=applyTimingEvidence(record(),[notice()]);
  const b=applyTimingEvidence(record({source_key:'other'}),[notice()]);
  const c=applyTimingEvidence(record({source_key:'third'}),[notice({timing:'Atm Milano 8.45-15.00'})]);
  const rows=aggregateStrikes([a,b,c]).filter(r=>r.category === "SUBWAY");assert.equal(rows.length,1);assert.equal(rows[0].strike_events.length,3);assert.equal(rows[0].display_time,a.display_time);assert.deepEqual(rows[0].timing_evidence.windows,expected);
});
test('discovery rejects private URLs, credentials, nonstandard ports and redirects outside approved hosts', () => {
  for(const url of ['http://sciopero.net/', 'https://127.0.0.1/', 'https://localhost/', 'https://sciopero.net.evil.example/', 'https://user:pass@sciopero.net/', 'https://sciopero.net:8443/']) assert.equal(allowedSourceUrl(url),false);
  assert.equal(allowedSourceUrl(source().url),true);
});
test('scheduled discovery finds a new article from the current index, then notices a changed time on the next run', async () => {
  const original=global.fetch;let timing=notice().timing;
  global.fetch=async url=>new Response(String(url).includes('/123-new-')?detailHtml(timing):String(url).includes('sciopero.net/settore/')?'<div class="strike-item">09-10-2026 ATM Milano<a href="/123-new-article/">Dettagli</a></div>':'<main><h1>Current notices</h1></main>',{headers:{'content-type':'text/html'}});
  try {
    const a=await enrichStrikeTiming([record()],[],new Date('2026-10-04T12:00:00Z'));
    assert.equal(a.enriched,1);assert.equal(a.records[0].display_time,'08:45 - 15:00, 18:00 - 运营结束');
    timing='Atm Milano 9.15-13.30';
    const b=await enrichStrikeTiming([record()],[],new Date('2026-10-05T12:00:00Z'));
    assert.equal(b.records[0].source_key,a.records[0].source_key);assert.equal(b.records[0].display_time,'09:15 - 13:30');
  } finally {global.fetch=original;}
});
test('source outage clears previous supplemental evidence instead of keeping obsolete hours', async () => {
  const original=global.fetch;global.fetch=async()=>new Response('outage',{status:503});
  try {const warnings=[];const r=await enrichStrikeTiming([record({timing_evidence:{windows:expected}})],warnings,new Date('2026-10-04T12:00:00Z'));assert.ok(warnings.length);assert.deepEqual(r.records[0].timing_evidence.windows,[]);assert.deepEqual(r.records[0].timing_evidence.sources,[]);assert.equal(r.records[0].status,'UNCERTAIN');}finally{global.fetch=original;}
});

test('a strike moving from today into yesterday still rereads its dated operator article', async () => {
  const original=global.fetch, url='https://www.atm.it/it/ViaggiaConNoi/InfoTraffico/Pagine/Sciopero9ottobre.aspx';
  const article='<main><h1>Sciopero 9 ottobre 2026</h1><p>Le nostre linee potrebbero non essere garantite dalle 8:45 alle 15 e dalle 18 a fine servizio.</p></main>';
  const fetched=[];
  global.fetch=async input=>{fetched.push(String(input));return new Response(String(input)===url?article:'<main>News</main>',{headers:{'content-type':'text/html'}});};
  try {
    const saved=applyTimingEvidence(record(),[notice({source:{...source(url),authority:'official'}})]);
    const today=await enrichStrikeTiming([record()],[],new Date('2026-10-09T12:00:00Z'),Date.now()+10000,[saved]);
    const yesterday=await enrichStrikeTiming([record({raw_payload:{...record().raw_payload,sourceStatus:'Effettuato'}})],[],new Date('2026-10-10T12:00:00Z'),Date.now()+10000,[saved]);
    assert.deepEqual(yesterday.records[0].timing_evidence.windows,today.records[0].timing_evidence.windows);
    assert.deepEqual(yesterday.records[0].timing_evidence.windows,expected);
    assert.equal(yesterday.records[0].status,'CONFIRMED');assert.ok(fetched.includes(url));
  } finally {global.fetch=original;}
});

const historical = () => applyTimingEvidence(record(),[notice({source:{...source('https://www.atm.it/it/ViaggiaConNoi/InfoTraffico/Pagine/Sciopero9ottobre.aspx'),authority:'official'},field_text:'Le nostre linee',guarantee_windows:[{start:'15:00',end:'18:00'}]})]);
const yesterdayRaw = () => applyTimingEvidence(record({raw_payload:{...record().raw_payload,sourceStatus:'Effettuato'},last_seen_at:'2026-10-10T05:10:00Z'}),[]);

test('past source outage retains timing, symbolic endpoint, guarantees and lines with original proof timestamps', () => {
  const old=historical(), fresh=yesterdayRaw(), frozen=structuredClone(old);
  fresh.timing_evidence.fields.noticeDiscovery={checkedAt:'2026-10-10T05:10:00Z',status:'UNAVAILABLE',sources:[]};
  const kept=preserveHistoricalEvidence([fresh],[old],'2026-10-10')[0];
  for(const k of ['status','display_time','duration_hours','strike_windows','guarantee_windows','affected_lines']) assert.deepEqual(kept[k],old[k]);
  assert.deepEqual(kept.timing_evidence.windows,expected);
  assert.deepEqual(kept.timing_evidence.fields.lineScope,old.timing_evidence.fields.lineScope);
  assert.deepEqual(kept.timing_evidence.fields.guaranteeEvidenceWindows,old.timing_evidence.fields.guaranteeEvidenceWindows);
  assert.equal(kept.last_seen_at,fresh.last_seen_at);assert.equal(kept.raw_payload.sourceStatus,'Effettuato');
  assert.equal(kept.timing_evidence.sources[0].checked_at,old.timing_evidence.sources[0].checked_at);
  assert.equal(kept.timing_evidence.fields.noticeDiscovery.status,'UNAVAILABLE');assert.deepEqual(old,frozen);
});

test('today/future source outages keep the existing refresh behavior, not saved historical facts', () => {
  for(const today of ['2026-10-08','2026-10-09']) {
    const fresh=yesterdayRaw();assert.strictEqual(preserveHistoricalEvidence([fresh],[historical()],today)[0],fresh);
  }
});

test('past corrections, cancellations and differing identity never inherit the previous snapshot', () => {
  const old=historical();
  const revised=yesterdayRaw();revised.raw_payload.modalita='DALLE 09.00 ALLE 13.00';
  const noted=yesterdayRaw();noted.raw_payload.note='Nuove modalita';
  for(const fresh of [revised,noted,{...yesterdayRaw(),status:'CANCELLED'}, {...yesterdayRaw(),source_key:'other'}, {...yesterdayRaw(),region:'ROMA'}, {...yesterdayRaw(),category:'BUS'}, {...yesterdayRaw(),date:'2026-10-08'}]) assert.strictEqual(preserveHistoricalEvidence([fresh],[old],'2026-10-10')[0],fresh);
  for(const invalid of [{...old,status:'CANCELLED'},{...old,status:'STALE'},{...old,raw_payload:undefined},{...old,source_key:undefined}]) {
    const fresh=yesterdayRaw();assert.strictEqual(preserveHistoricalEvidence([fresh],[invalid],'2026-10-10')[0],fresh);
  }
});

test('a newly matched official past timing revision wins without clearing unpublished guarantees or lines', () => {
  const old=historical();
  const fresh=applyTimingEvidence(yesterdayRaw(),[notice({timing:'Atm Milano 9.15-13.30',source:{...source('https://www.atm.it/it/new-notice'),authority:'official'}})]);
  const result=preserveHistoricalEvidence([fresh],[old],'2026-10-10')[0];
  assert.deepEqual(result.timing_evidence.windows,[{start:'09:15',end:'13:30',end_kind:'clock'}]);
  assert.deepEqual(result.guarantee_windows,old.guarantee_windows);
  assert.deepEqual(result.timing_evidence.fields.lineScope,old.timing_evidence.fields.lineScope);
});

test('current past evidence conflicts and genuinely unknown past records are not made confirmed', () => {
  const old=historical();
  const conflict=applyTimingEvidence(yesterdayRaw(),[notice(),notice({timing:'Atm Milano 10.00-13.00',source:source('https://www.virgilio.it/notizie/test')})]);
  assert.equal(conflict.timing_evidence.confidence,'conflict');assert.strictEqual(preserveHistoricalEvidence([conflict],[old],'2026-10-10')[0],conflict);
  const unknown=yesterdayRaw();assert.strictEqual(preserveHistoricalEvidence([unknown],[yesterdayRaw()],'2026-10-10')[0],unknown);
});

test('a rechecked unchanged past line scope retains its previously verified route membership and schedule', () => {
  const old=historical();old.timing_evidence.fields.routeMembership={value:{status:'COMPLETE'},source:'OPERATOR_OFFICIAL'};
  old.timing_evidence.fields.serviceSchedule={value:{status:'COMPLETE'},source:'OPERATOR_OFFICIAL'};
  const fresh=applyTimingEvidence(yesterdayRaw(),[notice({source:{...source('https://www.atm.it/it/new-notice'),authority:'official'},field_text:'Le nostre linee'})]);
  const result=preserveHistoricalEvidence([fresh],[old],'2026-10-10')[0];
  assert.deepEqual(result.timing_evidence.fields.routeMembership,old.timing_evidence.fields.routeMembership);
  assert.deepEqual(result.timing_evidence.fields.serviceSchedule,old.timing_evidence.fields.serviceSchedule);
});

test('yearless official index notices use the same Rome seven-day history window after midnight', () => {
  const html=fs.readFileSync(__dirname+'/fixtures/atm-2026-10-09.html','utf8'),url='https://www.atm.it/it/ViaggiaConNoi/InfoTraffico/Pagine/Sciopero9ottobre.aspx';
  for(const checked of ['2026-10-10T05:10:00Z','2026-10-16T20:00:00Z']) assert.ok(parseExternalNotices(html,url,['2026-10-09'],checked,true).length);
  assert.equal(parseExternalNotices(html,url,['2026-10-09'],'2026-10-17T05:10:00Z',true).length,0);
  assert.equal(parseExternalNotices(html,url,['2026-10-09'],'2026-10-10T05:10:00Z',false).length,0);
  assert.equal(parseExternalNotices(html,url,['2027-10-09'],'2026-10-10T05:10:00Z',true).length,0);
});

test('past sourced operator guarantee profiles survive even without a secondary timing article', () => {
  const {applyGuaranteeProfile}=require('../lib/operatorGuaranteeProfiles.ts');
  const fresh=applyTimingEvidence(record({status:'CONFIRMED',strike_windows:[{start:'00:00',end:'24:00'}],raw_payload:{...record().raw_payload,modalita:'24 ORE'}}),[]);
  const old=applyGuaranteeProfile(fresh);assert.equal(old.timing_evidence.sources.length,0);
  assert.equal(old.timing_evidence.fields.guaranteeSource,'OPERATOR_RULE');
  const result=preserveHistoricalEvidence([fresh],[old],'2026-10-10')[0];
  assert.deepEqual(result.guarantee_windows,old.guarantee_windows);
  assert.deepEqual(result.timing_evidence.fields.guaranteeEvidenceWindows,old.timing_evidence.fields.guaranteeEvidenceWindows);
});

test('ATM Milan December 4 notice scopes its clocks to Linee ATM and excludes Como', () => {
  const date = '2026-12-04';
  const official = 'https://www.atm.it/it/ViaggiaConNoi/InfoTraffico/Pagine/Sciopero4dic.aspx';
  const html = `<main><article><h2>Sciopero generale nazionale venerdì 4 dicembre</h2>
  <p>Venerdì 4 dicembre i sindacati USB e AL COBAS hanno proclamato uno sciopero generale a livello nazionale.</p>
  <h3>Linee ATM</h3><p>Le nostre linee potrebbero non essere garantite <strong>dalle 8:45 alle 15 e dopo le 18, fino al termine del servizio.</strong></p>
  <h3>Funicolare Como-Brunate</h3><p>Il servizio potrebbe non essere garantito dalle 8:30 alle 16:30 e dopo le 19:30, fino al termine del servizio.</p>
  </article></main>`;
  const notices = parseExternalNotices(html, official, [date], '2026-12-03T22:04:00Z', true);
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0].cities, ['MILANO']);
  const national = record({date, category:'BUS', region:'NATIONAL', raw_payload:{...record().raw_payload,provider:'SCIOPERO GENERALE CATEGORIE PUBBLICHE E PRIVATE',unions:'USB / AL COBAS'}});
  assert.equal(matchesNotice(notices[0], national), false);
  assert.deepEqual(projectCityStrikeNotices([national], [national], notices).find(r=>r.region==='MILANO' && r.category==='BUS')?.timing_evidence?.windows, expected);
  assert.deepEqual(notices[0].guarantee_windows || [], []);
});

test('TPER local interruption is neither a nationwide time nor a guarantee', () => {
  const date = '2026-12-04';
  const official = 'https://www.tper.it/sciopero4dicembre2026';
  const html = `<main><article><h2>Sciopero generale nazionale di venerdì 4 dicembre 2026</h2><p>Per venerdì 4 dicembre 2026 i sindacati CUB hanno indetto uno sciopero.</p>
  <h3>SERVIZI DI BUS TPER DI BOLOGNA E FERRARA NON GARANTITI DALLE ORE 8.30 ALLE ORE 16.30 E DALLE ORE 19.30 A FINE SERVIZIO</h3>
  <p>Lo sciopero è stato indetto a livello nazionale.</p>
  <h3>Per il personale viaggiante TPER lo sciopero si svolgerà, nel rispetto delle fasce di garanzia, dalle ore 8.30 alle ore 16.30 e dalle ore 19.30 a fine servizio.</h3>
  <h3>Negli orari di sciopero i servizi di trasporto non saranno garantiti.</h3>
  <p>Per il bacino di Bologna saranno garantite le corse dalle ore 16.30 alle 19.30.</p>
  </article></main>`;
  const notices = parseExternalNotices(html, official, [date], '2026-12-03T22:04:00Z', true);
  const national = record({date, category:'BUS', region:'NATIONAL', raw_payload:{...record().raw_payload,provider:'SCIOPERO GENERALE CATEGORIE PUBBLICHE E PRIVATE',unions:'CUB'}});
  const local = {...national,region:'BOLOGNA'};
  assert.ok(notices.some(n=>matchesNotice(n, local)));
  assert.ok(notices.every(n=>!matchesNotice(n, national) && !matchesNotice(n, {...national,region:'MILANO'})));
  assert.ok(notices.every(n=>!(n.guarantee_windows || []).some(w=>w.start==='08:30' || w.start==='19:30')));
  const qualifier = notices.find(n=>n.timing.includes('nel rispetto'));
  assert.ok(qualifier);
  assert.deepEqual(parseExternalWindows(qualifier.timing,local), [{start:'08:30',end:'16:30',end_kind:'clock'},{start:'19:30',end:null,end_kind:'end_of_service'}]);
});

test('incomplete timing evidence falls back to the default scope without breaking city feeds', () => {
  const {filterStrikesForRegion} = require('../components/utils.ts');
  const input = record({category:'BUS', timing_evidence:{fields:{}, windows:expected, sources:[], conflicts:[], confidence:'official'}});
  const result = aggregateStrikes(filterStrikesForRegion([input],'MILANO'),'MILANO');
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].timing_evidence.windows,expected);
});
