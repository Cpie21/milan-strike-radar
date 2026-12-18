import DataUnavailable from '../DataUnavailable';
import { connection } from 'next/server';
import { CITIES, cityPath, resolveCity } from '../../lib/cities';
import { addDaysIso } from '../../lib/romeDate';
import { pendingTimingReason } from '../../lib/strikeTiming';
import { readCityStrikes, readSyncState, romeToday, serverDatabase } from '../../lib/strikeQuery';
import { windowsDisplay, type StrikeEvent } from '../../lib/strikePresentation';
import type { TimingEvidence } from '../../lib/strikeEvidence';
import { geographyContext, indirectRail, railTitle, scopeOf, scopeTitle } from '../../lib/strikeScope';
import { translateProvider } from '../i18n';
import { providerEnRule, providerZh } from '../../lib/providerZh';
import { aggregateStrikes, filterStrikesForRegion } from '../utils';
import { cardGuaranteeWindows, lineScopeLabels } from '../../lib/strikeCardEvidence';
import { scheduleClockLabel, scheduledEndpoint, type ServiceSchedule } from '../../lib/serviceSchedule';
import type { LineScope } from '../../lib/lineScope';
import type { EvidenceWindow } from '../../lib/strikeEvidence';
import type { OfficialStrikeRecord } from '../../lib/officialStrikeRecord';
import type { CardStatus, GuaranteeSource, Mode, ModeCard, OfficialRecord, Quote, Source } from '../../lib/lab/model';
import { AVIATION_STRIKE_SOURCES, CITY_STRIKE_SOURCES, NATIONAL_STRIKE_SOURCES } from '../../lib/strikeSources';
import LabApp from './LabApp';
import { translateAll } from '../../lib/lab/translate';

// One city's page, built on the server. Statically cached and refreshed by
// the sync (app/api/cron/sync-strikes revalidates every city path); the day
// a link points at (?date=) is picked up in the browser (LabApp).

type Aggregated = {
  id: string;
  date: string;
  category: Mode;
  status: CardStatus;
  provider?: string;
  region?: string;
  guarantee_windows?: { start: string; end: string }[];
  affected_lines?: string[];
  has_unknown_timing?: boolean;
  display_time?: string;
  guaranteeSource?: GuaranteeSource;
  lineScope?: string;
  lineImpacts?: { impact?: { presentation?: { zh: string; en: string; showLineSection: boolean }; lineMembership?: { value?: { routes?: { id?: string }[] } }; declaredScope?: { value?: { kind?: string; affectedLineNames?: string[] } } } }[];
  lineScopeEvidence?: LineScope;
  guaranteeEvidenceWindows?: EvidenceWindow[];
  serviceSchedule?: ServiceSchedule;
  timing_evidence?: TimingEvidence;
  strike_events?: (StrikeEvent & { official_record?: OfficialStrikeRecord | null })[];
};

const toSources = (event: StrikeEvent): Source[] => [
  ...(event.source_url ? [{ name: '意大利交通部 MIT', url: event.source_url, authority: 'official' }] : []),
  ...(event.timing_evidence?.sources || []).map(s => ({ name: s.name, url: s.url, authority: s.authority })),
];

// Rome clock at render time, so the first frame already shows the right sky.
function romeMinutesNow() {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()).split(':').map(Number);
  return h * 60 + m;
}

const unique = (sources: Source[]) => sources.filter((s, i) => sources.findIndex(o => o.url === s.url) === i);

const KNOWN_SOURCES = [...CITY_STRIKE_SOURCES, ...AVIATION_STRIKE_SOURCES, ...NATIONAL_STRIKE_SOURCES];
function sourceName(url: string) {
  try {
    const host = new URL(url).hostname;
    return KNOWN_SOURCES.find(s => s.urls.some(u => new URL(u).hostname === host))?.name ?? host.replace(/^www\./, '');
  } catch { return url; }
}

// The MIT register entry of each event, as the backend now ships it
// (strike_events[i].official_record; MIT's own clocks only).
function recordsFor(events: Aggregated['strike_events'] = []): OfficialRecord[] {
  const seen = new Set<string>();
  return events.flatMap(e => {
    const r = e.official_record;
    const key = e.source_key || String(e.id);
    if (!r || seen.has(key)) return [];
    seen.add(key);
    return [{ unions: r.unions || e.unions || '', workforce: r.workforce, sector: r.sector, relevance: r.relevance, area: r.area, mode: r.mode, proclaimed: r.proclaimed, windows: r.windows, url: r.url }];
  });
}

