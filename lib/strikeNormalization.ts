import { CITIES, resolveCity } from './cities';
import { normalizeOfficialGeography } from './officialGeography';
const AFFECTED_LINE_BLACKLIST = [
  '语言环境',
  'ambiente linguistico',
  'linguistico',
  'handling',
  'nazionale',
  'regionale',
  'provinciale',
  'territoriale',
  'locale',
  'note',
];

export const REGION_LABELS: Record<string, string> = {
  ...Object.fromEntries(CITIES.map(city => [city.tag, city.zh])),
  NATIONAL: '全国', OTHER: '其他地区',
};
const REGION_ALIASES: Record<string, string[]> = Object.fromEntries(CITIES.map(city => [city.tag,
  [city.tag, city.en, city.zh, ...city.aliases, ...city.airportAliases.filter(a => !['orio','bgy'].includes(a) || city.tag === 'BERGAMO'), ...city.airports.filter(a => a !== '贝加莫' || city.tag === 'BERGAMO')]
]));

const NON_TARGET_LOCATION_ALIASES = [
  'ABRUZZO',
  'ANCONA',
  'BARI',
  'BASILICATA',
  'BOLOGNA',
  'BRINDISI',
  'CAGLIARI',
  'CALABRIA',
  'CAMPANIA',
  'CATANIA',
  'EAV',
  'FIRENZE',
  'FLORENCE',
  'FOGGIA',
  'GENOVA',
  'LIGURIA',
  'NAPLES',
  'NAPOLI',
  'NOVARA', 'MONZA', 'VARESE', 'COMO',
  'PADOVA',
  'PALERMO',
  'PISA',
  'POTENZA',
  'PUGLIA',
  'SARDEGNA',
  'SICILIA',
  'SOGAER',
  'TOSCANA',
  'TRENTO',
  'TRENTINO',
  'UMBRIA',
  'VENETO',
  'VERONA',
];

type AirportDef = {
  tag: string;
  name: string;
  aliases: string[];
};

const AIRPORTS: AirportDef[] = [
  { tag: 'MILANO', name: '马尔彭萨', aliases: ['MALPENSA', 'MXP', '马尔彭萨'] },
  { tag: 'MILANO', name: '利纳特', aliases: ['LINATE', 'LIN', '利纳特'] },
  { tag: 'BERGAMO', name: '贝加莫', aliases: ['BERGAMO', 'ORIO', 'BGY', '贝加莫'] },
  { tag: 'ROMA', name: '菲乌米奇诺', aliases: ['FIUMICINO', 'FCO', '菲乌米奇诺'] },
  { tag: 'ROMA', name: '钱皮诺', aliases: ['CIAMPINO', 'CIA', '钱皮诺'] },
  { tag: 'TORINO', name: '卡塞莱', aliases: ['CASELLE', 'TRN', '卡塞莱'] },
  ...CITIES.filter(city => !['MILANO', 'ROMA', 'TORINO', 'BERGAMO'].includes(city.tag)).flatMap(city =>
    city.airports.map(name => ({ tag: city.tag, name, aliases: [city.tag, city.en, city.zh, ...city.airportAliases] }))
  ),
];

