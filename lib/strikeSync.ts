import { MIT_URL } from './mitUrl';
import { mitPageUrl, parseRegisterPage, RegisterError, syncDateWindow as registerWindow, type View } from './mitRegister';
import { createHash } from 'node:crypto';
import { fetchMitIpv4, mitConnectionFailure } from './mitTransport';
import { fetchMitRelay, mitRelayConfigured, type MitAcquisition } from './mitRelay';
import { declarationExclusions, generalModesPending, isGeneralDeclaration, restrictedTpl } from './transportDeclaration';
import { METRO_CITY_TAGS } from './strikeSources';
import { eavDepartmentModes } from './operatorDepartments';
import { parseStrikeTiming, scopeTiming } from './strikeTiming';
import * as cheerio from 'cheerio';
import { createClient } from '@supabase/supabase-js';
import {
  canonicalizeRegionValue,
  classifyRegionTags,
  normalizeAirportAffectedLines,
  normalizeProviderList,
} from './strikeNormalization';
import { makeScopeEvidence, extractLineScope } from './strikeScope';
import { getGuaranteeWindows } from './guaranteeWindows';
import { applyLifecycle, primaryLifecycle } from './strikeLifecycle';
import type { TimingEvidence } from './strikeEvidence';

export type StrikeStatus = 'CONFIRMED' | 'CANCELLED' | 'REQUIRES_DETAIL' | 'UNCERTAIN';

export interface StrikeWindow {
  start: string;
  end: string;
}

export interface StrikeRecord {
  date: string;
  category: 'TRAIN' | 'SUBWAY' | 'BUS' | 'AIRPORT';
  provider: string;
  status: StrikeStatus;
  display_time: string;
  duration_hours: string;
  strike_windows: StrikeWindow[];
  guarantee_windows: StrikeWindow[];
  affected_lines: string[];
  region: string;
  data_source?: string;
  source_key?: string;
  source_url?: string;
  raw_payload?: RawStrikeRow;
  last_seen_at?: string;
  timing_evidence?: TimingEvidence | null;
}

export interface RawStrikeRow {
  date: string;
  endDate: string;
  provider: string;
  region: string;
  sector: string;
  province: string;
  modalita: string;
  note: string;
  rilevanza: string;
  proclamationDate: string;
  unions?: string;
  sourceKey?: string;
  sourceUrl?: string;
  sourceStatus?: string;
  rawRegion?: string;
}


const TRANSPORT_SECTORS = ['trasporto pubblico', 'ferroviario', 'aereo'];
const TRANSPORT_CONTEXT_KEYWORDS = [
  'ferroviario',
  'ferrovie',
  'settore ferroviario',
  'ferroviario:',
  'trasporto pubblico locale',
  'settore aereo',
  'trasporto aereo',
  'aeroport',
  'enav',
];
const PASSENGER_RAIL_IMPACT_KEYWORDS = [
  'trenord',
  'trenitalia',
  'italo',
  'ntv',
  'rfi',
  'rete ferroviaria italiana',
  'trasporto viaggiatori',
  'trasporto passeggeri',
  'servizio passeggeri',
  'gruppo ferrovie dello stato',
  'personale di macchina',
  'personale mobile',
  'personale di bordo',
  'equipaggi',
  'macchinisti',
  'capotreno',
  'alta velocita',
  'alta velocità',
];
const FREIGHT_ONLY_RAIL_KEYWORDS = [
  'mercitalia',
  'shunting',
  'terminal',
  'intermodal',
  'interporto',
  'logistica',
  'logistics',
  'cargo',
  'merci',
  'scalo merci',
  'smistamento',
  'raccordi ferroviari',
  'raccordo ferroviario',
  'manovra ferroviaria',
];
const PENDING_STATUSES: StrikeStatus[] = ['REQUIRES_DETAIL', 'UNCERTAIN'];
const CATEGORY_PROVIDER_FALLBACKS: Record<StrikeRecord['category'], string> = {
  TRAIN: '铁路相关人员',
  SUBWAY: '公共交通人员',
  BUS: '公共交通人员',
  AIRPORT: '机场相关人员',
};
const VERIFIED_SUPPLEMENTS: StrikeRecord[] = [
  {
    date: '2026-03-18',
    region: 'MILANO',
    category: 'AIRPORT',
    provider: '机场地勤人员 / 德纳达地服人员',
    status: 'CONFIRMED',
    display_time: '全天 24小时',
    duration_hours: '24小时',
    strike_windows: [{ start: '00:00', end: '24:00' }],
    guarantee_windows: [
      { start: '07:00', end: '10:00' },
      { start: '18:00', end: '21:00' },
    ],
    affected_lines: ['马尔彭萨机场', '利纳特机场'],
    data_source: 'SECONDARY_VERIFIED',
  },
];

function normalizeHeader(header: string) {
  return header.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\*/g, '').replace(/\s+/g, ' ').trim();
}