function quotesFor(events: StrikeEvent[]): Quote[] {
  const quotes: Quote[] = [];
  for (const e of events) {
    const timing = e.timing_evidence?.fields?.timing;
    if (timing?.url && timing.excerpt) quotes.push({ name: sourceName(timing.url), url: timing.url, excerpt: timing.excerpt, checkedAt: null, official: timing.source === 'OPERATOR_OFFICIAL' || timing.source === 'MIT' });
    for (const s of e.timing_evidence?.sources || []) {
      if (s.excerpt) quotes.push({ name: s.name || sourceName(s.url), url: s.url, excerpt: s.excerpt, checkedAt: s.checked_at?.slice(0, 10) || null, official: s.authority === 'official' });
    }
  }
  // One quote per page; keep the dated copy when both exist. MIT's own
  // wording is already in the register entry.
  return quotes.filter((q, i) => !q.url.includes('scioperi.mit.gov.it') && quotes.findIndex(o => o.url === q.url) === i)
    .map(q => ({ ...q, checkedAt: q.checkedAt ?? quotes.find(o => o.url === q.url && o.checkedAt)?.checkedAt ?? null }))
    .sort((a, b) => Number(b.official) - Number(a.official));
}

// A day with no clock hours says why, from the MIT wording of its live events.
function pendingNoteFor(day: Aggregated) {
  if (day.timing_evidence?.windows?.length) return null;
  if (day.strike_events?.some(e => e.timing_evidence?.fields?.lifecycle?.value.action === 'CHANGED')) {
    return { zh: '原安排已变更，可能撤销、暂停或延期，请核对官方公告', en: 'The original plan changed. Check for withdrawal, suspension or a new date.' };
  }
  const modes = (day.strike_events || []).filter(e => e.status !== 'CANCELLED').map(e => e.official_record?.mode || '');
  const reason = pendingTimingReason(modes, day.category);
  return reason ? { zh: reason.zh, en: reason.en } : null;
}

