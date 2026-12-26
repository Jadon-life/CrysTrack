import { splitDump } from '../dump-sorter';

export interface Clause {
  id: number;
  start: number;
  end: number;
  raw: string;
  link?: 'condition' | 'correction' | 'continuation' | 'contrast';
}

// Mask one UTF-16 unit per unit so ranges still index the unmodified input.
export function clauses(input: string): Clause[] {
  const masked = input.replace(/“[^”]*(?:”|$)|"[^"]*(?:"|$)|(?<!\w)'[^'\n]+'|‘[^’]+’/g,
    text => 'Q'.repeat(text.length));
  const result: Clause[] = [];
  let cursor = 0;
  function add(start: number, end: number, link?: Clause['link']) {
    const raw = input.slice(start,end).trim();
    if (!raw) return;
    start = input.indexOf(raw,start);
    result.push({id: result.length, start, end: start+raw.length, raw, link});
  }
  // Keep the original decimal, abbreviation, and course protections.
  for (const part of splitDump(masked)) {
    const offset = masked.indexOf(part,cursor);
    if (offset < 0) return [{id:0, start:0,end:input.length,raw:input,link:'continuation'}];
    const previous = result.at(-1);
    const gap = masked.slice(cursor,offset);
    const dependent = previous && !/[.;\n]/.test(gap);
    let link: Clause['link'] = dependent && /^(if|unless|provided)\b/i.test(previous.raw) ? 'condition'
      : dependent && /^(?:no\b|actually\b|correction\b|scratch that)/i.test(part) ? 'correction'
      : dependent && /\b(?:said|says|reported)$/i.test(previous.raw) ? 'continuation' : undefined;
    let start = offset;
    const join = /\s+(and|but|then|plus)\s+(?=(?:(?:i|he|she|they|[a-z]+)\s+)?(?:did|do|want(?:ed)?|might|may|will|must|said|spent|bought|paid|received|borrowed|lent|repaid|sent|saved|deposited|study|learn|submit|finish|call|need|plan|couldn['’]t)\b|(?:NGN\s*|[₦$£€])?\d[\d,.]*k?\s+(?:on|for)\b)/gi;
    for (const m of part.matchAll(join)) {
      const boundary = offset+m.index!;
      if (/^(?:i\s+)?(?:must |will )?repay it\b/i.test(part.slice(m.index!+m[0].length))) continue;
      add(start,boundary,link);
      start = boundary+m[0].length;
      link = m[1].toLowerCase()==='but' ? 'contrast' : 'continuation';
    }
    cursor = offset+part.length;
    add(start,cursor,link);
  }
  return result;
}
