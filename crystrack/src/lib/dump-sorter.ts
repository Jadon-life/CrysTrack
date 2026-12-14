// Dump brain: rules-first sorter. Pure functions, no network, no AI.
// Locale: Nigerian English/pidgin money shorthand is the default pack
// (user correction, 2026-12-12: "4h" = 4 hours, always duration;
// "4 hundred" / "four hundred" = ₦400 in money context; bare numbers after
// an action are naira), with correct-English/international currency
// detection overriding when stated ($/£/€, dollars/pounds/euros) for travel.
// Dates: Nigeria is not always organised — impromptu/unknown test dates are
// stored tentative/unknown, never invented as firm deadlines.

import modelData from './dump-model';

export type DumpItemType =
  | 'task' | 'assignment' | 'expense' | 'income' | 'goal' | 'note'
  | 'bill' | 'budget' | 'expected' | 'debt';
export type DumpFrequency = 'one_off' | 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly' | 'irregular';
export type DateCertainty = 'confirmed' | 'tentative' | 'unknown';
export type Currency = 'NGN' | 'USD' | 'GBP' | 'EUR';
export type ConfidenceLabel = 'Sure' | 'Fairly sure' | 'Not sure — check me';

export interface DumpProposal {
  raw: string;
  type: DumpItemType;
  title: string;
  amount: number | null;
  currency: Currency | null;
  amountApproximate: boolean;
  category: string | null;
  courseCode: string | null;
  /** ISO date (yyyy-mm-dd) or null when no date was stated. */
  date: string | null;
  dateCertainty: DateCertainty;
  /** Internal 0..1. UI shows confidenceLabel, not a bare percentage. */
  confidence: number;
  confidenceLabel: ConfidenceLabel;
  needsReview: boolean;
  reasons: string[];
  /** Recurrence (daily habit, weekly task, monthly bill…); null when none stated. */
  frequency: DumpFrequency | null;
  /** Weekday 0=Sunday..6=Saturday when "every <weekday>" was stated. */
  weekday: number | null;
  /** Debt: who the money is with. Null when not named — never invented. */
  counterparty: string | null;
  /** Debt: liability = I owe; receivable = they owe me. */
  debtKind: 'liability' | 'receivable' | null;
  /** Expected flow direction. */
  direction: 'income' | 'expense' | null;
  /** Canonical Wealth category (Food/Transport/…) for bill/budget/expected. */
  wealthCategory: string | null;
}

export function confidenceLabel(confidence: number): ConfidenceLabel {
  if (confidence >= 0.8) return 'Sure';
  if (confidence >= 0.55) return 'Fairly sure';
  return 'Not sure — check me';
}