const PROVIDER_SYNONYMS: Array<{ match: RegExp; label: string }> = [
  { match: /SCIOPERO\s+GENERALE\s+CATEGORIE\s+PUBBLICHE\s+E\s+PRIVATE/i, label: '全国公共和私营部门人员' },
  { match: /PERSONALE\s+DI\s+MACCHINA\s+E\s+DI\s+BORDO|GRUPPO\s+FERROVIE\s+DELLO\s+STATO|FERROVIE\s+DELLO\s+STATO/i, label: '意大利国家铁路司乘人员' },
  { match: /TECHNO\s*SKY|科技天空/i, label: '科技天空技术人员' },
  { match: /SKY\s+SERVICE/i, label: 'Sky Service机场人员' },
  { match: /EASYJET|易捷/i, label: '易捷航空人员' },
  { match: /TEP(?:\s+DI)?\s+PARMA/i, label: 'TEP Parma 人员' },
  { match: /CIALONE(?:\s+TOUR)?/i, label: 'CIALONE 人员' },
  { match: /ARRIVA\s+ITALIA\s+DI\s+TORINO|ARRIVA\s+TORINO/i, label: 'Arriva Torino 人员' },
  { match: /SUN\s+DI\s+NOVARA|SUN\s+NOVARA/i, label: 'SUN Novara 人员' },
  { match: /AIRPORT\s+HANDLING|机场地勤/i, label: '机场地勤人员' },
  { match: /ADR\s+SECURITY/i, label: '罗马机场安检人员' },
  { match: /\bITA(?:\s+AIRWAYS)?\b|ALITALIA|意大利航空/i, label: '意大利航空人员' },
  { match: /\bATAC\b/i, label: 'ATAC人员' },
  { match: /\bGTT\b/i, label: 'GTT人员' },
  { match: /ENAV\s+ACC\s+ROMA|罗马空管中心/i, label: '罗马空管中心人员' },
  { match: /ENAV\s+ACC(?:\s+DI)?\s+MILANO|米兰空管中心/i, label: '米兰空管中心人员' },
  { match: /ENAV\s+ACC(?:\s+DI)?\s+TORINO|都灵空管中心/i, label: '都灵空管中心人员' },
  { match: /ENAV|意大利空管局|空管局空管|空中交通管制/i, label: '意大利空管人员' },
  { match: /\bSEA\b|米兰机场运营/i, label: '米兰机场运营人员' },
  { match: /\bALHA\b|阿尔哈/i, label: '阿尔哈地服人员' },
  { match: /MLE-?BCUBE|BCUBE/i, label: 'BCUBE地服人员' },
  { match: /\bDNATA\b|德纳达/i, label: '德纳达地服人员' },
  { match: /\bGDA\b/i, label: 'GDA地服人员' },
  { match: /\bMH24\b/i, label: 'MH24机场人员' },
  { match: /\bATM\s+(?:DI\s+)?MESSINA\b/i, label: 'ATM Messina人员' },
  { match: /\bATM\b|米兰交通局/i, label: '米兰交通局人员' },
  { match: /\bMERCITALIA\b/i, label: 'Mercitalia铁路货运人员' },
  { match: /\bBUSITALIA\b/i, label: 'Busitalia人员' },
  { match: /\bRFI\b|RETE\s+FERROVIARIA\s+ITALIANA/i, label: 'RFI基础设施维护人员' },
  { match: /\bTRENORD\b|伦巴第大区铁路/i, label: '伦巴第大区铁路人员' },
  { match: /\bTRENITALIA\b|意大利国家铁路/i, label: '意大利国家铁路人员' },
  { match: /\bITALO\b|伊塔洛高铁/i, label: '伊塔洛高铁人员' },
];