async function fetchOfficial(kind: View, today:string, acquired?:(receipt:MitAcquisition)=>void, archive?:RawStrikeRow[]) {
  const rows:RawStrikeRow[]=[];
  const seen=new Map<string, {page:number; text:string}>();
  let total:number|undefined;
  for(let page=1; ;page++) {
    const url=mitPageUrl(kind,today,page);
    const errors:string[]=[];
    let result:ReturnType<typeof parseRegisterPage>|undefined;
    let connectionError=false;
    for(let attempt=0;attempt<3;attempt++) {
      const transport=attempt===1 && mitRelayConfigured()?'ITALY_RELAY':
        attempt>0 && connectionError && (attempt===1 || mitRelayConfigured())?'IPV4':'DIRECT';
      try {
        let html:string, fetchedAt:string, edge=false;
        if(transport==='ITALY_RELAY') {
          ({html,fetchedAt,edge}=await fetchMitRelay(url,{},today));
        } else {
          const signal=AbortSignal.timeout(15000);
          const response=transport==='IPV4' ? await fetchMitIpv4(url,{},signal) :
            await fetch(url,{method:'GET',cache:'no-store',signal,redirect:'error'});
          if(!response.ok) {
            await response.body?.cancel();
            if(response.status===404 || response.status===410) throw new RegisterError('MIT source changed HTTP '+response.status);
            throw new Error('MIT returned HTTP '+response.status);
          }
          html=await response.text();
          fetchedAt=new Date().toISOString();
        }
        if(Buffer.byteLength(html)>2_000_000) throw new RegisterError('MIT page exceeds limit');
        result=parseRegisterPage(html,page,kind==='history'?today:undefined);
        acquired?.({transport:edge?'SUPABASE_EDGE':transport,kind,page,fetchedAt,sha256:createHash('sha256').update(html).digest('hex'),
          records:result.rows.length,rowCount:result.rows.length});
        break;
      } catch(error) {
        const code=(error as {cause?:{code?:string}})?.cause?.code;
        const message=(error instanceof Error?error.message:'request failed')+(code && /^[A-Z0-9_]+$/.test(code)?' ('+code+')':'');
        errors.push(transport+' '+message);
        if(error instanceof RegisterError && transport!=='ITALY_RELAY') throw new RegisterError(kind+' page '+page+': '+message);
        connectionError ||= mitConnectionFailure(error);
        if(attempt<2) await new Promise(resolve=>setTimeout(resolve,250*(attempt+1)));
        else throw new Error('MIT /scioperi unavailable after 3 attempts: '+message+' ['+kind+' page '+page+' '+errors.join(', ')+']');
      }
    }
    if(!result || (total!==undefined && total!==result.total)) throw new RegisterError('MIT pagination changed');
    total=result.total;
    if(kind==='upcoming' && result.rows.some(r=>r.sourceStatus!=='In Programma')) throw new RegisterError('Unexpected MIT schedule status');
    for(const raw of result.rows) {
      archive?.push({...raw});
      const key=sourceKeyFor(raw), text=JSON.stringify(raw);
      const prior=seen.get(key);
      if(prior && (prior.page!==page || prior.text!==text)) throw new RegisterError('MIT conflicting or shifted rows '+key);
      seen.set(key,{page,text});
      rows.push(...projectRawRow(raw));
    }
    if(!result.next) return rows;
  }
}

export function fetchAndFilter(today=getRomeTodayIso(),acquired?:(receipt:MitAcquisition)=>void, archive?:RawStrikeRow[]) {
  return fetchOfficial('upcoming',today,acquired,archive);
}

export function fetchRecentRows(today=getRomeTodayIso(),acquired?:(receipt:MitAcquisition)=>void, archive?:RawStrikeRow[]) {
  return fetchOfficial('history',today,acquired,archive);
}

export function syncDateWindow(today=getRomeTodayIso()) { return registerWindow(today); }

function sourceKeyFor(raw:RawStrikeRow) {
  return createHash('sha256').update(JSON.stringify([
    raw.date,raw.provider,raw.unions,raw.proclamationDate,raw.rawRegion ?? raw.region,raw.province,
  ])).digest('hex');
}

export function parseStrikeHtml(html: string): RawStrikeRow[] {
  const $ = cheerio.load(html);
  const rows: RawStrikeRow[] = [];
  let headerIndex: Record<string, number> = {};
  let foundStrikeTable = false;
  let activeTable:unknown;

  $('table tr').each((_, tr) => {
    const ths = $(tr).find('th');
    if (ths.length > 0) {
      const headers = ths.map((__, th) => normalizeHeader($(th).text())).get();
      headerIndex = {};
      headers.forEach((header, index) => {
        if (header) headerIndex[header] = index;
      });
      if (['inizio', 'fine', 'categoria', 'settore', 'modalita', 'regione', 'provincia'].every((key) => headerIndex[key] !== undefined)) {
        foundStrikeTable = true;activeTable=$(tr).closest('table').get(0);
      }
      return;
    }

    if($(tr).closest('table').get(0)!==activeTable)return;
    const cells = $(tr).find('td');
    if (cells.length < 5) return;

    const texts = cells.map((__, td) => $(td).text().trim()).get();
    const dateCol = texts.findIndex((text) => /^\d{2}\/\d{2}\/\d{4}/.test(text));
    if (dateCol === -1) {if(cells.length>5)throw new Error('MIT strike row date missing or changed');return;}

    const getByHeader = (key: string, fallbackIdx?: number) => {
      const index = headerIndex[key];
      if (index !== undefined && index !== null) return texts[index] ?? '';
      if (fallbackIdx !== undefined) return texts[fallbackIdx] ?? '';
      return '';
    };

    const raw: RawStrikeRow = {
      date: getByHeader('inizio', dateCol).trim(),
      endDate: getByHeader('fine', dateCol + 1).trim(),
      provider: getByHeader('categoria', dateCol + 4).trim(),
      sector: getByHeader('settore', dateCol + 3).trim(),
      modalita: getByHeader('modalita', dateCol + 5).trim(),
      rilevanza: getByHeader('rilevanza', dateCol + 6).trim(),
      note: getByHeader('note', dateCol + 7).trim(),
      proclamationDate: getByHeader('data proclamazione').trim(),
      unions: getByHeader('sindacati', dateCol + 2).trim(),
      sourceStatus: getByHeader('stato').trim(),
      sourceUrl: MIT_URL,
      region: getByHeader('regione', dateCol + 9).trim(),
      rawRegion: getByHeader('regione', dateCol + 9).trim(),
      province: getByHeader('provincia', dateCol + 10).trim(),
    };

    rows.push(...projectRawRow(raw));
  });

  if (!foundStrikeTable) {
    throw new Error('MIT strike table missing or changed; refusing to treat this response as no strikes');
  }
  return rows;
}