const INCOME = /\b(sent me|received|got paid|allowance|salary|credited|credit alert|earned|cash(?:ed)? out|transfer (?:came|received)|mum sent|dad sent|mummy sent|daddy sent|alert don enter)\b/i;
const EXPENSE_WORDS = /\b(spent|spend|paid|pay|bought|buying|cost me|transport|recharge|printing|printed|photocopy|photocopied|feeding|food|data|airtime|fare|okada|keke|cab|taxi|bus|uber|bolt|fuel|handout|groceries|lunch|dinner|breakfast)\b/i;
const PAST_SPEND = /\b(spent|paid|bought|printed|photocopied|took|entered|used)\b/i;
const ASSIGNMENT = /\b(assignment|homework|test|exam|quiz|practical|deadline|due|ca test|project defence|presentation|submit (?:the |my )?(?:assignment|homework|project|report))\b/i;
const GOAL = /\b(goal|aim to|target|save up|i want to (?:reach|achieve|get)|by (?:december|january|next (?:month|semester|year)) i)\b/i;
const TASK = /\b(save|download|upload|read|study|revise|practice|call|remind|finish|write|prepare|attend|go to|buy|fix|send|check|learn|submit|apply|i (?:want|need|have) to|must)\b/i;
// Savings is money kept aside toward a target: goal + category savings.
// Never expense (still his money), never income (would double-count).
const SAVINGS = /\b(put aside|kept aside|set aside|invested|deposited|contributed|ajo|esusu|thrift|savings)\b|\b(saved|save|putting)\b[^.]*?(?:\d|hundred|aside|away|up for|towards?|for)/i;
const WITHDREW_SAVINGS = /\b(withdrew|withdraw|took\b[^.]*\bfrom (?:my )?savings|from my savings)\b/i;
const PAID_BACK = /\bpaid back\b/i;
const NOTE_SLANG = /\b(sapa|broke|aza|billing)\b/i;
// Wealth planning types (2026-12-13 sprint). Bill = recurring/future
// obligation (paid already = expense). Budget = a limit, not spending.
// Expected = money that has not landed/left yet. Debt = an open balance
// with a person (repaid/refunded stay plain money-out/in).
const BUDGET = /\b(budget|spending limit|limit (?:my|the|on|\w+ spending)|cap (?:my|the|\w+ at)|don'?t (?:want to )?spend more than|no spend pass)\b/i;
const BILL_WORD = /\b(bill|subscription|rent|renew(?:s|al)?|nepa|electricity|internet|wifi|hostel fees?|school fees?)\b/i;
const BILL_FUTURE = /\b(every|per|monthly|weekly|yearly|annually|quarterly|due|renew|next|will|coming|pay)\b/i;
const EXPECTED = /\b(expecting|expected|will (?:send|receive|get|pay|land|come|drop|credit)|coming (?:in|next|end|on)|money (?:is )?coming|allowance (?:is )?coming|salary (?:is )?coming|end of (?:the )?month|month ?end|suppose (?:to )?(?:send|pay|receive|land))\b/i;
const EXPECTED_DONE = /\b(received|credited|landed|don enter|don land|already (?:sent|paid|received))\b/i;
const DEBT_OWE = /\b(i owe|owe (?:my|him|her|them|\d)|^owe\b|borrowed|borrow|loan from|took a loan)\b/i;
const DEBT_OWED = /\b(owes me|lent|lend|loaned|loan to)\b/i;
const UNCERTAIN = /\b(maybe|might|not sure|impromptu|anytime|unknown|probably|i think|dem say|they said)\b/i;
// A stated intention repeated daily/weekly is a habit goal, not a one-off
// task: "I want to workout daily" -> Goal "Workout", frequency daily.
const HABIT_INTENT = /\b(i (?:want|need|aim|plan) to|aim to|goal|target|plan to)\b/i;
const HABIT_VERB_DAILY = /\b(work ?out|exercise|pray|meditate|run|jog|read|study|revise|practice|train)\b[^.]*\b(daily|every ?day|each day|every morning|every night|every evening)\b/i;
const NOTE_PREFIX = /^\s*(?:please\s+)?(?:note\b|remember that\b)/i;
// Money context gates shorthand. The h suffix is ALWAYS duration
// ("4h" = 4 hours, never money); only the hundred word means money.
const MONEY_CONTEXT = /\b(spent|spend|paid|pay|bought|cost|fare|cab|taxi|keke|okada|bus|uber|bolt|transport|printed|printing|photocopy|recharge|airtime|data|food|lunch|sent|received|allowance|salary|saved|borrowed|lent|repaid|refunded|withdrew|ajo|esusu|about|around|roughly|for|bill|budget|owe|owes|expecting|expected|limit|cap|rent|subscription|fees)\b/i;

const CATEGORIES: Array<[RegExp, string]> = [
  [/\b(saved|save|put aside|kept aside|set aside|invested|deposited|contributed|ajo|esusu|thrift|savings)\b/i, 'savings'],
  [/\b(cab|taxi|keke|okada|bus|uber|bolt|transport|fare|fuel)\b/i, 'transport'],
  [/\b(printed|printing|photocopy|photocopied|handout)\b/i, 'printing'],
  [/\b(data|airtime|recharge)\b/i, 'data/airtime'],
  [/\b(food|feeding|lunch|dinner|breakfast|groceries)\b/i, 'food'],
];

export function splitDump(text: string): string[] {
  // Full stop separates items like comma/semicolon/newline ("saved 5k
  // today. PHY test next week. printed 2300." = 3 items), but protected
  // dots must not split: decimals (1.5k, ₦2,000.50), abbreviations
  // (e.g. i.e. etc. Dr. approx.), initials (A. Bello), domains/files
  // (unilag.edu.ng, notes.pdf). Protect, split, restore.
  const DOT = '\u0001';
  const protectedText = text
    .replace(/(\d)\.(\d)/g, `$1${DOT}$2`)
    .replace(/\b(?:[a-z]\.){2,}/gi, (m) => m.replace(/\./g, DOT))
    .replace(
      /\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|approx|appt|dept|fig|no)\./gi,
      (m) => m.replace(/\./g, DOT),
    )
    .replace(/\b([A-Z])\.(?=\s+[A-Z])/g, `$1${DOT}`)
    .replace(
      /([\w-])\.(com|ng|org|net|edu|gov|io|pdf|docx?|xlsx?|pptx?|jpe?g|png|html?)\b/gi,
      `$1${DOT}$2`,
    );
  return protectedText
    .split(/\n|;|,(?!\d)|\.+(?=\s|$)/)
    .map((s) => s.split(DOT).join('.').trim())
    .filter((s) => s.length > 1);
}

export interface MoneyHit {
  amount: number;
  currency: Currency;
  approximate: boolean;
  reason: string;
}

const SYMBOLS: Record<string, Currency> = { '₦': 'NGN', $: 'USD', '£': 'GBP', '€': 'EUR' };
export const CURRENCY_SYMBOL: Record<Currency, string> = { NGN: '₦', USD: '$', GBP: '£', EUR: '€' };

