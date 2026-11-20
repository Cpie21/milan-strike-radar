export type TimeWindow = { start: string; end: string };
export type TimingCategory = 'TRAIN' | 'SUBWAY' | 'BUS' | 'AIRPORT';

// Sector labels are boundaries. A general 24-hour announcement must not
// override its railway exception, or leak railway times into bus/air records.
export function timingSections(text: string) {
  const labels = /(?:SETTORE\s+)?(?:APPALTI\s+FERROVIARI|TRASPORTO\s+MERCI\s+SU\s+ROTAIA|TRASPORTO\s+PUBBLICO\s+LOCALE|FERROVIARIO|TPL|AUTOFERROTRANVIARIO|MARITTIMO|AUTOSTRADE|AEREO)\b\s*:?/gi;
  const matches=[...text.matchAll(labels)];
  const sections = matches.map((match,index)=>({label:match[0].trim().replace(/:$/,'').trim().toUpperCase(),body:text.slice(match.index!+match[0].length,matches[index+1]?.index ?? text.length)}));
  // "FERROVIARIO, TRASPORTO MERCI ... 21–20" has co-headed sectors sharing
  // one interval. A colon/independent contractor clause is not such a heading.
  for (let i=sections.length-2;i>=0;i--) if (!matches[i][0].trim().endsWith(':') && /^\s*(?:,|\/|e|ed)\s*$/i.test(sections[i].body)) sections[i].body=sections[i+1].body;
  return sections;
}
export function scopeTiming(text: string, category?: TimingCategory) {
  if (!category) return text;
  const sections=timingSections(text);
  if (!sections.length) return text;
  return sections.filter(({label})=>{
    if(category==='TRAIN') return /FERROVIARIO/.test(label) && !/APPALTI|MERCI/.test(label);
    if(category==='AIRPORT') return /AEREO/.test(label);
    return /TPL|PUBBLICO|AUTOFERRO/.test(label);
  }).map(s=>s.body).join(' / ');
}

// Why a declared strike has no clock hours, read from MIT's own wording for
// this mode, so a card says what is missing instead of a bare "pending".
// Never invents hours. Operators must announce service levels to the public
// at least five days ahead (Law 146/1990, art. 2(6)).
export type PendingReason = { kind: 'WHOLE_SHIFT' | 'LOCAL' | 'NOT_FILED'; zh: string; en: string };
export function pendingTimingReason(texts: string[], category: TimingCategory): PendingReason | null {
  const own = texts.map(t => scopeTiming(t || '', category)).join(' / ').toUpperCase();
  const local = category === 'BUS' || category === 'SUBWAY';
  if (/MODALIT[AÀ]'?\s+NON\s+COMUNICAT/.test(own)) return { kind: 'NOT_FILED', zh: '工会尚未向交通部登记这一领域的具体罢工方式', en: 'The unions have not yet filed how this sector will strike' };
  // A sector list can end in one shared "...: varie modalità" for all of them.
  const shared = !/\d/.test(own) && /MODALIT[AÀ]'?\s+TERRITORIALI|VARIE\s+MODALIT/.test(texts.join(' / ').toUpperCase());
  if (/MODALIT[AÀ]'?\s+TERRITORIALI|VARIE\s+MODALIT/.test(own) || shared) return { kind: 'LOCAL', zh: '各地时段不同，由当地运营方公布，按规定至少提前 5 天', en: 'Hours differ by city and come from the local operator, at least 5 days ahead by law' };
  if (/INTERA\s+(?:PRESTAZIONE|GIORNATA)|INTERO\s+TURNO/.test(own)) return {
    kind: 'WHOLE_SHIFT',
    zh: local ? '罢工持续整个班次，具体停运时段以运营方公告为准，按规定至少提前 5 天公布' : '罢工持续整个班次，具体停运时段以运营方公告为准',
    en: local ? 'The strike covers the whole shift; exact hours come from the operator, at least 5 days ahead by law' : 'The strike covers the whole shift; exact hours come from the operator',
  };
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

export function parseStrikeTiming(text: string, category?: TimingCategory, dateIso?: string) {
  const scoped = scopeTiming(text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[，,](?=\d{2}\b)/g, ':').replace(/[–—]/g, '-').replace(/\b(\d{1,2}[.:]\d{2})\s*\/\s*(\d{1,2}[.:]\d{2})\b/g,'$1 - $2'), category).toUpperCase();
  const fallbackHours = scoped.match(/\b(\d+)\s*ORE\b/)?.[1];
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
  for (const match of scoped.matchAll(/\b(?:INTERA\s+(?:PRESTAZIONE|GIORNATA(?:\s+DI\s+LAVORO)?)|INTERO\s+TURNO)\s+(?:DEL|IL)\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?/g)) {
    const day=iso(match[1],match[2],match[3]);if(day){explicitDates.add(day);dateSpecific=true;}
  }
  for (const match of scoped.matchAll(range)) {
    attemptedRange = true;
    let start = `${match[1].padStart(2, '0')}:${match[2] || '00'}`;
    let end = `${match[6].padStart(2, '0')}:${match[7] || '00'}`;
    if (minutes(start) >= 1440 || minutes(end) > 1440 || Number(match[2] || 0) > 59 || Number(match[7] || 0) > 59) continue;
    // Retain the published minute, rather than stretching 23:59 to midnight.
    if (Boolean(match[3]) !== Boolean(match[8])) continue;
    if (start === end && !match[3]) continue;
    if (match[3] && match[4] && match[8] && match[9]) {
      const from = iso(match[3], match[4], match[5]);
      let to = iso(match[8], match[9], match[10]);
      if (!from || !to || (from === to && start === end)) continue;
      if (to < from && !match[10]) to = `${year + 1}${to.slice(4)}`;
      if (to < from || (Date.parse(to) - Date.parse(from)) / 86400000 > 31) continue;
      const cursor = new Date(`${from}T12:00:00Z`);
      for (let i = 0; i < 32 && cursor.toISOString().slice(0, 10) <= to; i++, cursor.setUTCDate(cursor.getUTCDate() + 1)) explicitDates.add(cursor.toISOString().slice(0, 10));
      dateSpecific = true;
      if (dateIso && (dateIso < from || dateIso > to)) continue;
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
  if (!windows.length && !dateSpecific && !attemptedRange && !unresolved && /\b24\s*ORE\b/.test(scoped) && !/FINO\s+A|VARIE|MODALIT|TURNO/.test(scoped)) windows.push({ start: '00:00', end: '24:00' });
  return {
    ...timingFromWindows(unresolved ? [] : windows, fallbackHours ? `${fallbackHours}小时（时段待公布）` : '时段待公布'),
    dateSpecific,
    explicitDates: [...explicitDates].sort(),
  };
}