function projectRawRow(raw:RawStrikeRow):RawStrikeRow[] {
    const valid=(value:string)=>{const m=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);if(!m)return false;const iso=m[3]+'-'+m[2]+'-'+m[1],d=new Date(iso+'T12:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===iso;};
    if(!valid(raw.date)||!valid(raw.endDate)||!raw.provider||!raw.sector||new Date(raw.endDate.split('/').reverse().join('-'))<new Date(raw.date.split('/').reverse().join('-')))throw new Error('MIT strike row malformed; refusing incomplete reconciliation');
    if (!isTransportRelevantRow(raw)) return [];
    const regionTags = classifyRegionTags({
      regionText: raw.region, provinceText: raw.province, sectorText: raw.sector,
      providerText: raw.provider, noteText: raw.note, relevanceText:raw.rilevanza,
    });
    const sourceKey=sourceKeyFor(raw);
    return regionTags.map(region=>({...raw,sourceKey,region:canonicalizeRegionValue(region)}));
}

function isTransportRelevantRow(row: RawStrikeRow) {
  const sectorLow = row.sector.toLowerCase();
  const combined = `${row.sector} ${row.provider} ${row.modalita} ${row.note} ${row.rilevanza}`.toLowerCase();


  if (isGeneralDeclaration(row)) return true;
  if (isCommuterIrrelevantFreightRailRow(row)) return false;
  if (TRANSPORT_SECTORS.some((sector) => sectorLow.includes(sector))) return true;

  return TRANSPORT_CONTEXT_KEYWORDS.some((keyword) => combined.includes(keyword));
}

function isCommuterIrrelevantFreightRailRow(row: RawStrikeRow) {
  const combined = `${row.sector} ${row.provider} ${row.modalita} ${row.note} ${row.rilevanza}`.toLowerCase();
  const railContext =
    row.sector.toLowerCase().includes('ferroviario') ||
    combined.includes('ferroviario') ||
    combined.includes('ferrov');

  if (!railContext || /generale|plurisettorial/i.test(row.sector+' '+row.provider)) return false;

  const hasPassengerImpactSignal = PASSENGER_RAIL_IMPACT_KEYWORDS.some((keyword) => combined.includes(keyword));
  if (hasPassengerImpactSignal) return false;

  return FREIGHT_ONLY_RAIL_KEYWORDS.some((keyword) => combined.includes(keyword));
}

function parseItalianDateToDate(dateStr: string) {
  const [dd, mm, yyyy] = dateStr.split('/');
  if (!dd || !mm || !yyyy) return null;

  const date = new Date(Number(yyyy), Number(mm) - 1, Number(dd));
  return Number.isNaN(date.getTime()) || date.getFullYear() !== Number(yyyy) || date.getMonth() !== Number(mm) - 1 || date.getDate() !== Number(dd) ? null : date;
}

function getDateSpan(startDateStr: string, endDateStr?: string) {
  const start = parseItalianDateToDate(startDateStr);
  const end = parseItalianDateToDate(endDateStr || startDateStr);
  if (!start || !end || end < start) throw new Error(`Invalid official date span: ${startDateStr} - ${endDateStr}`);

  const dates: string[] = [];
  const cursor = new Date(start);
  while (cursor <= end && dates.length < 32) {
    const yyyy = String(cursor.getFullYear());
    const mm = String(cursor.getMonth() + 1).padStart(2, '0');
    const dd = String(cursor.getDate()).padStart(2, '0');
    dates.push(`${yyyy}-${mm}-${dd}`);
    cursor.setDate(cursor.getDate() + 1);
  }
  if (cursor <= end) throw new Error('Official date span exceeds 32 days; refusing to publish a truncated span');

  return dates;
}

function timeToMinutes(time: string) {
  const [hours, minutes] = time.split(':').map(Number);
  if (hours === 24) return 24 * 60;
  return hours * 60 + minutes;
}

function buildDisplayFromWindows(windows: StrikeWindow[]) {
  return windows.length === 1 && windows[0].start === '00:00' && windows[0].end === '24:00'
    ? '全天 24小时'
    : windows.map((window) => `${window.start} - ${window.end}`).join(', ');
}

function buildDurationFromWindows(windows: StrikeWindow[], fallback: string) {
  if (windows.length === 1 && windows[0].start === '00:00' && windows[0].end === '24:00') return '24小时';

  const totalMinutes = windows.reduce((sum, window) => {
    const start = timeToMinutes(window.start);
    let end = timeToMinutes(window.end);
    if (end <= start) end += 24 * 60;
    return sum + Math.max(0, end - start);
  }, 0);

  if (!totalMinutes) return fallback;
  const hours = totalMinutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)}小时`;
}

function splitTimeInfoForDate(
  baseTimeInfo: { hours: string; display: string; windows: StrikeWindow[]; dateSpecific?: boolean },
  dateSpan: string[],
  dateIndex: number
) {
  if (dateSpan.length <= 1 || baseTimeInfo.dateSpecific) {
    return {
      hours: baseTimeInfo.hours,
      display: baseTimeInfo.display,
      windows: baseTimeInfo.windows.map((window) => ({ ...window })),
    };
  }

  const isFullDay =
    baseTimeInfo.windows.some((window) => window.start === '00:00' && window.end === '24:00');

  if (isFullDay) {
    const windows = [{ start: '00:00', end: '24:00' }];
    return {
      hours: '24小时',
      display: '全天 24小时',
      windows,
    };
  }

  const windows = baseTimeInfo.windows.flatMap((window) => {
    const start = timeToMinutes(window.start);
    const end = timeToMinutes(window.end);
    const isOvernight = end <= start;

    if (!isOvernight) {
      return dateIndex === 0 ? [{ ...window }] : [];
    }

    if (dateIndex === 0) return [{ start: window.start, end: '24:00' }];
    if (dateIndex === 1) return [{ start: '00:00', end: window.end }];
    return [];
  });

  const resolvedWindows = windows;
  return {
    hours: buildDurationFromWindows(resolvedWindows, baseTimeInfo.hours),
    display: resolvedWindows.length ? buildDisplayFromWindows(resolvedWindows) : '具体时段待公布',
    windows: resolvedWindows,
  };
}

function getLeadDaysBeforeStrike(dateIso: string, proclamationDate: string) {
  const [yyyy, mm, dd] = dateIso.split('-');
  if (!yyyy || !mm || !dd) return null;

  const strikeDate = new Date(Number(yyyy), Number(mm) - 1, Number(dd));
  const proclaimedAt = parseItalianDateToDate(proclamationDate);
  if (Number.isNaN(strikeDate.getTime()) || !proclaimedAt) return null;

  const diffMs = strikeDate.getTime() - proclaimedAt.getTime();
  return Math.round(diffMs / (24 * 60 * 60 * 1000));
}

function getCategoryModalitaText(modalita: string, category?: StrikeRecord['category']) {
  return scopeTiming(modalita, category);
}

function hasConcreteStrikeTiming(row: RawStrikeRow, category: StrikeRecord['category'], dateIso: string) {
  const modalita = getCategoryModalitaText(row.modalita, category).toLowerCase();
  const combined = `${modalita} ${row.note} ${row.rilevanza}`.toLowerCase();

  return (
    /\b\d+\s*ore\b/i.test(combined) ||
    /dalle\s+\d{1,2}[\.:]\d{2}/i.test(combined) ||
    /\d{1,2}[\.:]\d{2}\s*(?:del\s+\d{1,2}\/\d{1,2})?\s*[-–]\s*\d{1,2}[\.:]\d{2}/i.test(combined) ||
    combined.includes('24 ore') ||
    combined.includes('intero turno') ||
    parseTimeWindows(row.modalita, row.note, row.rilevanza, category, dateIso).dateSpecific === true
  );
}

function shouldTreatAsPending(row: RawStrikeRow, category: StrikeRecord['category'], dateIso: string) {
  if (category !== 'TRAIN') return false;
  if (row.region !== 'NATIONAL') return false;
  if (!row.proclamationDate) return false;

  const leadDays = getLeadDaysBeforeStrike(dateIso, row.proclamationDate);
  if (leadDays === null || leadDays < 14) return false;

  const combined = `${row.provider} ${row.modalita} ${row.note} ${row.rilevanza}`.toLowerCase();
  const hasConcreteTime = hasConcreteStrikeTiming(row, category, dateIso);
  const hasPassengerImpactSignal = PASSENGER_RAIL_IMPACT_KEYWORDS.some((keyword) => combined.includes(keyword));
  const hasRailScopeSignal = hasPassengerImpactSignal || combined.includes('ferroviario') || combined.includes('ferrovie');

  // An explicit railway window in the official table is evidence even after
  // the date has passed; archive corrections must not become pending again.
  if (hasConcreteTime && hasRailScopeSignal) return false;

  return !hasConcreteTime || !hasPassengerImpactSignal;
}

export async function translateText(text: string): Promise<string> {
  if (!text.trim()) return text;
  const apiKey = process.env.DEEPL_API_KEY;
  if (!apiKey) return text;

  try {
    const url = process.env.DEEPL_API_URL || 'https://api-free.deepl.com/v2/translate';
    // An environment override must never silently switch to paid translation.
    if(url!=='https://api-free.deepl.com/v2/translate')return text;
    const params = new URLSearchParams();
    params.append('auth_key', apiKey);
    params.append('text', text);
    params.append('target_lang', 'ZH');

    const response = await fetch(url, { method: 'POST', body: params, redirect:'error', signal: AbortSignal.timeout(4000) });
    if (!response.ok) throw new Error(`DeepL translate failed: ${response.status}`);
    const json = await response.json();
    return json?.translations?.[0]?.text || text;
  } catch {
    console.error('Free translation unavailable; keeping original wording');
    return text;
  }
}

async function normalizeProvider(raw: string, translator = translateText) {
  let source = raw.toUpperCase();
  source = source.replace(/SOC\. /g, '');
  source = source.replace(/SOC\./g, '');
  source = source.replace(/S\.P\.A\./g, '');
  source = source.replace(/S\.R\.L\./g, '');
  source = source.replace(/S\.C\.A\.R\.L\./g, '');
  source = source.trim();

  const translated = await translator(source);
  return normalizeProviderList(source, translated).join(' / ');
}

function getProviderFallback(category: StrikeRecord['category']) {
  return CATEGORY_PROVIDER_FALLBACKS[category];
}

function resolveCategories(provider: string, sector: string, modalita = '', note = '', relevance = ''): StrikeRecord['category'][] {
  const context=[modalita,note,relevance].join('\n');
  const providerLow = provider.toLowerCase();
  const sectorLow = sector.toLowerCase();
  const combinedLow = `${provider} ${sector} ${context}`.toLowerCase();
  const localTransit = /trasporto pubblico|autoferro|\btpl\b/.test(sectorLow);
  const metroNetwork = /\batm\b.*milano|\batac\b|\bgtt\b|\banm\b|\bamt\b.*genova|\bamts\b|circumetnea|brescia.*(?:mobilita|trasporti)/.test(providerLow);
  const specificMode = /metropolitan|\bmetro\b|autobus|\bbus\b|superficie|\btram\b/.test(providerLow);

  const categories = new Set<StrikeRecord['category']>();
  generalModesPending({provider,sector,modalita,note}).forEach(mode=>categories.add(mode));
  if (
    providerLow.includes('trenord') ||
    providerLow.includes('trenitalia') ||
    providerLow.includes('italo') ||
    providerLow.includes('rfi') ||
    combinedLow.includes('ferrov')
  ) {
    categories.add('TRAIN');
  }
  if (
    /\bsea\b/.test(providerLow) ||
    providerLow.includes('enav') ||
    combinedLow.includes('aereo') ||
    combinedLow.includes('aeroport') ||
    combinedLow.includes('easyjet') ||
    combinedLow.includes('adr security')
  ) {
    categories.add('AIRPORT');
  }
  if (combinedLow.includes('trasporto pubblico locale') || combinedLow.includes('autoferro') || /\btpl\b/.test(combinedLow)) {
    categories.add('BUS');
  }

  if (!categories.size && sectorLow.includes('trasporto pubblico')) categories.add('BUS');
  if (/metropolitan|\bmetro\b/.test(providerLow)) categories.add('SUBWAY');
  if (localTransit && metroNetwork && !specificMode) { categories.add('BUS'); categories.add('SUBWAY'); }
  // A named metro division is not a blanket bus announcement. Messina's ATM
  // operates buses/trams, so its acronym alone must never create a metro card.
  if (localTransit && /metropolitan|\bmetro\b/.test(providerLow) && !/autobus|\bbus\b|superficie|\btram\b/.test(providerLow)) categories.delete('BUS');
  const departments = eavDepartmentModes(provider);
  if (localTransit && departments.length) {
    categories.delete('BUS'); categories.delete('SUBWAY');
    departments.forEach(mode => categories.add(mode));
  }
  // An excluded mode does not exclude the other transport modes of a general strike.
  for (const mode of declarationExclusions({ provider, modalita, note })) categories.delete(mode);
  // A railway company may also run buses. A named road-transport division is
  // not evidence that its train crews are striking.
  if (localTransit && /autolinee|automobilistic|\bGOA\b|operatori di esercizio/i.test(provider) && !/ferroviari[oa]|\bDTF\b/i.test(provider)) categories.delete('TRAIN');
  return Array.from(categories);
}

export function parseTimeWindows(durationRaw: string, note: string, _relevance: string, category?: StrikeRecord['category'], dateIso?: string) {
  // Notes are not mixed into durations: they can contain exclusions, guaranteed
  // service windows and times belonging to a different mode of transport.
  return parseStrikeTiming(durationRaw, category, dateIso);
}

function getCategoryDateSpan(row: RawStrikeRow, category: StrikeRecord['category'], fallbackDateSpan: string[]) {
  const timing = parseStrikeTiming(row.modalita, category, fallbackDateSpan[0]);
  return timing.explicitDates.length ? timing.explicitDates : fallbackDateSpan;
}

export async function transformRows(rawRows: RawStrikeRow[]): Promise<StrikeRecord[]> {
  // Reprocessing a previously persisted UNKNOWN must use the same official
  // geography normalization as fresh HTML ingestion, rather than keep its old
  // page-coverage placeholder forever.
  rawRows = rawRows.flatMap(row => ['UNKNOWN', 'OTHER'].includes(row.region) && row.rawRegion ? classifyRegionTags({regionText:row.rawRegion,provinceText:row.province,sectorText:row.sector,providerText:row.provider,noteText:row.note,relevanceText:row.rilevanza}).map(region => ({...row,region})) : [row]);
  // The status-search snapshot follows the upcoming snapshot and is authoritative
  // for revisions. Deduplicate before translations and transformations.
  rawRows = [...new Map(rawRows.map(row => [`${row.sourceKey || JSON.stringify(row)}|${row.region}`, row])).values()];
  // Memoize translation work per run and bound concurrency as city coverage grows.
  const translations = new Map<string, Promise<string>>();
  const translationDeadline=Date.now()+12000;
  const translate = (text: string) => {
    if (!translations.has(text)) translations.set(text, Date.now()<translationDeadline?translateText(text):Promise.resolve(text));
    return translations.get(text)!;
  };
  const rawRecordGroups: StrikeRecord[][] = [];
  for (let offset = 0; offset < rawRows.length; offset += 6) {
  const batch = rawRows.slice(offset, offset + 6);
  rawRecordGroups.push(...await Promise.all(batch.map(async (row) => {
    const baseProviderNorm = row.region === 'MESSINA' && /\bATM\b/i.test(row.provider) ? 'ATM Messina人员' : await normalizeProvider(row.provider, translate);
    const categories = resolveCategories(row.provider, row.sector, row.modalita, row.note, row.rilevanza);
    const dateSpan = getDateSpan(row.date, row.endDate);

    let status: StrikeStatus = 'CONFIRMED';
    const combinedRaw = `${row.provider} ${row.modalita} ${row.note} ${row.rilevanza}`.toLowerCase();
    if (combinedRaw.includes('da definire')) {
      status = 'REQUIRES_DETAIL';
    }

    const recordInputs = categories.flatMap((category) => {
      const categoryDateSpan = getCategoryDateSpan(row, category, dateSpan);
      const restriction = ['BUS','SUBWAY'].includes(category) ? restrictedTpl(row.note) : null;
      const regions = restriction ? restriction.cities.filter(city=>category!=='SUBWAY'||METRO_CITY_TAGS.has(city)) : category==='SUBWAY' && row.region==='NATIONAL' && generalModesPending(row).includes('SUBWAY') ? [...METRO_CITY_TAGS] : [row.region];
      return regions.flatMap(region=>categoryDateSpan.map((dateIso, dateIndex) => ({ dateIso, dateIndex, category, dateSpan: categoryDateSpan, row:{...row,region} })));
    });

    return Promise.all(recordInputs.map(async ({ dateIso, dateIndex, category, dateSpan, row }) => {
      const providerNorm = baseProviderNorm || getProviderFallback(category);
      let resolvedStatus: StrikeStatus = status;
      if (resolvedStatus === 'CONFIRMED' && shouldTreatAsPending(row, category, dateIso)) {
        resolvedStatus = 'REQUIRES_DETAIL';
      }
      const parsedTimeInfo = generalModesPending(row).includes(category) ? {windows:[],hours:'时段待公布',display:'具体时段待公布',dateSpecific:false} : parseTimeWindows(row.modalita, row.note, row.rilevanza, category, dateIso);
      const timeInfo = splitTimeInfoForDate(parsedTimeInfo, dateSpan, dateIndex);
      // Only aviation's protected flight bands are a documented general rule.
      // A city is not an operator, so never donate ATM/ATAC/GTT guarantees.
      const guaranteeWindows = category === 'AIRPORT' && !/cargo/i.test(row.provider) && timeInfo.windows.length ? getGuaranteeWindows({category,dateIso,region:row.region,isFullDay:/\bENAV\b/i.test(row.provider) || /\b24\s*ORE\b/i.test(row.modalita) && timeInfo.windows.some(w=>w.start<='07:00' && w.end>='21:00')}) : [];
      if (!timeInfo.windows.length && resolvedStatus === 'CONFIRMED') resolvedStatus = 'UNCERTAIN';
      const fields=makeScopeEvidence(row,row.region,category,timeInfo.windows,guaranteeWindows);
      const lineScope=extractLineScope(row.note);
      const lines=category==='AIRPORT' ? fields.affectedAirports.value : lineScope==='ALL_LINES' ? ['全部线路'] : lineScope==='UNKNOWN' ? [] : lineScope;

      const dataSource = 'MIT_PRIMARY';
      if (resolvedStatus === 'REQUIRES_DETAIL') resolvedStatus = 'UNCERTAIN';

      const record = {
        date: dateIso,
        category,
        provider: providerNorm,
        region: row.region,
        status: resolvedStatus,
        display_time: timeInfo.display,
        duration_hours: timeInfo.hours,
        strike_windows: timeInfo.windows,
        guarantee_windows: guaranteeWindows,
        affected_lines: lines,
        timing_evidence:{windows:timeInfo.windows.map(w=>({...w,end_kind:'clock' as const})),confidence:'official',sources:[],unions:row.unions || '',conflicts:[],fields},
        data_source: dataSource,
        ...(row.sourceKey ? { source_key: row.sourceKey, source_url: row.sourceUrl || MIT_URL, raw_payload: row, last_seen_at: new Date().toISOString() } : {}),
      } satisfies StrikeRecord;
      const lifecycle = primaryLifecycle(row, category);
      return lifecycle ? applyLifecycle(record, lifecycle, { url: row.sourceUrl || MIT_URL, name: 'Ministero delle Infrastrutture e dei Trasporti', authority: 'official', checked_at: new Date().toISOString(), content_hash: createHash('sha256').update(lifecycle.statement).digest('hex'), excerpt: lifecycle.statement }, 'MIT') : record;
    }));
  })));
  }
  const rawRecords = rawRecordGroups.flat();

  const recordsMap = new Map<string, StrikeRecord>();
  [...rawRecords, ...VERIFIED_SUPPLEMENTS.filter(record => record.date >= getRomeTodayIso())].forEach((record) => {
    const key = `${record.source_key || record.provider}|${record.date}|${record.region}|${record.category}`;
    const existing = recordsMap.get(key);
    if (record.source_key) { recordsMap.set(key, record); return; }
    if (!existing) {
      recordsMap.set(key, record);
      return;
    }

    const mergedStrikeWindows = mergeWindows([...(existing.strike_windows || []), ...(record.strike_windows || [])]);
    const mergedGuarantees = mergeWindows([...(existing.guarantee_windows || []), ...(record.guarantee_windows || [])]);
    const mergedAffectedLines = record.category === 'AIRPORT'
      ? normalizeAirportAffectedLines([...(existing.affected_lines || []), ...(record.affected_lines || [])], {
          contextText: `${existing.provider} ${record.provider} ${[...(existing.affected_lines || []), ...(record.affected_lines || [])].join(' ')}`,
          regionTag: existing.region || record.region,
        })
      : Array.from(new Set([...(existing.affected_lines || []), ...(record.affected_lines || [])]));

    const isFullDay =
      existing.duration_hours === '24小时' ||
      record.duration_hours === '24小时' ||
      mergedStrikeWindows.some((window) => window.start === '00:00' && window.end === '24:00');

    recordsMap.set(key, {
      ...existing,
      status: existing.status === 'CANCELLED' || record.status === 'CANCELLED' ? 'CANCELLED' : record.status,
      duration_hours: isFullDay ? '24小时' : existing.duration_hours || record.duration_hours,
      display_time: isFullDay
        ? '全天 24小时'
        : mergedStrikeWindows.map((window) => `${window.start} - ${window.end}`).join(', '),
      strike_windows: isFullDay ? [{ start: '00:00', end: '24:00' }] : mergedStrikeWindows,
      guarantee_windows: mergedGuarantees,
      affected_lines: mergedAffectedLines,
      data_source: existing.data_source === 'SECONDARY_VERIFIED' || record.data_source === 'SECONDARY_VERIFIED'
        ? 'SECONDARY_VERIFIED'
        : existing.data_source || record.data_source,
    });
  });

  return Array.from(recordsMap.values());
}

// Completeness is a separate check from a successful HTTP request/upsert. Keep
// legitimate exclusions visible in counts, and log each unexplained omission.
export function auditSourceCoverage(rawRows: RawStrikeRow[], records: StrikeRecord[]) {
  const announcements=[...new Map(rawRows.map(r=>[r.sourceKey || JSON.stringify(r),r])).values()];
  const issues:string[]=[];let modeled=0,excluded=0;
  for(const row of announcements) {
    const found=records.filter(r=>row.sourceKey && r.source_key===row.sourceKey);
    const modes=resolveCategories(row.provider,row.sector,row.modalita,row.note,row.rilevanza);
    if(found.length) {
      modeled++;
      const unresolved=found.filter(r=>r.region==='UNKNOWN'||r.region==='OTHER');
      if(unresolved.length) issues.push(`Unprojected passenger geography: ${row.sourceKey} | ${row.provider} | ${row.rawRegion} / ${row.province} | ${unresolved.map(r=>r.category+':'+r.date).join(',')}`);
      for(const mode of modes) {
        const dates=getCategoryDateSpan(row,mode,getDateSpan(row.date,row.endDate));
        for(const date of dates) if(!found.some(r=>r.category===mode&&r.date===date)) issues.push(`Unmodeled passenger mode/day: ${row.sourceKey} | ${mode} | ${date} | ${row.provider}`);
      }
      continue;
    }
    if(!modes.length && declarationExclusions(row).size) {excluded++;continue;}
    issues.push(`Unmodeled passenger declaration: ${row.sourceKey || 'no identity'} | ${row.provider} | ${row.sector}`);
  }
  return {announcements:announcements.length,modeled,excluded,issues};
}

function mergeWindows(windows: StrikeWindow[]) {
  if (windows.length <= 1) return windows;
  const sorted = [...windows].sort((a, b) => a.start.localeCompare(b.start));
  const merged = [sorted[0]];

  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index];
    const last = merged[merged.length - 1];
    if (current.start <= last.end) {
      last.end = current.end > last.end ? current.end : last.end;
    } else {
      merged.push(current);
    }
  }

  return merged;
}

function getRomeTodayIso() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  return formatter.format(new Date());
}

function requiresRegionalTrainImpactVerification(record: Pick<StrikeRecord, 'category' | 'region' | 'status' | 'data_source'>) {
  if (record.category !== 'TRAIN') return false;
  if (record.region !== 'NATIONAL') return false;
  if (record.status !== 'REQUIRES_DETAIL' && record.status !== 'UNCERTAIN') return false;
  if ((record.data_source || 'MIT_PRIMARY') !== 'MIT_PRIMARY') return false;
  return true;
}

function shouldPruneExpiredPendingRecord(record: Pick<StrikeRecord, 'date' | 'category' | 'region' | 'status' | 'data_source'>, todayIso = getRomeTodayIso()) {
  if (!requiresRegionalTrainImpactVerification(record)) return false;
  return record.date < todayIso;
}

function isPendingStatus(status?: string | null) {
  return PENDING_STATUSES.includes((status || '') as StrikeStatus);
}

function isFullDayRecord(record: Pick<StrikeRecord, 'display_time' | 'duration_hours' | 'strike_windows'>) {
  return (
    record.display_time === '全天 24小时' ||
    record.duration_hours === '24小时' ||
    (record.strike_windows || []).some((window) => window.start === '00:00' && window.end === '24:00')
  );
}

function shouldReplaceSameStrikeVariant(
  existing: Pick<StrikeRecord, 'status' | 'display_time' | 'duration_hours' | 'strike_windows'>,
  nextRecord: StrikeRecord
) {
  if (isPendingStatus(existing.status) && !isPendingStatus(nextRecord.status)) return true;

  return (
    existing.status === 'CONFIRMED' &&
    nextRecord.status === 'CONFIRMED' &&
    isFullDayRecord(existing) &&
    !isFullDayRecord(nextRecord)
  );
}

function isVagueProvider(provider?: string | null) {
  const value = (provider || '').trim();
  if (!value) return true;
  return value === '相关人员' || value === '铁路相关人员' || value === '公共交通人员' || value === '机场相关人员';
}

function providerCanSupersedePending(pendingProvider: string | null | undefined, nextProvider: string) {
  if (isVagueProvider(pendingProvider) || isVagueProvider(nextProvider)) return true;

  const pending = normalizeProviderList(pendingProvider || '').join(' / ').toLowerCase();
  const next = normalizeProviderList(nextProvider || '').join(' / ').toLowerCase();
  if (!pending || !next) return true;
  if (pending === next || pending.includes(next) || next.includes(pending)) return true;

  const pendingParts = pending.split(/\s*\/\s*/).filter(Boolean);
  const nextParts = next.split(/\s*\/\s*/).filter(Boolean);
  return pendingParts.some((part) => nextParts.some((nextPart) => part === nextPart || part.includes(nextPart) || nextPart.includes(part)));
}

function regionsOverlap(candidateRegion: string | null | undefined, nextRegion: string) {
  const candidate = canonicalizeRegionValue(candidateRegion || '');
  const next = canonicalizeRegionValue(nextRegion || '');
  return candidate === next || candidate === 'NATIONAL' || next === 'NATIONAL';
}

function canSupersedePendingRecord(
  candidate: Pick<StrikeRecord, 'date' | 'category' | 'region' | 'provider' | 'status'>,
  nextRecord: StrikeRecord
) {
  if (!isPendingStatus(candidate.status)) return false;
  if (nextRecord.status === 'REQUIRES_DETAIL' || nextRecord.status === 'UNCERTAIN') return false;
  if (candidate.date !== nextRecord.date) return false;
  if (candidate.category !== nextRecord.category) return false;
  if (!regionsOverlap(candidate.region, nextRecord.region)) return false;
  return providerCanSupersedePending(candidate.provider, nextRecord.provider);
}

function createDatabaseClient(url: string, key: string) {
  return createClient(url, key);
}

export async function upsertToSupabase(records: StrikeRecord[], database?: ReturnType<typeof createDatabaseClient>, warnings: string[] = []) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!database && (!supabaseUrl || !supabaseKey)) {
    throw new Error('Missing Supabase env vars: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
  }

  const supabase = database || createDatabaseClient(supabaseUrl!, supabaseKey!);
  let affected = 0;
  const sourced = records.filter(record => record.source_key);
  const adoptedIds = new Set<string>();
  if (sourced.length) {
    const dates = [...new Set(sourced.map(record => record.date))];
    const { data: legacy, error } = await supabase.from('strikes').select('id,date,region,category,provider,source_key').in('date', dates).is('source_key', null);
    if (error) throw new Error(`Source schema unavailable: ${error.message}; apply the strike-source migration first`);
    const rows = [];
    for (const record of sourced) {
      const candidates = (legacy || []).filter(row => row.date === record.date && row.region === record.region && row.category === record.category && row.provider === record.provider && !adoptedIds.has(row.id));
      // A legacy ambiguity must not stop unrelated, authoritative announcements.
      // Do not guess an identity; write a new sourced row. The successful snapshot
      // soft-retires unmatched legacy rows and retains them for later review.
      if (candidates.length > 1) warnings.push(`Ambiguous legacy strike: ${record.date} ${record.region} ${record.category}; retained for review`);
      const existing = candidates.length === 1 ? candidates[0] : undefined;
      if (existing) {
        adoptedIds.add(existing.id);
        const { error: adoptError } = await supabase.from('strikes').update({ source_key: record.source_key }).eq('id', existing.id).is('source_key', null);
        if (adoptError) throw new Error(`Legacy adoption failed: ${adoptError.message}`);
      }
      rows.push({ ...record, updated_at: new Date().toISOString() });
    }
    // A stable source key means corrections to arbitrary times and cancelled
    // events overwrite the same row. Timing is deliberately not part of identity.
    const { error: upsertError } = await supabase.from('strikes').upsert(rows, { onConflict: 'source_key,date,region,category', defaultToNull: false });
    if (upsertError) throw new Error(`Source upsert failed: ${upsertError.message}`);
    affected += sourced.length;
  }
  for (const record of records.filter(record => !record.source_key)) {
    const { data: existing, error: lookupError } = await supabase
      .from('strikes')
      .select('id')
      .eq('date', record.date)
      .eq('region', record.region)
      .eq('category', record.category)
      .eq('provider', record.provider)
      .eq('display_time', record.display_time)
      .maybeSingle();

    if (lookupError) throw new Error(`Supabase lookup error: ${lookupError.message}`);

    if (existing?.id) {
      const { error: updateError } = await supabase.from('strikes').update(record).eq('id', existing.id);
      if (updateError) throw new Error(`Supabase update error: ${updateError.message}`);
      affected += 1;
      continue;
    }

    const { data: sameStrikeVariants, error: sameStrikeLookupError } = await supabase
      .from('strikes')
      .select('id, status, display_time, duration_hours, strike_windows')
      .eq('date', record.date)
      .eq('region', record.region)
      .eq('category', record.category)
      .eq('provider', record.provider);

    if (sameStrikeLookupError) throw new Error(`Supabase same-strike lookup error: ${sameStrikeLookupError.message}`);

    const replaceableVariant = (sameStrikeVariants || []).find((variant) => shouldReplaceSameStrikeVariant(variant, record));
    if (replaceableVariant?.id) {
      const { error: replaceError } = await supabase.from('strikes').update(record).eq('id', replaceableVariant.id);
      if (replaceError) throw new Error(`Supabase same-strike replace error: ${replaceError.message}`);
      affected += 1;
      continue;
    }

    if (!isPendingStatus(record.status)) {
      const { data: pendingCandidates, error: pendingLookupError } = await supabase
        .from('strikes')
        .select('id, date, category, region, provider, status')
        .eq('date', record.date)
        .eq('category', record.category)
        .in('status', PENDING_STATUSES);

      if (pendingLookupError) throw new Error(`Supabase pending lookup error: ${pendingLookupError.message}`);

      const supersededPending = (pendingCandidates || []).find((candidate) => canSupersedePendingRecord(candidate, record));
      if (supersededPending?.id) {
        const { error: updatePendingError } = await supabase.from('strikes').update(record).eq('id', supersededPending.id);
        if (updatePendingError) throw new Error(`Supabase pending update error: ${updatePendingError.message}`);
        affected += 1;
        continue;
      }
    }

    const { error: insertError } = await supabase.from('strikes').insert(record);
    if (insertError) {
      throw new Error(`Supabase insert error: ${insertError.message}. Apply the strike-source migration; incompatible records must never be merged to bypass a constraint.`);
    }
    affected += 1;
  }

  return affected;
}

export async function pruneSupersededPendingFromSupabase(records: StrikeRecord[]) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing Supabase env vars: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
  }

  const confirmedOrCancelledRecords = records.filter((record) => !isPendingStatus(record.status));
  if (confirmedOrCancelledRecords.length === 0) return 0;

  const supabase = createClient(supabaseUrl, supabaseKey);
  const dates = Array.from(new Set(confirmedOrCancelledRecords.map((record) => record.date)));

  const { data: candidates, error: lookupError } = await supabase
    .from('strikes')
    .select('id, date, category, region, provider, status')
    .in('date', dates)
    .in('status', PENDING_STATUSES);

  if (lookupError) {
    throw new Error(`Supabase superseded pending lookup error: ${lookupError.message}`);
  }

  const staleIds = (candidates || [])
    .filter((candidate) => confirmedOrCancelledRecords.some((record) => canSupersedePendingRecord(candidate, record)))
    .map((candidate) => candidate.id);

  if (staleIds.length === 0) return 0;

  const { error: deleteError } = await supabase
    .from('strikes')
    .delete()
    .in('id', staleIds);

  if (deleteError) {
    throw new Error(`Supabase superseded pending delete error: ${deleteError.message}`);
  }

  return staleIds.length;
}

export async function pruneExpiredPendingFromSupabase() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing Supabase env vars: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
  }

  const supabase = createClient(supabaseUrl, supabaseKey);
  const todayIso = getRomeTodayIso();

  const { data: candidates, error: lookupError } = await supabase
    .from('strikes')
    .select('id, date, category, region, status, data_source')
    .lte('date', todayIso)
    .eq('category', 'TRAIN')
    .eq('region', 'NATIONAL')
    .in('status', ['REQUIRES_DETAIL', 'UNCERTAIN']);

  if (lookupError) {
    throw new Error(`Supabase prune lookup error: ${lookupError.message}`);
  }

  const staleIds = (candidates || [])
    .filter((record) => shouldPruneExpiredPendingRecord(record, todayIso))
    .map((record) => record.id);

  if (staleIds.length === 0) return 0;

  const { error: deleteError } = await supabase
    .from('strikes')
    .delete()
    .in('id', staleIds);

  if (deleteError) {
    throw new Error(`Supabase prune delete error: ${deleteError.message}`);
  }

  return staleIds.length;
}