export function extractMoney(segment: string): MoneyHit | null {
  const approx = /\b(about|around|roughly|almost|like)\b|~/.test(segment.toLowerCase());
  const hit = (amount: number, currency: Currency, reason: string): MoneyHit => ({
    amount,
    currency,
    approximate: approx,
    reason: approx ? `${reason} (about — approximate)` : reason,
  });

  // International / correct English first: explicit symbol or currency word.
  const sym = segment.match(/([₦$£€])\s*([\d,]+(?:\.\d+)?)\s*(k)?\b/i);
  if (sym) {
    const base = parseFloat(sym[2].replace(/,/g, ''));
    return hit(sym[3] ? base * 1000 : base, SYMBOLS[sym[1]], `amount: ${sym[1]}${sym[2]}${sym[3] ?? ''}`);
  }
  const word = segment.match(/([\d,]+(?:\.\d+)?)\s*(dollars?|pounds?|euros?|naira|usd|gbp|eur|ngn)\b/i);
  if (word) {
    const w = word[2].toLowerCase();
    const currency: Currency = w.startsWith('dollar') || w === 'usd' ? 'USD'
      : w.startsWith('pound') || w === 'gbp' ? 'GBP'
      : w.startsWith('euro') || w === 'eur' ? 'EUR' : 'NGN';
    return hit(parseFloat(word[1].replace(/,/g, '')), currency, `amount: ${word[1]} ${word[2]}`);
  }
  // k shorthand: 2k = ₦2,000 (also $2k handled above).
  const k = segment.match(/\b(\d+(?:\.\d+)?)\s*k\b/i);
  if (k) return hit(Math.round(parseFloat(k[1]) * 1000), 'NGN', `amount: ${k[1]}k read as ₦${(parseFloat(k[1]) * 1000).toLocaleString('en-NG')}`);
  // Hyphen shorthand in money context: 1-3 = ₦1,300, 2-5 = ₦2,500.
  const hyph = segment.match(/\b([1-9])-([0-9])\b/);
  if (hyph && MONEY_CONTEXT.test(segment) && !/\b(date|deadline|due)\b/i.test(segment)) {
    const amount = Number(hyph[1]) * 1000 + Number(hyph[2]) * 100;
    return hit(amount, 'NGN', `amount: ${hyph[1]}-${hyph[2]} read as ₦${amount.toLocaleString('en-NG')}`);
  }
  // Hundred word in money context: "4 hundred", "4hundred", "four hundred"
  // = ₦400. The h suffix alone is duration, never money (user correction).
  const hundredDigit = segment.match(/\b(\d+(?:\.\d+)?)\s*hundred\b(?:\s*(dollars?|pounds?|euros?|naira))?/i);
  const NUMBER_WORDS: Record<string, number> = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
    sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, a: 1, an: 1,
  };
  const hundredWord = segment.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|a|an)\s+hundred\b(?:\s*(dollars?|pounds?|euros?|naira))?/i);
  const hundred = hundredDigit
    ? { value: parseFloat(hundredDigit[1]), label: `${hundredDigit[1]} hundred`, currencyWord: hundredDigit[2] }
    : hundredWord
      ? { value: NUMBER_WORDS[hundredWord[1].toLowerCase()], label: `${hundredWord[1].toLowerCase()} hundred`, currencyWord: hundredWord[2] }
      : null;
  if (hundred && (MONEY_CONTEXT.test(segment) || hundred.currencyWord)) {
    const amount = Math.round(hundred.value * 100);
    const w = (hundred.currencyWord ?? 'naira').toLowerCase();
    const currency: Currency = w.startsWith('dollar') ? 'USD' : w.startsWith('pound') ? 'GBP' : w.startsWith('euro') ? 'EUR' : 'NGN';
    return hit(amount, currency, `amount: ${hundred.label} read as ${CURRENCY_SYMBOL[currency]}${amount.toLocaleString('en-NG')} (hundred word)`);
  }
  // Bare number after an action = naira: "printed something about 2300".
  const bare = segment.match(/\b(?:spent|spend|paid|pay|sent|received|bought|printed|photocopied|cost|took|entered|saved|borrowed|lent|repaid|refunded|withdrew|deposited|invested|contributed|owe|owes|budget|bill|expecting|limit|cap|rent|subscription|renews|fees)\b[^0-9]{0,24}?([\d,]{3,}(?:\.\d+)?)\b/i)
    || segment.match(/\b(?:about|around|roughly|for)\s+([\d,]{3,}(?:\.\d+)?)\b/i);
  if (bare && MONEY_CONTEXT.test(segment)) {
    const amount = parseFloat(bare[1].replace(/,/g, ''));
    if (amount >= 100) return hit(amount, 'NGN', `amount: bare number ${bare[1]} read as ₦${amount.toLocaleString('en-NG')}`);
  }
  return null;
}

export function extractAmount(segment: string): number | null {
  return extractMoney(segment)?.amount ?? null;
}

