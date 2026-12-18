import * as cheerio from 'cheerio';
import type { RawStrikeRow } from './strikeSync';
import { MIT_URL } from './mitUrl';

export type View = 'upcoming' | 'history';
export function syncDateWindow(today: string) {
  const offset = (days:number) => new Date(Date.parse(today+'T12:00:00Z') + days*86400000).toISOString().slice(0,10);
  return { start: offset(-7), end: offset(90) };
}

export function mitPageUrl(kind: View, today: string, page: number) {
  if (!['upcoming','history'].includes(kind) || !/^\d{4}-\d\d-\d\d$/.test(today) ||
      !Number.isInteger(page) || page < 1 || page > 20) throw new Error('Invalid MIT request');
  const {start,end}=syncDateWindow(today);
  const base = MIT_URL+'?per_page=100&page='+page;
  return kind==='history' ? base+'&dataInizio='+start+'&dataFine='+end+'&sort=dataInizio&direction=asc&stato=all' : base;
}

export class RegisterError extends Error {}
export function parseRegisterPage(html:string, page:number, historyDay?:string) {
  const $ = cheerio.load(html);
  if (historyDay && /<html[\s>]/i.test(html)) {
    const {start,end}=syncDateWindow(historyDay);
    if ($('#dataInizio').val()!==start || $('#dataFine').val()!==end || $('#stato').val()!=='all')
      throw new RegisterError('MIT history filters not acknowledged');
  }
  const table = $('tr[data-stato]').first().closest('table');
  if (table.length !== 1 || $('tr[data-stato]').length !== table.find('tbody tr').length ||
      (!/<\/table\s*>/i.test(html) || (/<html[\s>]/i.test(html) && !/<\/html\s*>/i.test(html)))) throw new RegisterError('MIT missing or incomplete table');
  const rows: RawStrikeRow[]=[];
  table.find('tbody tr').each((_,tr)=>{
    function field(key:string) {
      const value=$(tr).attr('data-'+key);
      if (value===undefined) throw new RegisterError('MIT missing field '+key);
      return value.trim();
    }
    const sourceStatus=field('stato');
    if (!/^(In Programma|Effettuato|Revocato(?: \(include le azioni di revoca, sospensione e differimento\))?|Sospeso|Differito)$/i.test(sourceStatus))
      throw new RegisterError('MIT unknown status');
    const region=field('regione');
    rows.push({date:field('inizio'),endDate:field('fine'),unions:field('sindacato'),sector:field('settore'),
      provider:field('categoria'),modalita:field('modalita'),rilevanza:field('rilevanza'),note:field('note'),
      proclamationDate:field('proclamazione'),region,rawRegion:region,province:field('provincia'),sourceStatus,sourceUrl:MIT_URL});
  });
  const next=$('a[rel="next"]').length>0;
  const stats=/Showing\s+(\d+)\s+to\s+(\d+)\s+of\s+(\d+)\s+results/i.exec($('body').text());
  if (!rows.length || rows.length>100 || (next && rows.length!==100) ||
    (!stats && (page>1 || next || $('.pagination').length)) ||
    (stats && (+stats[1] !== 1+(page-1)*100 || +stats[2] !== (page-1)*100+rows.length || (+stats[2]<+stats[3])!==next || +stats[2]>+stats[3])))
    throw new RegisterError('MIT incomplete pagination');
  return {rows, next, total:stats?+stats[3]:rows.length};
}