export default async function LabRoute({ tag }: { tag: string }) {
  const city = resolveCity(tag) || CITIES[0];
  const today = romeToday();
  const from = addDaysIso(today, -7);
  await connection();
  const sync = await readSyncState().catch(() => null);
  if (!sync?.serveable) return <DataUnavailable lastSync={sync?.lastSuccessfulSync} />;
  const raw = await readCityStrikes(city.tag, from, sync).catch(() => null);
  if (!raw) return <DataUnavailable lastSync={sync.lastSuccessfulSync} />;
  const scoped = filterStrikesForRegion(raw, city.tag);
  const nationalKeys = new Set((scoped as { region?: string; source_key?: string }[]).filter(r => r.region === 'NATIONAL').map(r => r.source_key));
  const days = aggregateStrikes(scoped, city.tag) as unknown as Aggregated[];

  const cards: ModeCard[] = days.map(day => {
    const events = day.strike_events || [];
    const scope = day.category === 'AIRPORT' || day.category === 'TRAIN' ? scopeOf(day as Parameters<typeof scopeOf>[0]) : null;
    const scopeLabel = !scope ? '' : day.category === 'TRAIN' ? railTitle(scope) : scope !== 'UNKNOWN' ? scopeTitle(scope) : '';
    const scopeEn = !scope ? '' : day.category === 'TRAIN' ? railTitle(scope, 'en') : scope !== 'UNKNOWN' ? scopeTitle(scope, 'en') : '';
    const geography = [...new Set(events.map(e => geographyContext(e.timing_evidence?.fields)).filter(Boolean))]
      .map(zh => ({ zh, en: geographyContext(events.find(e => geographyContext(e.timing_evidence?.fields) === zh)?.timing_evidence?.fields, 'en') }));
    return {
      id: day.id,
      date: day.date,
      scope: scopeLabel,
      scopeEn,
      scopeType: scope || '',
      indirect: day.category === 'TRAIN' && !!scope && indirectRail(scope),
      lineScope: day.lineScopeEvidence?.kind || day.lineScope || 'UNKNOWN',
      lineLabels: lineScopeLabels(day.lineScopeEvidence),
      impacts: (day.lineImpacts || []).map(li => li.impact).filter(i => i?.presentation?.zh)
        .map(i => ({
          zh: i!.presentation!.zh, en: i!.presentation!.en, lines: !!i!.presentation!.showLineSection,
          // lines the notice names itself, and lines an operator-wide notice may touch
          named: i!.declaredScope?.value?.kind === 'SPECIFIC_LINES' || (i!.declaredScope?.value?.affectedLineNames?.length ?? 0) > 0 ? i!.declaredScope?.value?.affectedLineNames ?? [] : [],
          routes: (i!.lineMembership?.value?.routes || []).map(r => r.id).filter(Boolean) as string[],
        }))
        .filter((x, k, all) => all.findIndex(o => o.zh === x.zh) === k),
      geography,
      category: day.category,
      status: day.status,
      lifecycle: day.timing_evidence?.fields?.lifecycle?.value,
      provider: providerZh(day.provider || ''),
      providerEn: day.provider ? (providerEnRule(day.provider) ?? translateProvider(day.provider, 'en')).replace(/^\w/, ch => ch.toUpperCase()) : '',
      national: events.some(e => nationalKeys.has(e.source_key)),
      windows: day.timing_evidence?.windows || [],
      // Guarantees with their real source and symbolic edges (service start/end).
      guarantees: cardGuaranteeWindows(day),
      scheduledEnd: (() => { const e = scheduledEndpoint(day.serviceSchedule, day.date, day.category, 'end'); return e ? { label: e.label, labelEn: scheduleClockLabel(e.clock, 'en'), source: e.source } : null; })(),
      guaranteeSource: day.guaranteeSource || 'UNKNOWN',
      guaranteeKind: day.timing_evidence?.fields?.guaranteeType || (day.category === 'AIRPORT' ? 'PROTECTED_FLIGHTS' : 'GUARANTEED_SERVICE'),
      displayTime: day.display_time || '',
      lines: day.affected_lines || [],
      unknownTiming: Boolean(day.has_unknown_timing),
      pendingNote: pendingNoteFor(day),
      confidence: day.timing_evidence?.confidence || 'official',
      sources: unique(events.flatMap(toSources)),
      events: events.map(e => ({ provider: providerZh(e.provider || ''), status: e.status || '', display: e.windows.length ? windowsDisplay(e.windows) : '', sources: unique(toSources(e)) })),
      records: recordsFor(events.filter(e => e.status !== 'CANCELLED')),
      quotes: quotesFor(events.filter(e => e.status !== 'CANCELLED')),
    };
  });

  // Italian originals the reader may not read: MIT wording and official notices.
  const translations = await translateAll(cards.flatMap(c => [
    c.provider, c.scope,
    ...c.records.flatMap(r => [r.workforce, r.mode, r.area]),
    ...c.quotes.filter(q => q.official).map(q => q.excerpt),
  ]));

  // One query for every city's headline, like Apple Weather's city list.
  const { data: upcoming, error: cityError } = await serverDatabase({fresh:true}).from('strikes')
    .select('id,date,category,provider,region,status,display_time,duration_hours,strike_windows,guarantee_windows,affected_lines,data_source,source_url,source_key,timing_evidence')
    .gte('date', today).neq('status', 'STALE').order('date').limit(5000);
  const cityStatus: Record<string, { today: Mode[]; next: string | null; nextModes: Mode[] }> = {};
  for (const c of CITIES) {
    const rows = (filterStrikesForRegion(upcoming || [], c.tag) as { date: string; category: Mode; status: string }[]).filter(r => r.status !== 'CANCELLED');
    const next = rows.find(r => r.date > today)?.date ?? null;
    cityStatus[c.tag] = {
      today: [...new Set(rows.filter(r => r.date === today).map(r => r.category))],
      next,
      nextModes: [...new Set(rows.filter(r => r.date === next).map(r => r.category))],
    };
  }

  // Healthy, or showing the last good snapshot after a failed run (LabApp says so).
  const latest = await readSyncState().catch(() => null);
  if (cityError || !latest || latest.lastSuccessfulSync !== sync.lastSuccessfulSync) return <DataUnavailable lastSync={latest?.lastSuccessfulSync} />;
  const lastDate = cards.reduce((last, c) => (c.date > last ? c.date : last), addDaysIso(today, 14));

  return (
    <>
    {/* The bare address opens your city: read before anything paints. A
        link to a day (?date=…) or a choice of Milan in the city list keeps
        Milan. Key shared with LabApp (CITY_KEY). */}
    {city.tag === 'MILANO' && <script dangerouslySetInnerHTML={{ __html: "try{var c=localStorage.getItem('italy_strike_city');if(c&&c!=='/'&&c.charAt(0)==='/'&&location.pathname==='/'&&!location.search)location.replace(c)}catch(e){}" }} />}
    <LabApp
      city={{ tag: city.tag, zh: city.zh, en: city.en, path: cityPath(city.tag) }}
      cities={CITIES.map(c => ({ tag: c.tag, zh: c.zh, en: c.en, path: cityPath(c.tag) }))}
      cards={cards}
      today={today}
      from={from}
      to={lastDate}
      initialDate={today}
      lastSync={sync.lastSuccessfulSync ?? null}
      syncHealthy={sync.healthy}
      initialMinutes={romeMinutesNow()}
      cityStatus={cityStatus}
      translations={translations}
    />
    </>
  );
}