const COMPANY_SUFFIX_RE = /\b(SOC\.?|SOCIETA'?|SPA|S\.P\.A\.|SRL|S\.R\.L\.|SCARL|S\.C\.A\.R\.L\.|LIMITED|LTD|AIRLINES|TOUR|HANDLING|AEROPORTO|AIRPORT)\b/gi;
const EXTRA_SPACES_RE = /\s+/g;
const ROLE_SUFFIX_RE = /(人员|机组与飞行员|地勤人员|空管人员|技术人员|地服人员|运营人员)$/;
const MEANINGLESS_PROVIDER_RE = /^[\s()[\]{}（）【】"'.,;:，。；：\-–—_/\\|]+$/;

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsAlias(text: string, alias: string) {
  const upper = text.toUpperCase();
  const aliasUpper = alias.toUpperCase();

  if (/^[A-Z0-9 ]+$/.test(aliasUpper)) {
    const re = new RegExp(`(?:^|[^A-Z0-9])${escapeRegExp(aliasUpper)}(?:$|[^A-Z0-9])`);
    return re.test(upper);
  }

  return upper.includes(aliasUpper);
}

function includesAny(text: string, items: string[]): boolean {
  return items.some((item) => containsAlias(text, item));
}

function unique<T>(arr: T[]): T[] {
  return Array.from(new Set(arr));
}

function detectTerminals(text: string): string[] {
  const matches = [...text.toUpperCase().matchAll(/(?:^|\s)(?:T|TERMINAL)\s*([12])(?:\s|$)/g)];
  return unique(matches.map((m) => `T${m[1]}`));
}

function detectAirports(text: string): AirportDef[] {
  // Match official compound names even when the adjoining city is misspelled.
  const names = text.replace(/[-–—]+/g, ' ').replace(/\s+/g, ' ');
  return AIRPORTS.filter((airport) => includesAny(names, airport.aliases));
}

export function sanitizeAffectedLines(lines: string[]) {
  if (!Array.isArray(lines)) return [];
  return lines
    .map((line) => (line || '').trim())
    .filter(Boolean)
    .filter((line) => !AFFECTED_LINE_BLACKLIST.some((blocked) => line.toLowerCase().includes(blocked)));
}

export function inferRegionTagFromText(text: string) {
  const upper = (text || '').toUpperCase();
  if (!upper) return '';
  for (const city of CITIES) {
    if ([city.tag, city.en, city.zh].some(alias => containsAlias(upper, alias))) return city.tag;
  }
  for (const [tag, aliases] of Object.entries(REGION_ALIASES)) {
    if (aliases.some((alias) => containsAlias(upper, alias))) return tag;
  }
  if (includesAny(upper, NON_TARGET_LOCATION_ALIASES)) {
    return 'OTHER';
  }
  if (
    upper.includes('NAZIONALE') ||
    upper.includes('TUTTA ITALIA') ||
    /SCIOPERO (?:GENERALE|NAZIONALE)/.test(upper)
  ) {
    return 'NATIONAL';
  }
  if (upper.includes('AEROPORTO DI ') || upper.includes('AIRPORT')) {
    return 'OTHER';
  }
  return '';
}

export type RegionInput = { regionText?: string; provinceText?: string; sectorText?: string; providerText?: string; noteText?: string; relevanceText?: string };

// Read the affected entity first. Protected destinations and exclusions never
// expand geography; 'Italia' in an operator name is not a scope declaration.
export function affectedScopeText(text: string) {
  return (text || '').split(/(?:\bESCLUS[OAIE]\b|\bGARANTIT[IOEA]\b|\bNON\s+(?:INTERESS|COINVOLT)|\bECCETTO\b)/i)[0];
}
function projectSupportedRegionTags(input: RegionInput): string[] {
  const region=(input.regionText || '').trim().toLowerCase();
  const province=(input.provinceText || '').trim().toLowerCase();
  const provider=affectedScopeText(input.providerText || '');
  // A company/locality list explicitly limited to TPL does not narrow the
  // separate nationwide rail workforce. TPL is projected per clause later.
  const geographyNote=(input.noteText || '').replace(/\*?\bper\s+(?:il\s+)?tpl\s+(?:socc?\.?|aziende)\s*:?\s*[^;\n]+/gi,'');
  const text=provider+' '+affectedScopeText(geographyNote);
  const named=CITIES.filter(city=>[city.tag,city.en,city.zh,...city.aliases].some(alias=>containsAlias(text,alias))).map(c=>c.tag);
  // Named airports override generic administrative national fields.
  const airports=(/aereo/i.test(input.sectorText || '') || /aeroport|airport|\bAPT\b|\bENAV\b/i.test(provider)) ? (/\b(?:DOIT|DTP|ACC)\b/i.test(provider) && !/aeroport|airport|\bAPT\b|malpensa|linate|marco polo|fiumicino/i.test(provider) ? [] : detectAirports(provider).map(a=>a.tag)) : [];
  const relevance=input.relevanceText || '';
  const institution=/\b(?:DOIT|DTP|ACC)\b|\b(?:sede|ufficio|direzione territoriale)\b/i.test(provider);
  if(!airports.length && institution && province==='tutte' && /regionale/i.test(relevance)) {
    const regional=CITIES.filter(c=>c.region===region).map(c=>c.tag);
    return regional.length ? regional : ['UNKNOWN'];
  }
  const concrete=unique(airports.length ? airports : institution ? CITIES.filter(c=>containsAlias(affectedScopeText(input.noteText || ''),c.slug)).map(c=>c.tag) : named);
  if (concrete.length) return concrete;
  // A named unsupported locality must not become an entire supported region.
  if (!institution && includesAny(text, NON_TARGET_LOCATION_ALIASES.filter(a => a.toLowerCase() !== region))) return ['UNKNOWN'];
  const provinces=CITIES.filter(c=>containsAlias(province,c.slug)).map(c=>c.tag);
  if(provinces.length) return provinces;
  if(province && !['tutte','italia','nazionale'].includes(province)) return ['UNKNOWN'];
  const broad=/sciopero (?:generale|plurisettoriale)|categorie pubbliche|settori pubblici|personale.*(?:settore|trasporto)\s+(?:aereo|ferroviario)|imprese che svolgono attivit[aà]'?\s+ferroviaria/i.test(provider);
  // A national multi-sector workforce can be declared by listing industries
  // rather than by naming a company. Keep the existing locality fences above.
  const nationalWorkforce = /^plurisettoriale$/i.test(input.sectorText || '') && province === 'tutte'
    && /\bpersonale\s+aziende\s+attivit[aà]['’]?\s+ferroviarie\b/i.test(provider)
    && /\btrasporto pubblico locale\b/i.test(provider);
  // Gruppo Ferrovie dello Stato (FS Italiane) is Trenitalia's parent group.
  const nationalEntity=/\b(?:ENAV|EASYJET|RYANAIR|WIZZ|ITA AIRWAYS|TRENITALIA|ITALO|RFI|POSTE AIR CARGO|TECHNO\s*SKY|FS\s+ITALIANE|(?:GRUPPO\s+)?FERROVIE\s+DELLO\s+STATO)\b/i.test(provider);
  if (['italia','nazionale'].includes(region) && (/^nazionale$/i.test(relevance) && (broad || nationalEntity || nationalWorkforce) || broad && !relevance)) return ['NATIONAL'];
  // 'Tutte' is only regional scope with an explicit regional relevance.
  if(province==='tutte' && /regionale/i.test(relevance)) {
    const cities=CITIES.filter(c=>c.region===region).map(c=>c.tag);
    if(cities.length) return cities;
  }
  return ['UNKNOWN'];
}
export function classifyRegionTags(input: RegionInput): string[] {
  const projected = projectSupportedRegionTags(input);
  const declared = normalizeOfficialGeography(input.regionText, input.provinceText);
  if (!projected.includes('UNKNOWN')) return projected;
  // Keep a concrete official province even when no corresponding city page
  // exists. Airports retain their existing explicit affected-airport fences.
  if (declared.province && !resolveCity(declared.province.tag)) {
    const provider = affectedScopeText(input.providerText || '');
    const explicitAirports = /aereo/i.test(input.sectorText || '') && detectAirports(provider).length;
    if (!explicitAirports) return [declared.province.tag];
  }
  if (declared.administrativeRegion && /^(?:regionale|interregionale)$/i.test(input.relevanceText || '') && /^tutte$/i.test((input.provinceText || '').trim())) return [declared.administrativeRegion.tag];
  return projected;
}
export function classifyRegionTag(input: RegionInput) {
  const tags=classifyRegionTags(input);
  return tags[0] === 'UNKNOWN' ? 'OTHER' : tags[0];
}

export function normalizeAirportAffectedLines(
  lines: string[],
  options?: { contextText?: string; regionTag?: string }
) {
  const cleanedLines = sanitizeAffectedLines(lines);
  const collectNormalized = (sources: string[]) => {
    const normalized: string[] = [];
    const terminalBases = new Set<string>();
    const wholeAirportBases = new Set<string>();

    sources.forEach((source) => {
      const airports = detectAirports(source);
      if (airports.length === 0) return;

      const terminals = detectTerminals(source);
      if (terminals.length > 0) {
        airports.forEach((airport) => {
          terminals.forEach((terminal) => {
            terminalBases.add(airport.name);
            normalized.push(`${airport.name} ${terminal}`);
          });
        });
        return;
      }

      airports.forEach((airport) => {
        wholeAirportBases.add(airport.name);
        normalized.push(`${airport.name}机场`);
      });
    });

    const dedup = new Map<string, string>();
    normalized.forEach((item) => {
      if (item.endsWith('机场')) {
        const base = item.replace('机场', '');
        if (wholeAirportBases.has(base)) {
          dedup.set(base.toLowerCase(), item);
          return;
        }
      } else {
        const base = item.replace(/\s+T[12]$/, '');
        if (wholeAirportBases.has(base)) return;
        if (terminalBases.has(base) && wholeAirportBases.has(base)) return;
      }
      const key = item.replace(EXTRA_SPACES_RE, '').toLowerCase();
      dedup.set(key, item);
    });

    const items = Array.from(dedup.values());
    AIRPORTS.forEach((airport) => {
      const hasT1 = items.includes(`${airport.name} T1`);
      const hasT2 = items.includes(`${airport.name} T2`);
      if (hasT1 && hasT2) {
        const collapsed = items.filter((item) => item !== `${airport.name} T1` && item !== `${airport.name} T2`);
        collapsed.push(`${airport.name}机场`);
        items.length = 0;
        items.push(...unique(collapsed));
      }
    });

    return items;
  };

  const contextText = options?.contextText || '';
  const contextNormalized = collectNormalized(contextText ? [contextText] : []);
  if (contextNormalized.length > 0) return contextNormalized;

  const lineNormalized = collectNormalized(cleanedLines);
  if (lineNormalized.length > 0) return lineNormalized;

  return []; // No concrete airport evidence: preserve unknown, never expand.
}

function localizeRoleLabel(label: string, rawUpper: string, rawText: string) {
  if (label === '易捷航空人员') {
    if (
      rawUpper.includes('NAVIGANTE') ||
      rawUpper.includes('PILOT') ||
      rawUpper.includes('CREW') ||
      rawText.includes('机组') ||
      rawText.includes('飞行员')
    ) return '易捷航空机组与飞行员';
    if (rawUpper.includes('TERRA') || rawUpper.includes('GROUND') || rawText.includes('地勤')) return '易捷航空地勤人员';
  }
  if (label === '意大利航空人员') {
    if (
      rawUpper.includes('NAVIGANTE') ||
      rawUpper.includes('PILOT') ||
      rawUpper.includes('CREW') ||
      rawText.includes('机组') ||
      rawText.includes('飞行员')
    ) return '意大利航空机组与飞行员';
    if (rawUpper.includes('TERRA') || rawUpper.includes('GROUND') || rawText.includes('地勤')) return '意大利航空地勤人员';
  }
  if (label === '意大利空管人员') {
    if (includesAny(rawUpper, ['MALPENSA', 'MXP', '马尔彭萨'])) return '马尔彭萨机场空管人员';
    if (includesAny(rawUpper, ['LINATE', 'LIN', '利纳特'])) return '利纳特机场空管人员';
    if (includesAny(rawUpper, ['BERGAMO', 'ORIO', 'BGY', '贝加莫'])) return '贝加莫机场空管人员';
    if (includesAny(rawUpper, ['FIUMICINO', 'FCO', '菲乌米奇诺'])) return '菲乌米奇诺机场空管人员';
    if (includesAny(rawUpper, ['CIAMPINO', 'CIA', '钱皮诺'])) return '钱皮诺机场空管人员';
  }
  return label;
}

export function normalizeProviderPart(part: string, translatedText?: string) {
  const raw = `${part || ''} ${translatedText || ''}`.trim();
  const rawUpper = raw.toUpperCase();
  if (!raw) return '';

  for (const synonym of PROVIDER_SYNONYMS) {
    if (synonym.match.test(raw)) {
      return localizeRoleLabel(synonym.label, rawUpper, raw);
    }
  }

  let cleaned = translatedText || part;
  cleaned = cleaned.replace(COMPANY_SUFFIX_RE, ' ');
  cleaned = cleaned.replace(/[A-Za-z]+(?:\s+[A-Za-z]+)*/g, ' ');
  cleaned = cleaned.replace(/[0-9]{2,}/g, ' ');
  cleaned = cleaned.replace(/[()[\]{}（）【】]/g, ' ');
  cleaned = cleaned.replace(EXTRA_SPACES_RE, ' ').trim();
  if (!cleaned || cleaned === '人员' || MEANINGLESS_PROVIDER_RE.test(cleaned.replace(/人员/g,''))) {
    // New operators must remain identifiable even before a Chinese synonym
    // is registered. Preserve their source name rather than dropping it.
    const sourceName=(part || '').replace(COMPANY_SUFFIX_RE,' ').replace(/\b(?:PERSONALE|GRUPPO|DI|DEL|DELLA|SOC)\b/gi,' ').replace(/[()[\]{}]/g,' ').replace(EXTRA_SPACES_RE,' ').trim();
    return /[A-Za-z]{2}/.test(sourceName) ? /人员$/.test(sourceName) ? sourceName : `${sourceName}人员` : '';
  }
  if (!ROLE_SUFFIX_RE.test(cleaned)) cleaned = `${cleaned}人员`;
  return cleaned;
}

export function normalizeProviderList(text: string, translatedText?: string) {
  const source = text || translatedText || '';
  const parts = source
    .split(/[\/、,;|]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const translatedParts = (translatedText || '')
    .split(/[\/、,;|]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    const fallback = normalizeProviderPart('', translatedText);
    return fallback ? [fallback] : [];
  }

  const normalized = parts
    .map((part, index) => normalizeProviderPart(part, translatedParts[index] || translatedText))
    .filter(Boolean);

  return unique(normalized);
}

export function canonicalizeRegionValue(region: string) {
  const value = (region || '').trim().toLowerCase();
  if (!value) return '';
  const city = resolveCity(value);
  if (city) return city.tag;
  if (value === 'milano' || value === 'milan' || value === '米兰') return 'MILANO';
  if (value === 'roma' || value === 'rome' || value === '罗马') return 'ROMA';
  if (value === 'torino' || value === 'turin' || value === '都灵') return 'TORINO';
  if (value === 'national' || value === '国家的' || value === 'nazionale') return 'NATIONAL';
  if (value === 'other' || value === '其他地区') return 'OTHER';
  return region;
}
