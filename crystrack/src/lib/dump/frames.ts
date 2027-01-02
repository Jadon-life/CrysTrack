import type { Clause } from './clauses';
import type { Currency } from '../dump-sorter';

const currencies: Record<string,Currency> = {
  '₦':'NGN', '$':'USD', '£':'GBP', '€':'EUR', ngn:'NGN', usd:'USD', gbp:'GBP', eur:'EUR',
  naira:'NGN', dollar:'USD', pound:'GBP', euro:'EUR',
};

export function mentions(c: Clause, impliedPayment = false) {
  const money = /(?:(NGN|USD|GBP|EUR|[₦$£€])\s*)?(-?\d+(?:,\d{3})*)(?:\.(\d+))?(k\b)?(?:\s*(naira|dollars?|pounds?|euros?|usd|ngn|eur|gbp)\b)?/gi;
  return Array.from(c.raw.matchAll(money)).flatMap(m=>{
    if (!(impliedPayment && m.index===0) && !m[1] && !m[4] && !m[5] && !/\b(?:paid|spent|received|borrowed|lent|repaid|saved|owe|bought)\s*$/i.test(c.raw.slice(0,m.index))) return [];
    const unit = (m[1] || m[5] || 'NGN').toLowerCase().replace(/s$/,'');
    const fraction = m[3] || '';
    const places = m[4] ? 5 : 2;
    const digits = m[2].replaceAll(',','') + fraction.padEnd(places,'0');
    const value = digits.slice(0,-2).replace(/^0+(?=\d)/,'')+'.'+digits.slice(-2);
    return [{raw:m[0], start:c.start+m.index!, value, currency:currencies[unit],
      invalid:fraction.length>places || !(Number(value)>0 && Number(value)<=100000000)}];
  });
}

// Only a whole course label can stand in the subject position. A person's
// name alongside a course code must still be treated as a different actor.
export function courseSubject(text: string) {
  return /^(?:MTH|MATH|PHY|CSC|CHM|CHE|BIO|CPE|GST|ECO|ENG)\s*\d{2,4}$/i.test(text)
    || /^[A-Z]{2,4}-?\d{3}$/.test(text);
}

export function frame(c: Clause) {
  const text = c.raw.replace(/’/g,"'");
  // Quotation marks can mark a title. Attribution needs an actual reporting verb.
  const speech = /\b(said|says|told me|reported|wrote)\b/i.exec(text);
  const predicate = /\b(remind|reminded|reminds|paid|pay|spent|spend|buy|bought|deposited|contributed|saved?|received|sent|send|lent|lend|borrowed|borrow|repaid|repay|owe[sd]?|returned|submit|finish|learn|study|read|call|print|limit|keep|test)\b/i.exec(text);
  const subject = predicate ? text.slice(0,predicate.index).trim() : '';
  const other = subject && !/^(i\b|we\b|please\b|today\b|yesterday\b|tomorrow\b|don't\b|never\b|if\b|actually\b|and\b|but\b)/i.test(subject);
  const actor = speech ? text.slice(0,speech.index).trim() || 'unknown'
    : courseSubject(subject) ? 'owner'
    : other ? subject.replace(/\s+(may|might|will|has|just|did not)$/i,'') : 'owner';
  const object = predicate ? text.slice(predicate.index+predicate[0].length).trim() : text;
  const recipient = /^me\b|\bmy account\b/i.test(object) ? 'owner'
    : /^(?:to\s+)?([A-Z][a-z]+)\b/.exec(object)?.[1] ?? null;
  const negative = /\b(?:not|never|didn't|did not|doesn't|don't|hasn't|haven't|couldn't|won't|didnt|no be|cancelled|canceled)\b/i.test(text);
  const modality = c.link==='condition' || /\b(if|unless|provided|condition)\b/i.test(text) ? 'conditional'
    : /\b(might|maybe|may|could|would|possibly|uncertain|tentative|not sure)\b/i.test(text) ? 'uncertain'
    : /\b(plan|planning|intend|will|must|should|want(?:ed)?|need to|going to)\b/i.test(text) ? 'planned' : 'actual';
  return {...c, speaker:speech ? text.slice(0,speech.index).trim() || 'unknown' : 'owner',
    actor, recipient, ownership:actor==='owner' ? 'self' : recipient==='owner' ? 'recipient' : 'other', predicate:predicate?.[0].toLowerCase() ?? null, object,
    attributed:!!speech, negative, modality, money:mentions(c)};
}
export type Frame = ReturnType<typeof frame>;