export function extractCourseCode(segment: string): string | null {
  const m = segment.match(/\b([A-Za-z]{2,4})[\s-]?(\d{3})\b/);
  if (!m) return null;
  const code = m[1].toUpperCase();
  if (['THE', 'AND', 'FOR', 'WITH'].includes(code)) return null;
  return `${code} ${m[2]}`;
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}
function addDays(base: Date, days: number): Date {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

export function extractDate(
  segment: string,
  now: Date,
): { date: string | null; certainty: DateCertainty; reason: string | null } {
  const s = segment.toLowerCase();
  const uncertain = UNCERTAIN.test(s);
  const wrap = (date: string, firm: boolean, reason: string) => ({
    date,
    certainty: (uncertain || !firm ? 'tentative' : 'confirmed') as DateCertainty,
    reason,
  });
  if (/\btoday\b|\btonight\b|\bthis night\b/.test(s)) return wrap(isoDay(now), true, 'date: today');
  if (/\btomorrow\b/.test(s)) return wrap(isoDay(addDays(now, 1)), true, 'date: tomorrow');
  if (/\bnext week\b/.test(s)) return wrap(isoDay(addDays(now, 7)), false, 'date: next week (approx)');
  if (/\bthis week\b/.test(s)) return wrap(isoDay(addDays(now, (7 - now.getUTCDay()) % 7)), false, 'date: this week (approx, end of week)');
  if (/\bnext month\b/.test(s)) return wrap(isoDay(addDays(now, 30)), false, 'date: next month (approx)');
  const inDays = s.match(/\bin (\d{1,3}) days?\b/);
  if (inDays) return wrap(isoDay(addDays(now, Number(inDays[1]))), true, `date: in ${inDays[1]} days`);
  const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  for (let i = 0; i < 7; i++) {
    if (new RegExp(`\\b${weekdays[i]}\\b`).test(s)) {
      let delta = (i - now.getUTCDay() + 7) % 7;
      // "before/by Friday" when Friday is today means today; a bare weekday
      // named on that same weekday means next week.
      if (delta === 0 && !new RegExp(`\\b(before|by) ${weekdays[i]}\\b`).test(s)) delta = 7;
      return wrap(isoDay(addDays(now, delta)), true, `date: ${weekdays[i]}`);
    }
  }
  if (/\bend of (?:the )?month\b|\bmonth ?end\b/.test(s)) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
    return wrap(isoDay(d), false, 'date: end of month (approx)');
  }
  const nth = s.match(/\b(?:on the|every|due(?: on)?(?: the)?|by the)\s+(\d{1,2})(?:st|nd|rd|th)\b/);
  if (nth) {
    const day = Math.min(31, Number(nth[1]));
    let d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day));
    if (d.getTime() < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
      d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, day));
    return wrap(isoDay(d), /every/.test(s) ? true : false, `date: the ${day}${day === 1 ? 'st' : day === 2 ? 'nd' : day === 3 ? 'rd' : 'th'}`);
  }
  const months = ['january','february','march','april','may','june','july','august','september','october','november','december'];
  for (let i = 0; i < 12; i++) {
    const m = s.match(new RegExp(`\\b${months[i]}(?:\\s+(\\d{1,2})(?:st|nd|rd|th)?)?\\b`))
      || s.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${months[i]}\\b`));
    if (m) {
      const day = m[1] ? Number(m[1]) : 1;
      let d = new Date(Date.UTC(now.getUTCFullYear(), i, day));
      if (d.getTime() < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
        d = new Date(Date.UTC(now.getUTCFullYear() + 1, i, day));
      return wrap(isoDay(d), Boolean(m[1]), `date: ${months[i]}${m[1] ? ` ${day}` : ' (month only, approx)'}`);
    }
  }
  const explicit = s.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/);
  if (explicit && !(explicit[1].length === 1 && explicit[2].length === 1 && MONEY_CONTEXT.test(s))) {
    const year = explicit[3] ? Number(explicit[3].length === 2 ? `20${explicit[3]}` : explicit[3]) : now.getUTCFullYear();
    const d = new Date(Date.UTC(year, Number(explicit[2]) - 1, Number(explicit[1])));
    if (!Number.isNaN(d.getTime())) return wrap(isoDay(d), true, 'date: explicit');
  }
  return { date: null, certainty: uncertain ? 'tentative' : 'unknown', reason: null };
}

// --- Trained ML classifier (Naive Bayes, ~/workspace/crystrack-ml/train.py,
// 33 rounds, savings family added). Rules keep exact extraction
// (amounts/dates/courses); ML decides type when rules are unsure.
const ML = modelData as unknown as {
  classes: DumpItemType[]; alpha: number; classCount: Record<string, number>;
  total: Record<string, number>; vocabSize: number;
  features: Record<string, Record<string, number>>;
};
function mlFeatures(segment: string): string[] {
  let s = segment.toLowerCase();
  s = s.replace(/[₦$£€]\s*[\d,]+(?:\.\d+)?\s*k?\b/g, ' AMOUNT ');
  s = s.replace(/\b\d+(?:\.\d+)?k\b/g, ' AMOUNT ');
  s = s.replace(/\b[1-9]-[0-9]\b/g, ' AMOUNT ');
  s = s.replace(/\b\d+(?:\.\d+)?\s*hundred\b/g, ' AMOUNT ');
  s = s.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+hundred\b/g, ' AMOUNT ');
  s = s.replace(/\b[\d,]{3,}\b/g, ' AMOUNT ');
  s = s.replace(/\b[a-z]{2,4}\s?\d{3}\b/g, ' COURSE ');
  s = s.replace(/\b\d+(?:\.\d+)?h\b/g, ' DURATION ');
  s = s.replace(/\b(tomorrow|tonight|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/g, ' DAY ');
  const toks = s.match(/[a-z']+|AMOUNT|COURSE|DURATION|DAY/g) ?? [];
  const feats = [...toks];
  for (let i = 0; i + 1 < toks.length; i++) feats.push(`${toks[i]}_${toks[i + 1]}`);
  const joined = toks.join(' ');
  for (const n of [3, 4]) for (let i = 0; i + n <= joined.length; i++) feats.push('#' + joined.slice(i, i + n));
  for (const w of ['keke','okada','sapa','aza','billing','cash out','credit alert','alert don enter','don','na','make i','abeg','chop','fit','dey']) {
    if (s.includes(w)) feats.push('LEX_' + w.replace(/ /g, '_'));
  }
  return feats;
}
export function mlClassify(segment: string): { type: DumpItemType; confidence: number } {
  const feats = mlFeatures(segment);
  const N = Object.values(ML.classCount).reduce((a, b) => a + b, 0);
  const scores: Record<string, number> = {};
  for (const c of ML.classes) {
    let sc = Math.log((ML.classCount[c] + 1) / (N + ML.classes.length));
    const denom = ML.total[c] + ML.alpha * ML.vocabSize;
    for (const f of feats) sc += Math.log(((ML.features[c]?.[f] ?? 0) + ML.alpha) / denom);
    scores[c] = sc;
  }
  const best = ML.classes.reduce((a, b) => (scores[b] > scores[a] ? b : a));
  const m = Math.max(...Object.values(scores));
  const ex = ML.classes.map((c) => Math.exp(scores[c] - m));
  const raw = ex[ML.classes.indexOf(best)] / ex.reduce((a, b) => a + b, 0);
  // Coverage gate: vague phrases with few known features stay "not sure".
  const known = feats.filter((f) => ML.classes.some((c) => ML.features[c]?.[f])).length;
  const coverage = feats.length ? known / feats.length : 0;
  return { type: best, confidence: raw * Math.min(1, coverage * 1.05) };
}


export function extractFrequency(segment: string): DumpFrequency | null {
  const s = segment.toLowerCase();
  if (/\b(daily|every ?day|each day|every morning|every night|every evening)\b/.test(s)) return 'daily';
  if (/\b(weekly|every week|per week|every (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/.test(s)) return 'weekly';
  if (/\b(quarterly|every (?:3|three) months|per quarter)\b/.test(s)) return 'quarterly';
  if (/\b(yearly|annually|every year|per year|per annum|annual)\b/.test(s)) return 'yearly';
  if (/\b(monthly|every month|per month|every \d{1,2}(?:st|nd|rd|th))\b/.test(s)) return 'monthly';
  return null;
}

export function extractWeekday(segment: string): number | null {
  const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const m = segment.toLowerCase().match(/\bevery (sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  return m ? days.indexOf(m[1]) : null;
}

// --- Clean titles -------------------------------------------------------
// The raw dump stays untouched (raw_segment + note body); the filed record
// gets a concise title-case noun/action: "I want to workout daily" ->
// "Workout" (daily is frequency metadata), "please remind me to call mum
// tomorrow" -> "Call Mum", "spent 2k printing" -> "Printing". Only phrases
// already extracted as metadata (amount/date/frequency/course) are stripped
// from the title, so nothing the sorter understood is lost.
const TITLE_SMALL_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'for', 'to', 'of', 'on', 'in', 'at', 'by', 'with', 'from']);
function titleCaseWords(text: string): string {
  return text.split(/\s+/).filter(Boolean).map((word, i) => {
    if (/^[A-Z]{2,}$/.test(word) || /\d/.test(word)) return word; // PHY, 101, 4h
    const lower = word.toLowerCase();
    if (i > 0 && TITLE_SMALL_WORDS.has(lower)) return lower;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join(' ');
}

export interface CleanTitleContext {
  type: DumpItemType;
  amount: number | null;
  courseCode: string | null;
  category: string | null;
  wealthCategory: string | null;
}

export function cleanDumpTitle(segment: string, ctx: CleanTitleContext): string {
  let s = ` ${segment.replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '')} `;
  // Protect the course code so amount stripping never eats "101".
  const COURSE_TOKEN = '\u0002';
  if (ctx.courseCode) {
    const [code, num] = ctx.courseCode.split(' ');
    s = s.replace(new RegExp(`\\b${code}[\\s-]?${num}\\b`, 'i'), COURSE_TOKEN);
  }
  // Leading filler/intention phrases, repeatedly ("please remind me to…").
  const LEADING = [
    /^\s*(?:please|abeg|kindly)\s+/i,
    /^\s*(?:remind me to|reminder to|remember to)\s+/i,
    /^\s*(?:note|remember that)\s*:?\s+/i,
    /^\s*(?:my goal is to|goal is to|goal|my target is to|target is to|target)\s*:?\s+(?:to\s+)?/i,
    /^\s*i (?:want|need|have|aim|plan|hope) to\s+/i,
    /^\s*i (?:must|should|will|gotta)\s+/i,
    /^\s*i'?m going to\s+/i,
    /^\s*(?:aim to|plan to|planning to|make i|let me)\s+/i,
    /^\s*i\s+(?=(?:owe|spent|paid|bought|saved|borrowed|lent|received|took)\b)/i,
  ];
  for (let changed = true; changed;) {
    changed = false;
    for (const re of LEADING) {
      if (re.test(s)) { s = s.replace(re, ' '); changed = true; }
    }
  }
  // Frequency phrases are metadata, not title words.
  s = s.replace(/\b(?:daily|weekly|monthly|quarterly|yearly|annually|every ?day|each day|every (?:morning|night|evening|week|month|year|sunday|monday|tuesday|wednesday|thursday|friday|saturday)|per (?:day|week|month|year|quarter|annum))\b/gi, ' ');
  // Date phrases are metadata too (already extracted, tentative or firm).
  s = s.replace(/\b(?:before|by|on|due(?: on)?)\s+(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi, ' ');
  s = s.replace(/\b(?:today|tonight|this night|tomorrow|next week|this week|next month|this month|end of (?:the )?month|month ?end|in \d{1,3} days?)\b/gi, ' ');
  s = s.replace(/\b(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi, ' ');
  s = s.replace(/\b(?:by|in|before)\s+(?:january|february|march|april|may|june|july|august|september|october|november|december)(?:\s+\d{1,2}(?:st|nd|rd|th)?)?\b/gi, ' ');
  s = s.replace(/\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b/g, ' ');
  // Amount phrases: symbol/k/hundred forms always; a bare number only when
  // it is the extracted amount (so "read 10 pages" and "90 percent" stay).
  s = s.replace(/[₦$£€]\s*[\d,]+(?:\.\d+)?\s*k?\b/gi, ' ');
  s = s.replace(/\b\d+(?:\.\d+)?\s*k\b/gi, ' ');
  s = s.replace(/\b(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)\s*hundred\b(?:\s*(?:dollars?|pounds?|euros?|naira))?/gi, ' ');
  s = s.replace(/\b[\d,]+(?:\.\d+)?\s*(?:dollars?|pounds?|euros?|naira|usd|gbp|eur|ngn)\b/gi, ' ');
  if (ctx.amount != null) {
    s = s.replace(/\b[\d,]+(?:\.\d+)?\b/g, (m) => (parseFloat(m.replace(/,/g, '')) === ctx.amount ? ' ' : m));
  }
  s = s.replace(/\b(?:about|around|roughly)\s+(?=$|\s)/gi, ' ');
  // Type-specific verb trimming: money/bill titles read as the thing itself.
  if (ctx.type === 'expense') s = s.replace(/^\s*(?:spent|spend|bought|buying|took|paid(?!\s+back\b)|pay)\s+(?:on\s+|for\s+)?/i, ' ');
  if (ctx.type === 'bill') s = s.replace(/^\s*(?:pay|paid)\s+(?:for\s+)?/i, ' ');
  if (ctx.type === 'assignment') s = s.replace(/^\s*(?:do|finish|complete)\s+/i, ' ');
  if (ctx.type === 'expected') s = s.replace(/^\s*(?:expecting|expected)\s+/i, ' ');
  if (ctx.type === 'budget') s = s.replace(/^\s*(?:don'?t (?:want to )?spend more than|no spend pass|limit|cap)\s+/i, ' ');
  // "saved/put aside … for fees" -> the purpose; titled Savings for Fees below.
  let savingsPurpose = false;
  if (ctx.category === 'savings') {
    const stripped = s.replace(/^\s*(?:saved|save up|save|put aside|set aside|kept aside|putting aside)\s+(?:for\s+)?/i, ' ');
    savingsPurpose = stripped !== s;
    s = stripped;
  }
  s = s.replace(/\bwork out\b/gi, 'workout');
  // Articles/possessives add nothing to a title ("submit my application").
  s = s.replace(/\b(?:the|a|an|my|our)\s+/gi, ' ');
  s = s.replace(/\s+/g, ' ').trim().replace(/^[\s:,-]+|[\s:,-]+$/g, '');
  // Dangling connectors left by stripping ("budget for", "on food").
  s = s.replace(/^(?:on|for|to|at|in)\s+/i, '').replace(/\s+(?:on|for|to|at|in|by)$/i, '').trim();
  if (ctx.courseCode) s = s.split(COURSE_TOKEN).join(ctx.courseCode);
  let title = titleCaseWords(s);
  // Generic leftovers get the honest noun for their type.
  const generic: Partial<Record<DumpItemType, string>> = {
    expense: ctx.category ? titleCaseWords(ctx.category) : 'Expense',
    income: 'Income',
    goal: ctx.category === 'savings' ? 'Savings' : 'Goal',
    bill: ctx.wealthCategory && ctx.wealthCategory !== 'Other' ? `${ctx.wealthCategory} Bill` : 'Bill',
    budget: ctx.wealthCategory && ctx.wealthCategory !== 'Other' ? `${ctx.wealthCategory} Budget` : 'Budget',
    expected: 'Expected Money',
    debt: 'Debt',
  };
  if (!title || /^(?:saved|save|spent|paid|bought|received|credited|earned|expecting|owe|owes)$/i.test(title)) {
    title = generic[ctx.type] ?? title;
  }
  if (ctx.type === 'goal' && ctx.category === 'savings' && savingsPurpose && title && !/^savings\b/i.test(title)) {
    title = `Savings for ${title}`;
  }
  if (ctx.type === 'budget' && !/\b(?:budget|limit)\b/i.test(title)) title = `${title} Budget`;
  if (ctx.type === 'expected' && /^from\b/i.test(title)) title = `Money ${title.charAt(0).toLowerCase()}${title.slice(1)}`;
  // Concise: cap words, never mid-word. Raw text is preserved elsewhere.
  const words = title.split(/\s+/).filter(Boolean);
  const cap = ctx.type === 'note' ? 10 : 8;
  if (words.length > cap) title = words.slice(0, cap).join(' ');
  if (!title) title = titleCaseWords(segment.replace(/\s+/g, ' ').trim().slice(0, 80));
  return title.slice(0, 120);
}

const WEALTH_CATEGORIES: Array<[RegExp, string]> = [
  [/\b(food|feeding|lunch|dinner|breakfast|groceries|canteen|chop)\b/i, 'Food'],
  [/\b(transport|fare|cab|taxi|keke|okada|bus|uber|bolt|fuel)\b/i, 'Transport'],
  [/\b(rent|hostel|accommodation|housing)\b/i, 'Housing'],
  [/\b(nepa|electricity|light bill|water|internet|wifi|data|airtime|recharge|utilities)\b/i, 'Utilities'],
  [/\b(netflix|spotify|subscription|dstv|gotv|prime|youtube premium)\b/i, 'Subscriptions'],
  [/\b(school fees?|tuition|handout|printing|photocopy|textbook|education|departmental dues)\b/i, 'Education'],
  [/\b(health|hospital|pharmacy|drugs?|clinic)\b/i, 'Health'],
  [/\b(family|mum|dad|mummy|daddy|home)\b/i, 'Family'],
  [/\b(shopping|clothes|shoes)\b/i, 'Shopping'],
  [/\b(entertainment|movies?|games?|outing)\b/i, 'Entertainment'],
  [/\b(church|tithe|offering|giving|charity)\b/i, 'Giving'],
  [/\b(debt|loan|owe|owes|borrowed|lent)\b/i, 'Debt'],
  [/\b(savings?|ajo|esusu)\b/i, 'Savings'],
];
export function extractWealthCategory(segment: string): string {
  return WEALTH_CATEGORIES.find(([re]) => re.test(segment))?.[1] ?? 'Other';
}

const PERSON_STOP = new Set(['the','a','an','my','me','him','her','them','money','amount','today','tomorrow','next','week','month','for','from','to','back','about','around','roughly','some','cash','loan','debt']);
export function extractCounterparty(segment: string): string | null {
  const patterns = [
    /\b([A-Za-z]+(?: [A-Za-z]+)?) owes me\b/i,
    /\bi owe (?:my )?([A-Za-z]+(?: [A-Za-z]+)?)/i,
    /\bborrow(?:ed)?\b[^.]*?\bfrom (?:my )?([A-Za-z]+(?: [A-Za-z]+)?)/i,
    /\b(?:lent|lend|loaned) (?:my )?([A-Za-z]+(?: [A-Za-z]+)?)/i,
    /\bloan (?:from|to) (?:my )?([A-Za-z]+(?: [A-Za-z]+)?)/i,
  ];
  for (const re of patterns) {
    const m = segment.match(re);
    if (!m) continue;
    const words = m[1].trim().split(/\s+/).filter((w) => !PERSON_STOP.has(w.toLowerCase()) && !/^\d/.test(w));
    if (words.length) return words.slice(0, 2).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  }
  return null;
}

export function classifySegment(segment: string, now: Date = new Date()): DumpProposal {
  const reasons: string[] = [];
  const money = extractMoney(segment);
  const amount = money?.amount ?? null;
  const courseCode = extractCourseCode(segment);
  const extracted = extractDate(segment, now);
  const frequency = extractFrequency(segment);
  const weekday = extractWeekday(segment);
  // "every Monday" is a recurring weekday, not a one-off date/deadline.
  const date = weekday != null ? null : extracted.date;
  const certainty: DateCertainty = weekday != null ? 'unknown' : extracted.certainty;
  const dateReason = weekday != null
    ? 'repeats on a named weekday — no one-off date invented'
    : extracted.reason;
  // Repeated intention (daily/weekly) with no money attached is a habit
  // goal; one-off errand verbs stay tasks even when repeated.
  const habitGoal = amount == null
    && (frequency === 'daily' || frequency === 'weekly')
    && (HABIT_INTENT.test(segment) || HABIT_VERB_DAILY.test(segment))
    && !/\b(buy|pay|spend|send|call|submit|download|finish|assignment|homework|test|exam)\b/i.test(segment);
  let category = CATEGORIES.find(([re]) => re.test(segment))?.[1] ?? null;
  if (category === 'savings' && !SAVINGS.test(segment)) category = null;
  if (money) reasons.push(money.reason);
  const dur = segment.match(/\b(\d+(?:\.\d+)?)\s*h\b/i);
  if (dur && !/hundred/i.test(segment)) reasons.push(`${dur[1]}h read as ${dur[1]} hours, not money`);
  if (category) reasons.push(`category: ${category}`);
  if (courseCode) reasons.push(`course: ${courseCode}`);
  if (dateReason) reasons.push(dateReason);
  if (!date && weekday == null) reasons.push('no date stated — kept tentative, not invented');
  const counterparty = extractCounterparty(segment);
  const debtKind: DumpProposal['debtKind'] = DEBT_OWED.test(segment) ? 'receivable' : DEBT_OWE.test(segment) ? 'liability' : null;
  const direction: DumpProposal['direction'] = /\b(will pay|expecting to pay|fees? (?:is )?coming|pay .{0,30}(?:next|end of)|spend)\b/i.test(segment) ? 'expense' : 'income';
  const wealthCategory = extractWealthCategory(segment);
  if (frequency) reasons.push(`repeats: ${frequency}`);
  let type: DumpItemType = 'note';
  let confidence = 0.4;
  if (NOTE_PREFIX.test(segment)) {
    type = 'note'; confidence = 0.85;
    reasons.push('you marked it as a note');
  } else if (NOTE_SLANG.test(segment) && amount == null) {
    type = 'note'; confidence = 0.7;
    reasons.push(/\baza\b/i.test(segment) ? 'aza = account details, filed as note'
      : /\bbilling\b/i.test(segment) ? 'billing = someone asking for money, filed as note'
      : 'sapa/broke = money is tight, filed as note');
  } else if (SAVINGS.test(segment) && !WITHDREW_SAVINGS.test(segment)) {
    type = 'goal'; confidence = amount != null ? 0.9 : 0.75;
    reasons.push('savings kept aside — goal contribution, not spending');
  } else if (BUDGET.test(segment) && (amount != null || /\b(limit|cap|budget)\b/i.test(segment))) {
    type = 'budget'; confidence = amount != null ? 0.9 : 0.65;
    reasons.push(`monthly budget limit (${wealthCategory}) — a cap, not spending yet`);
  } else if (BILL_WORD.test(segment) && (frequency != null || BILL_FUTURE.test(segment)) && !(EXPECTED.test(segment) && !frequency) && !/\b(paid|spent|bought)\b/i.test(segment)) {
    type = 'bill'; confidence = amount != null ? 0.9 : 0.65;
    reasons.push(`recurring bill (${wealthCategory}${frequency ? `, ${frequency}` : ''}) — counts against safe-to-spend when due`);
  } else if (EXPECTED.test(segment) && !EXPECTED_DONE.test(segment) && (amount != null || /\b(money|allowance|salary|payment|transfer|alert|fees|send|pay)\b/i.test(segment))) {
    type = 'expected'; confidence = amount != null ? 0.85 : 0.6;
    reasons.push(direction === 'income' ? 'money expected in — not landed yet' : 'money expected out — not paid yet');
  } else if (debtKind && !/\b(repaid|repay|paid back)\b/i.test(segment)) {
    type = 'debt'; confidence = amount != null && counterparty ? 0.9 : amount != null ? 0.7 : 0.6;
    reasons.push(debtKind === 'liability'
      ? `you owe${counterparty ? ` ${counterparty}` : ' someone'} — tracked as a debt to repay`
      : `${counterparty ?? 'Someone'} owes you — tracked as money to collect`);
    if (!counterparty) reasons.push('who is it with? add the name on the card');
  } else if (/\b(repaid|repay|debt repayment)\b/i.test(segment)) {
    type = 'expense'; confidence = amount != null ? 0.9 : 0.7;
    reasons.push('repaid a debt — money out');
  } else if (WITHDREW_SAVINGS.test(segment) || /\b(refunded|refund|paid me back|returned the|don return my)\b/i.test(segment)) {
    type = 'income'; confidence = amount != null ? 0.9 : 0.7;
    reasons.push(WITHDREW_SAVINGS.test(segment) ? 'withdrew from savings — money back in hand'
      : /refund/i.test(segment) ? 'refund — money returned to you'
      : 'loan repaid to you — money coming in');
  } else if (PAID_BACK.test(segment)) {
    type = 'expense'; confidence = amount != null ? 0.9 : 0.7;
    reasons.push('paid back a debt — money out');
  } else if (INCOME.test(segment)) {
    type = 'income'; confidence = amount != null ? 0.9 : 0.7; reasons.push('money coming in wording');
  } else if (EXPENSE_WORDS.test(segment) && (amount != null || PAST_SPEND.test(segment) || /\bcost\b/i.test(segment))) {
    type = 'expense'; confidence = amount != null ? 0.9 : 0.65;
    reasons.push(amount != null ? 'spending wording with amount' : 'spending wording, no amount found — add it when confirming');
  } else if (ASSIGNMENT.test(segment)) {
    type = 'assignment'; confidence = courseCode || date ? 0.85 : 0.65; reasons.push('school deadline wording');
  } else if (habitGoal) {
    type = 'goal'; confidence = 0.85;
    reasons.push(`${frequency} habit you want — filed as a goal, frequency kept`);
  } else if (GOAL.test(segment)) {
    type = 'goal'; confidence = 0.75; reasons.push('goal wording');
  } else if (TASK.test(segment)) {
    type = 'task'; confidence = date ? 0.85 : 0.65; reasons.push(date ? 'action wording with date' : 'action wording, no date found');
  } else if (amount != null) {
    type = 'expense'; confidence = 0.55; reasons.push('amount found but direction unclear — check me');
  } else {
    reasons.push('no strong signal found — filed as note for your eye');
  }
  // Hybrid: strong rule signals win; trained ML decides the rest.
  const low = segment.toLowerCase();
  const strong: DumpItemType | null =
    NOTE_PREFIX.test(segment) ? 'note'
    : SAVINGS.test(low) && !WITHDREW_SAVINGS.test(low) ? 'goal'
    : BUDGET.test(low) && amount != null ? 'budget'
    : BILL_WORD.test(low) && (frequency != null || BILL_FUTURE.test(low)) && !(EXPECTED.test(low) && !frequency) && !/\b(paid|spent|bought)\b/.test(low) ? 'bill'
    : EXPECTED.test(low) && !EXPECTED_DONE.test(low) && (amount != null || /\b(money|allowance|salary|payment|transfer|alert|fees|send|pay)\b/.test(low)) ? 'expected'
    : debtKind && !/\b(repaid|repay|paid back)\b/.test(low) ? 'debt'
    : /\b(repaid|repay|debt repayment)\b/.test(low) ? 'expense'
    : WITHDREW_SAVINGS.test(low) || /\b(refunded|refund|paid me back|returned the|don return my)\b/.test(low) ? 'income'
    : PAID_BACK.test(low) ? 'expense'
    : /\b(credit alert|alert don enter|cashed out|cash out|allowance|salary|credited)\b/.test(low) ? 'income'
    : /\b(assignment|homework|exam|quiz|practical|ca test)\b/.test(low) ? 'assignment'
    : /\b(sapa|aza|billing)\b/.test(low) && !/\b(sent|received|paid|spent)\b/.test(low) ? 'note'
    : habitGoal ? 'goal'
    : /\b(goal|target|aim)\b/.test(low) ? 'goal'
    : null;
  if (strong) {
    if (strong !== type) reasons.push(`strong signal: ${strong}`);
    type = strong; confidence = Math.max(confidence, 0.85);
  } else if (confidence < 0.8) {
    const ml = mlClassify(segment);
    if (ml.confidence >= 0.55) {
      reasons.push(`trained sorter: ${ml.type} (${confidenceLabel(ml.confidence).toLowerCase()})`);
      type = ml.type;
      confidence = Math.max(confidence, Math.min(0.92, ml.confidence));
    }
  }
  // No money, date, course or strong signal: ML alone never earns "Sure"
  // or even "Fairly sure" on a vague phrase.
  if (!strong && amount == null && !date && !courseCode && weekday == null) confidence = Math.min(confidence, 0.5);
  // Missing essentials stay reviewable however strong the wording is.
  if (['bill', 'budget', 'expected', 'debt'].includes(type) && amount == null) confidence = Math.min(confidence, 0.65);
  if (type === 'debt' && !counterparty) confidence = Math.min(confidence, 0.7);
  if (UNCERTAIN.test(segment)) { confidence -= 0.1; reasons.push('uncertain wording'); }
  confidence = Math.max(0.1, Math.min(0.95, Math.round(confidence * 100) / 100));

  const title = cleanDumpTitle(segment, {
    type,
    amount,
    courseCode,
    category,
    wealthCategory: ['bill', 'budget', 'expected'].includes(type) ? wealthCategory : null,
  });
  if (title.toLowerCase() !== segment.replace(/\s+/g, ' ').trim().toLowerCase()) {
    reasons.push(`clean title: "${title}" (your words kept as the raw dump)`);
  }
  return {
    raw: segment,
    type,
    title,
    amount,
    currency: money?.currency ?? null,
    amountApproximate: money?.approximate ?? false,
    category,
    courseCode,
    date,
    dateCertainty: certainty,
    confidence,
    confidenceLabel: confidenceLabel(confidence),
    needsReview: confidence < 0.8,
    reasons,
    frequency,
    weekday,
    counterparty: type === 'debt' ? counterparty : null,
    debtKind: type === 'debt' ? debtKind : null,
    direction: type === 'expected' ? direction : null,
    wealthCategory: ['bill', 'budget', 'expected'].includes(type) ? wealthCategory : null,
  };
}

export function sortDump(text: string, now: Date = new Date()): DumpProposal[] {
  return splitDump(text).map((segment) => classifySegment(segment, now));
}
