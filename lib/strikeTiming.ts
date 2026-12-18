export type TimeWindow = { start: string; end: string };
export type TimingCategory = 'TRAIN' | 'SUBWAY' | 'BUS' | 'AIRPORT';

// Sector labels are boundaries. A general 24-hour announcement must not
// override its railway exception, or leak railway times into bus/air records.
export function timingSections(text: string) {
  // MIT may put the service date *before* each sector. Only read it at a
  // clause boundary: an earlier sector's "ALLE 20.00 DEL 2/2" owns its date.
  const labels = /(?:(?:^|[;\n–—-])\s*(\d{1,2}\/\d{1,2}(?:\/\d{4})?)\s+)?((?:SETTORE\s+)?(?:APPALTI\s+FERROVIARI|TRASPORTO\s+MERCI\s+SU\s+ROTAIA|TRASPORTO\s+PUBBLICO\s+LOCALE|FERROVIARIO|TPL|AUTOFERROTRANVIARIO|MARITTIMO|AUTOSTRADE|AEREO))\b\s*:?/gi;
  const matches = [...text.matchAll(labels)];
  const sections = matches.map((match, index) => ({
    label: match[2].toUpperCase(),
    prefix: match[1],
    body: text.slice(match.index! + match[0].length, matches[index + 1]?.index ?? text.length),
  }));
  // Co-headed sectors share a date and interval, e.g. "2/2 TPL E MARITTIMO".
  // A colon/independent contractor clause is not such a heading.
  const shared = sections.map((section, i) => !matches[i][0].trim().endsWith(':') && /^\s*(?:,|\/|e|ed)\s*$/i.test(section.body));
  for (let i = 1; i < sections.length; i++) {
    if (shared[i-1]) sections[i].prefix ??= sections[i-1].prefix;
  }
  for (let i = sections.length-2; i >= 0; i--) {
    if (shared[i]) sections[i].body = sections[i+1].body;
  }
  return sections;
}

function categorySections(text: string, category?: TimingCategory) {
  const sections = category ? timingSections(text) : [];
  if (!sections.length) return [{ body: text, prefix: undefined }];
  return sections.filter(({label})=>{
    if(category==='TRAIN') return /FERROVIARIO/.test(label) && !/APPALTI|MERCI/.test(label);
    if(category==='AIRPORT') return /AEREO/.test(label);
    return /TPL|PUBBLICO|AUTOFERRO/.test(label);
  });
}

export function scopeTiming(text: string, category?: TimingCategory) {
  return categorySections(text, category).map(s => s.body).join(' / ');
}

