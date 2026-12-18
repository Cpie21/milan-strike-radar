import { MIT_URL } from '../../../lib/mitUrl';
import { scopeTitle, scopeOf, railTitle, indirectRail, geographyContext } from '../../../lib/strikeScope';
import { resolveCity, cityPath } from '../../../lib/cities';
import { readCityStrikes, romeToday } from '../../../lib/strikeQuery';
import { NextRequest, NextResponse } from 'next/server';
import { aggregateStrikes, categoryMap, filterStrikesForRegion } from '../../../components/utils';
import { escapeCalendarText, serializeCalendar } from '../../../lib/ical';
import { evidenceTimeLabel } from '../../../lib/strikeEvidence';
import { lifecycleLabel } from '../../../lib/strikeLifecycle';
import { addDaysIso } from '../../../lib/romeDate';
import { calendarTypes, SUBSCRIPTION_ORIGIN } from '../../../lib/subscriptions';

export async function GET(request: NextRequest) {
    const { searchParams } = new URL(request.url);
    const selectedTypes = calendarTypes(searchParams.get('types'));
    if (!selectedTypes) return NextResponse.json({ error: 'Unsupported or empty strike types' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    const city = resolveCity(searchParams.get('region') || 'MILANO');
    if (!city) return NextResponse.json({ error: 'Unsupported city' }, { status: 400 });
    const regionTag = city.tag;
    const regionLabel = city.zh;
    const pagePath = cityPath(regionTag);

    // Keep recent events (and cancellation updates) across midnight instead
    // of dropping yesterday from subscribers' calendars every morning.
    const since = addDaysIso(romeToday(), -30);
    let strikes;
    try {
      strikes = await readCityStrikes(regionTag, since);
    } catch {
      return NextResponse.json({ error: 'Strike data unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }

    // Process strikes using the same regional logic as the main app
    const regionScoped = filterStrikesForRegion(strikes, regionTag);
    const aggregatedData = filterStrikesForRegion(aggregateStrikes(regionScoped, regionTag), regionTag);

    // Filter by requested types
    const filtered = aggregatedData.filter((s) => {
        if (!s.category) return false;
        const cat = s.category.toLowerCase();
        return selectedTypes.has(cat);
    });

    const lines = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Italy Strike Query//CN',
        'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
        `X-WR-CALNAME:${escapeCalendarText(`${regionLabel}罢工预警`)}`,
        'X-WR-TIMEZONE:Europe/Rome', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
    ];
    filtered.forEach(strike => {
        if (!strike.date || !strike.category) return;
        const dateStr = strike.date.replace(/-/g, '');
        const nextDate = new Date(`${strike.date}T12:00:00Z`);
        nextDate.setUTCDate(nextDate.getUTCDate() + 1);
        const nextDateStr = nextDate.toISOString().slice(0, 10).replace(/-/g, '');
        const labels: Record<string, string> = { TRAIN: '火车', SUBWAY: '地铁', BUS: '公交', AIRPORT: '机场' };
        const catDisplay = strike.category==='AIRPORT'?scopeTitle(scopeOf(strike)):strike.category==='TRAIN'?railTitle(scopeOf(strike)):labels[strike.category] || categoryMap[strike.category] || strike.category;
        const detailUrl = `${SUBSCRIPTION_ORIGIN}${pagePath}?date=${strike.date}`;
        const lifecycle = strike.timing_evidence?.fields?.lifecycle?.value;
        const changed = strike.strike_events?.some(e=>e.timing_evidence?.fields?.lifecycle?.value.action==='CHANGED');
        const statusLabel = changed ? '原安排有变，状态待核对' : strike.status === 'CANCELLED' ? lifecycle ? lifecycleLabel(lifecycle, 'zh') : '已取消' : '';
        const description = [
            `城市: ${regionLabel}`, `罢工主体: ${strike.provider}`,
            ...(statusLabel ? [`状态: ${statusLabel}`, ...(lifecycle ? [`状态依据: ${lifecycle.statement}`] : [])] : []),
            `罢工时段: ${strike.display_time || '具体时段待公布'}`,
            ...(strike.category==='TRAIN' && indirectRail(scopeOf(strike))?['此处为相关人员停工时段；旅客列车运行影响尚未确认，不代表所有列车停运。']:[]),
            ...[...new Set((strike.strike_events || []).map(e=>geographyContext(e.timing_evidence?.fields)).filter(Boolean))],
            strike.category==='AIRPORT'
              ? `受影响机场: ${strike.affected_lines?.length?strike.affected_lines.join(', '):'官方暂未注明'}`
              : `线路范围: ${strike.lineScope==='ALL_OPERATOR_LINES'?'公告所指运营商网络，可能受影响':strike.lineScope==='ALL_EXCEPT'?`公告所指运营商网络，排除线路 ${strike.lineScopeEvidence?.excludedLineNames.join(', ')}`:strike.lineScope==='SPECIFIC_LINES'?strike.lineScopeEvidence?.affectedLineNames.join(', '):'官方暂未注明'}`,
            ...(strike.lineScopeEvidence?.operatorIds.length?[`线路运营商: ${strike.lineScopeEvidence?.operatorIds.join(', ')}`]:[]),
            `保障来源: ${strike.guaranteeSource==='OFFICIAL_STRIKE_NOTICE'?'当天官方公告':strike.guaranteeSource==='OPERATOR_RULE'?'运营商常规规则（非当天确认）':strike.guaranteeSource==='STANDARD_RULE'?'常规保护规则':'暂未公布'}`,
            ...(strike.guaranteeEvidenceWindows?.length?[`保障时段: ${strike.guaranteeEvidenceWindows.map(w=>evidenceTimeLabel(w)).join(', ')}`]:[]),
            ...(strike.guaranteePolicies || []).map(p=>`保障规则来源: ${p!.source}；${p!.qualification}`),
            ...(strike.guarantee_windows?.length?['保障仅针对规定的最低服务或受保护航班，请核对具体班次。']:[]),
            ...(strike.strike_events || []).flatMap(event=>event.timing_evidence?.fields?.exclusions?.value || []).map(text=>`原公告排除项: ${text}`),
            ...(strike.has_unknown_timing ? ['另有公告的具体时段待核实'] : []),
            ...(strike.strike_events || []).map(event=>`${event.provider || '交通运营商'} ${event.unions || ''}: ${event.status === 'CANCELLED' ? event.timing_evidence?.fields?.lifecycle ? lifecycleLabel(event.timing_evidence.fields.lifecycle.value, 'zh') : '已取消' : event.windows.length ? event.windows.map(w=>`${w.start || '运营开始'} - ${w.end || '运营结束'}`).join(', ') : '具体时段待公布'}`),
            ...(strike.timing_evidence ? [
                `时段信息: ${strike.timing_evidence.confidence === 'official' ? '官方公告' : strike.timing_evidence.confidence === 'conflict' ? '来源冲突，待核实' : '外部公告，以运营商最新通知为准'}`,
                ...strike.timing_evidence.sources.map((source: { url: string; name: string }) => `时段来源: ${source.name} ${source.url}`),
            ] : []),
            `官方来源: ${strike.source_url || MIT_URL}`,
            '', `查看受影响线路和详情: ${detailUrl}`,
        ].join('\n');
        lines.push('BEGIN:VEVENT',
            `UID:strike-${strike.id}-${strike.category}-${regionTag}@milanstrikeradar.com`,
            `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').split('.')[0]}Z`);
        if (changed) lines.push('STATUS:TENTATIVE');
        else if (strike.status === 'CANCELLED') lines.push('STATUS:CANCELLED');
        lines.push(`DTSTART;VALUE=DATE:${dateStr}`, `DTEND;VALUE=DATE:${nextDateStr}`,
            `SUMMARY:${escapeCalendarText(`${statusLabel ? `[${statusLabel}] ` : ''}${regionLabel}${catDisplay}${catDisplay.includes('罢工')?'':'罢工'}`)}`,
            `DESCRIPTION:${escapeCalendarText(description)}`, `URL:${detailUrl}`, 'END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    const icsData = serializeCalendar(lines);

    // Return as text/calendar so it acts as an ICS file stream
    return new NextResponse(icsData, {
        headers: {
            'Content-Type': 'text/calendar; charset=utf-8',
            'Content-Disposition': `inline; filename="${encodeURIComponent(`${regionLabel}-strike-calendar.ics`)}"`,
            'Cache-Control': 'no-store'
        },
    });
}