// Why a declared strike has no clock hours, read from MIT's own wording for
// this mode, so a card says what is missing instead of a bare "pending".
export type PendingReason = { kind: 'WHOLE_SHIFT' | 'LOCAL' | 'NOT_FILED' | 'DURATION'; zh: string; en: string };
export function pendingTimingReason(texts: string[], category: TimingCategory): PendingReason | null {
  if (texts.length > 1) {
    const reasons = texts.map(text => pendingTimingReason([text], category));
    return reasons.every(reason => reason?.zh === reasons[0]?.zh) ? reasons[0] : null;
  }
  const own = texts.map(t => scopeTiming(t || '', category)).join(' / ').toUpperCase();

  if (/MODALIT[AÀ]'?\s+NON\s+COMUNICAT/.test(own)) return { kind: 'NOT_FILED', zh: '交通部公告尚未列出这一交通类别的具体安排', en: 'The ministry notice gives no arrangements for this transport sector' };
  // A sector list can end in one shared "...: varie modalità" for all of them.
  const shared = texts.some(text => text.split(';').some(clause =>
    /(?:^|[,/\s])(?:TPL|TRASPORTO PUBBLICO LOCALE)\s*,[^:;]*:\s*VARIE\s+MODALIT/i.test(clause)
  )) && (category === 'BUS' || category === 'SUBWAY');
  if (/MODALIT[AÀ]'?\s+TERRITORIALI|VARIE\s+MODALIT/.test(own) || shared) return { kind: 'LOCAL', zh: '公告只说明各地分别安排，具体时段以当地运营方通知为准', en: 'Arrangements vary locally. Check the operator’s notice for exact hours.' };
  if (/INTERA\s+(?:PRESTAZIONE|GIORNATA)|INTERO\s+TURNO/.test(own)) return {
    kind: 'WHOLE_SHIFT',
    zh: '公告写明覆盖整个工作班次，未列具体起止时间',
    en: 'The notice covers the whole work shift and gives no clock times.',
  };
  const duration = own.trim().match(/^(\d{1,2})\s*ORE[.\s]*$/);
  if (duration) return { kind: 'DURATION', zh: `公告写明持续 ${duration[1]} 小时，未列起止时间`, en: `The notice gives a duration of ${duration[1]} hours without start or end times.` };
  return null;
}

function minutes(time: string) {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

export function timingFromWindows(windows: TimeWindow[], fallback = '时段待公布') {
  if (!windows.length) return { windows, hours: fallback, display: '具体时段待公布', dateSpecific: false };
  const sorted = [...windows].sort((a, b) => a.start.localeCompare(b.start));
  const merged: TimeWindow[] = [];
  for (const window of sorted) {
    const previous = merged.at(-1);
    if (previous && minutes(window.start) <= minutes(previous.end) && minutes(window.end) >= minutes(window.start)) {
      if (minutes(window.end) > minutes(previous.end)) previous.end = window.end;
    } else merged.push({ ...window });
  }
  const total = merged.reduce((sum, window) => {
    const start = minutes(window.start), end = minutes(window.end);
    return sum + (end > start ? end - start : 1440 + end - start);
  }, 0) / 60;
  const fullDay = merged.length === 1 && merged[0].start === '00:00' && merged[0].end === '24:00';
  return {
    windows: merged,
    hours: `${Number.isInteger(total) ? total : total.toFixed(1)}小时`,
    display: fullDay ? '全天 24小时' : merged.map(window => `${window.start} - ${window.end}`).join(', '),
    dateSpecific: false,
  };
}

function normalizeTimingText(text: string) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[，,](?=\d{2}\b)/g, ':').replace(/[–—]/g, '-').replace(/\b(\d{1,2}[.:]\d{2})\s*\/\s*(\d{1,2}[.:]\d{2})\b/g,'$1 - $2').toUpperCase().replace(/\b(?:FINO|SINO)\s+(?=ALLE?\s)/g, '');
}

function sectorDate(prefix: string, anchor: string) {
  const [day, month, year] = prefix.split('/').map(Number);
  const [anchorYear, anchorMonth] = anchor.split('-').map(Number);
  // A December/January notice is parsed once to discover dates and again
  // for each service date. Both passes must resolve to the same calendar days.
  const rollover = anchorMonth === 12 && month === 1 ? 1 : anchorMonth === 1 && month === 12 ? -1 : 0;
  const date = new Date(Date.UTC(year ?? anchorYear + rollover, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null;
}

export function parseStrikeTiming(text: string, category?: TimingCategory, dateIso?: string) {
  const sections = categorySections(normalizeTimingText(text), category);
  if (!dateIso || !sections.some(section => section.prefix)) {
    return parseClockClauses(sections.map(s => s.body).join(' / '), dateIso);
  }
  const dates = new Set<string>();
  const active = [];
  for (const section of sections) {
    // An explicit interval in the body can cross midnight, even when its
    // heading only names the first day. Do not lose the following day.
    const timing = parseClockClauses(section.body, dateIso);
    const prefix = section.prefix ? sectorDate(section.prefix, dateIso) : null;
    const serviceDays: string[] = timing.dateSpecific ? timing.explicitDates : prefix ? [prefix] : [];
    for (const day of serviceDays) dates.add(day);
    if (serviceDays.includes(dateIso)) active.push(timing);
  }
  const timing = timingFromWindows(active.flatMap(t => t.windows), active[0]?.hours);
  return { ...timing, dateSpecific: true, explicitDates: [...dates].sort() };
}

export function parseGuaranteeTiming(text: string) {
  return parseClockClauses(normalizeTimingText(text), undefined, true);
}

function parseClockClauses(scoped: string, dateIso?: string, guarantee = false) {
  // A protected service clause describes running services. Discard its ranges
  // before looking for interruption hours in the same declaration.
  const interruption = guarantee ? scoped : scoped.split(';').filter(clause => !/GARAN(?:T|Z)/.test(clause)).join(';');
  const fallbackHours = interruption.match(/\b(\d+)\s*ORE\b/)?.[1];
  const windows: TimeWindow[] = [];
  const explicitDates = new Set<string>();
  const year = Number(dateIso?.slice(0, 4)) || new Date().getFullYear();
  const iso = (day: string, month: string, givenYear?: string) => {
    const value = `${givenYear || year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const parsed = new Date(`${value}T12:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
  };
  const range = /(?:DALLE?\s+(?:ORE\s+)?)?\b(\d{1,2})(?:[.:](\d{2}))?(?:\s+DEL\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?)?\s*(?:ALLE?\s+(?:ORE\s+)?|-)\s*(\d{1,2})(?:[.:](\d{2}))?(?:\s+DEL\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?)?(?![\d:]|\.\d)/g;
  let dateSpecific = false;
  let attemptedRange = false;
  // A whole work shift identifies a day, not numeric operating hours.
  for (const match of interruption.matchAll(/\b(?:INTERA\s+(?:PRESTAZIONE|GIORNATA(?:\s+DI\s+LAVORO)?)|INTERO\s+TURNO)\s+(?:DEL|IL)\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?/g)) {
    const day=iso(match[1],match[2],match[3]);if(day){explicitDates.add(day);dateSpecific=true;}
  }
  for (const match of interruption.matchAll(range)) {
    attemptedRange = true;
    // Bare numbers in dates, route identifiers or a day range are not clocks.
    if (!match[2] && !match[7] && !/^DALLE?\s/.test(match[0]) && !/\sALLE?\s/.test(match[0])) continue;
    let start = `${match[1].padStart(2, '0')}:${match[2] || '00'}`;
    let end = `${match[6].padStart(2, '0')}:${match[7] || '00'}`;
    if (minutes(start) >= 1440 || minutes(end) > 1440 || Number(match[2] || 0) > 59 || Number(match[7] || 0) > 59) continue;
    // Retain the published minute, rather than stretching 23:59 to midnight.
    if (Boolean(match[3]) !== Boolean(match[8])) continue;
    if (start === end && !match[3]) continue;
    if (match[3] && match[4] && match[8] && match[9]) {
      const crossesYear = Number(match[4]) === 12 && Number(match[9]) === 1;
      const viewingJanuary = dateIso?.slice(5, 7) === '01';
      const firstYear = match[5] ? Number(match[5]) : match[10] ? Number(match[10]) - Number(crossesYear) : year - Number(crossesYear && viewingJanuary);
      const from = iso(match[3], match[4], String(firstYear));
      const to = iso(match[8], match[9], match[10] || String(firstYear + Number(crossesYear)));
      if (!from || !to || to < from || (from === to && start >= end) || (Date.parse(to) - Date.parse(from)) / 86400000 > 31) continue;
      const cursor = new Date(`${from}T12:00:00Z`);
      while (cursor.toISOString().slice(0, 10) <= to) {
        const day = cursor.toISOString().slice(0, 10);
        if (day < to || end !== '00:00') explicitDates.add(day);
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
      dateSpecific = true;
      if (dateIso && (dateIso < from || dateIso > to || (dateIso === to && end === '00:00'))) continue;
      if (dateIso && from !== to) {
        if (dateIso !== from) start = '00:00';
        if (dateIso !== to) end = '24:00';
      }
    }
    windows.push({ start, end });
  }
  // End of service is operator/line-specific and can be after midnight. It is
  // not an exact 24:00 endpoint. Likewise a work shift is not a clock interval.
  const unresolved = /FINE\s+(?:SERVIZIO|TURNO)|INIZIO\s+(?:SERVIZIO|TURNO)|DA\s+DEFINIRE|NON\s+SPECIFICAT/.test(scoped);
  // Only an unqualified full day is a midnight-to-midnight window.
  if (!windows.length && !dateSpecific && !attemptedRange && !unresolved && /^\s*24\s*ORE[.\s]*$/.test(interruption) && interruption === scoped) windows.push({ start: '00:00', end: '24:00' });
  return {
    ...timingFromWindows(unresolved ? [] : windows, fallbackHours ? `${fallbackHours}小时（时段待公布）` : '时段待公布'),
    dateSpecific,
    explicitDates: [...explicitDates].sort(),
  };
}
