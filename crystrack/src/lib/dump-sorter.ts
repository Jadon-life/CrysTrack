// Dump brain: rules-first sorter with a local Naive Bayes fallback. No network.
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

interface DebtRelation {
  event: 'debt_existing' | 'borrow' | 'lend' | 'liability_repayment' | 'receivable_repayment';
  actor: string | null;
  recipient: string | null;
  cashMovement: 'none' | 'in' | 'out';
}

export interface DumpProposal {
  /** Semantic evidence only. The owner still chooses the movement when filing. */
  relation?: DebtRelation;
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
  /** One clear question when CrysTrack must ask instead of defaulting. */
  question: string | null;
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
  /** Venue named in the dump (RM 257, DLI hall…); null when not stated. */
  venue: string | null;
  /** Duration in hours when stated ("read 4h"); never read as money. */
  durationHours: number | null;
}

/** One user correction: what CrysTrack proposed vs what Emmanuel filed.
 * Stored per-user (dump_corrections) and fed back into sortDump so a
 * similar-fashion dump adapts immediately, before any retraining. */
export interface DumpCorrection {
  rawSegment: string;
  proposedType: DumpItemType;
  correctedType: DumpItemType;
  proposed?: Record<string, unknown> | null;
  corrected?: {
    title?: string | null; amount?: number | null; category?: string | null;
    courseCode?: string | null; frequency?: DumpFrequency | null; weekday?: number | null;
    counterparty?: string | null; debtKind?: 'liability' | 'receivable' | null;
    direction?: 'income' | 'expense' | null; wealthCategory?: string | null;
  } | null;
  createdAt?: string | null;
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
const TASK = /\b(save|download|upload|read|study|revise|practice|call|email|print|remind|finish|write|prepare|attend|go to|buy|fix|send|check|learn|submit|apply|i (?:want|need|have) to|must)\b/i;
// Savings is money kept aside toward a target: goal + category savings.
// Never expense (still his money), never income (would double-count).
const SAVINGS = /\b(put aside|kept aside|set aside|invested|deposited|contributed|ajo|esusu|thrift|savings)\b|\b(saved|save|putting)\b[^.]*?(?:\d|hundred|aside|away|up for|towards?|for)/i;
const WITHDREW_SAVINGS = /\b(withdrew|withdraw|took\b[^.]*\bfrom (?:my )?savings|from my savings)\b/i;
const PAID_BACK = /\bpaid back\b/i;
const NOTE_SLANG = /\b(sapa|broke|aza|billing)\b|\bno get money\b|\blecturer no show\b|\bclass (?:was )?cancelled\b|\bno hold\b|\blight no dey\b|\bwater no dey\b/i;
// Wealth planning types (2026-12-13 sprint). Bill = recurring/future
// obligation (paid already = expense). Budget = a limit, not spending.
// Expected = money that has not landed/left yet. Debt = an open balance
// with a person (repaid/refunded stay plain money-out/in).
const BUDGET = /\b(budget|spending limit|limit (?:my|the|on|\w+ spending)|cap (?:my|the|\w+ at)|don'?t (?:want to )?spend more than|no spend pass)\b/i;
const BILL_WORD = /\b(bill|subscription|rent|renew(?:s|al)?|nepa|electricity|internet|wifi|hostel fees?|school fees?)\b/i;
const BILL_FUTURE = /\b(every|per|monthly|weekly|yearly|annually|quarterly|due|renew|next|will|coming|pay)\b/i;
const EXPECTED = /\b(expecting|expected|will (?:send|receive|get|pay|land|come|drop|credit)|coming (?:in|next|end|on)|money (?:is )?coming|allowance (?:is )?coming|salary (?:is )?coming|end of (?:the )?month|month ?end|suppose (?:to )?(?:send|pay|receive|land)|dey come|go (?:land|enter|send|drop)|fit (?:land|enter))\b/i;
const EXPECTED_DONE = /\b(received|credited|landed|don enter|don land|already (?:sent|paid|received))\b/i;
const DEBT_OWE = /\b(i owe|owe (?:my|him|her|them|\d)|^owe\b|borrowed|borrow|loan from|took a loan)\b|\bgave me\b[^.]*\bpay (?:him|her|them) back\b|\bcollected\b[^.]*\bfrom\b[^.]*\b(?:pay (?:(?:him|her|them) )?back|repay|return it)\b/i;
// Bare money-in from a person is genuinely ambiguous (Emmanuel's decision
// 2026-12-16): "I collected 3k from Faith" must ALWAYS ask — never default
// to debt or income — unless context settles it (pay back = debt; gift /
// allowance / repayment to him = income) or a prior personal correction
// for a similar-fashion dump already settled the pattern.
const MONEY_IN_FROM_PERSON = /\bcollect(?:ed|s|ing)?\b[^.]*\bfrom\b|\b(?:gave|give) me\b/i;
const MONEY_IN_SETTLED = /\b(borrow\w*|loan|owe\w*|pay (?:(?:him|her|them) )?back|repay|return it|gift|allowance|salary|refund\w*|repaid me|paid me back|my money back|collected back|back from)\b/i;
const REPAYMENT_TO_ME = /\b(repaid me|paid me back|returned my|don return my|collected (?:my )?[^.]*\bback from)\b/i;
const DEBT_OWED = /\b(owes me|lent|lend|loaned|loan to)\b/i;
const UNCERTAIN = /\b(maybe|might|not sure|impromptu|anytime|unknown|probably|i think|dem say|they said)\b/i;
// A stated intention repeated daily/weekly is a habit goal, not a one-off
// task: "I want to workout daily" -> Goal "Workout", frequency daily.
const HABIT_INTENT = /\b(i (?:want|need|aim|plan) to|aim to|goal|target|plan to)\b/i;
const HABIT_VERB_DAILY = /\b(work ?out|exercise|pray|meditate|run|jog|read|study|revise|practice|train)\b[^.]*\b(daily|every ?day|each day|every morning|every night|every evening)\b/i;
// Emmanuel's decision 2026-12-16: "read MTH 101 every Monday" is an
// every-Monday recurring TASK, not a goal. A named-weekday schedule is a
// task; a stated daily habit intention ("I want to workout daily") stays
// a goal. Explicit goal/aim wording still wins.
const EXPLICIT_GOAL = /\b(goal|target|aim to|my aim)\b/i;
const STUDY_VERB = /\b(read|study|revise|practice)\b/i;
const RECURRING_TASK_VERB = /\b(read|study|revise|practice|attend|call|train|exercise|work ?out|run|jog|pray|meditate|write|prepare|check|learn|go to)\b/i;
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const NOTE_PREFIX = /^\s*(?:please\s+)?(?:note\b|remember that\b)/i;

const SPENDING_PLAN = /^(?:i(?: am|['’]m)? )?(?:(?:plan|intend|planning|going) to|will|must) spend\b/i;
// Scope qualifiers to the financial verb. A later "not transport" or
// "so I could study" does not negate a payment already made.
function financialContext(segment: string, hasAmount: boolean, futureDate: boolean) {
  if (NOTE_PREFIX.test(segment) || BUDGET.test(segment)) return null;
  const text = segment.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ');
  const verb = /\b(?:pay|paid|spend|spent|buy|bought|received?|credit(?:ed)?|land(?:ed)?|send|sent|saved?|borrow(?:ed)?|lend|lent|repay|repaid|withdraw|withdrew|get)\b/.exec(text);
  if (!verb || (!hasAmount && !/^(?:pay|paid|spend|spent|buy|bought)$/.test(verb[0]))) return null;
  const before = text.slice(0, verb.index);
  if (/^(?:what )?if\b/.test(before)
    || (/^(?:pay|spend|buy|get|receive)$/.test(verb[0]) && /\b(?:if|unless)\b/.test(text))
    || (verb[0] === 'spend' && /\b(?:(?:want|hope|aim|need|have) to|should) $/.test(before))
    || /\b(?:not|never|no|\w+n't|might|may|would|could|should have) (?:have |been |yet |actually )*$/.test(before)) return 'review';
  if (!hasAmount) return null;
  if (SPENDING_PLAN.test(text)) return 'plan';
  if (futureDate && /^(?:please )?pay\b/.test(text)) return 'prompt';
  return null;
}

// Money context gates shorthand. The h suffix is ALWAYS duration
// ("4h" = 4 hours, never money); only the hundred word means money.
const MONEY_CONTEXT = /\b(spent|spend|paid|pay|bought|cost|fare|cab|taxi|keke|okada|bus|uber|bolt|transport|printed|printing|photocopy|recharge|airtime|data|food|lunch|sent|received|allowance|salary|saved|borrowed|lent|repaid|refunded|withdrew|ajo|esusu|about|around|roughly|for|bill|budget|owe|owes|expecting|expected|limit|cap|rent|subscription|fees|handout|manual|money)\b/i;

// Correct a small set of familiar action typos only where the action belongs.
// Names, entities and the original capture never pass through a spellchecker.
// "aid" is a valid word: accept the missing p only with a purchase amount and
// a familiar purchase purpose, never in "financial aid" or "aid the students".
function readObviousActionTypo(raw: string) {
  const match = /^(\s*(?:i\s+)?(?:(?:just|already|never|not|did(?: not|n['’]t)|have(?: not|n['’]t)|had(?: not|n['’]t))\s+)?)(aid|padi|piad|paidd|spnet|sepnt|recieved|receieved|borowed)\b/i.exec(raw);
  if (!match || NOTE_PREFIX.test(raw) || SPEECH.test(raw)) return { reading: raw, reason: null };
  const typo = match[2].toLowerCase();
  const tail = raw.slice(match[0].length);
  // A name before a real verb ("Padi sent me ...") is not an action typo.
  if (!/^\s+(?:(?:about|around|roughly)\s+)?(?:[₦$£€]\s*)?\d/.test(tail)) return { reading: raw, reason: null };
  if (typo === 'aid' && !/^\s+(?:[₦$£€]\s*)?\d[\d,]*(?:\.\d+)?\s*(?:k|naira|dollars?|usd|ngn)?\s+(?:for|on)\s+(?:data|airtime|lunch|food|dinner|breakfast|transport|printing|groceries|fuel)\b/i.test(tail))
    return { reading: raw, reason: null };
  const replacements: Record<string, string> = { aid: 'paid', padi: 'paid', piad: 'paid', paidd: 'paid', spnet: 'spent', sepnt: 'spent', recieved: 'received', receieved: 'received', borowed: 'borrowed' };
  const word = replacements[typo];
  const reading = match[1] + word + tail;
  if (!extractMoney(reading)) return { reading: raw, reason: null };
  return { reading, reason: `Read "${match[2]}" as "${word}" from the context; your original words are kept.` };
}

const CATEGORIES: Array<[RegExp, string]> = [
  [/\b(saved|save|put aside|kept aside|set aside|invested|deposited|contributed|ajo|esusu|thrift|savings)\b/i, 'savings'],
  [/\b(cab|taxi|keke|okada|bus|uber|bolt|transport|fare|fuel)\b/i, 'transport'],
  [/\b(printed|printing|photocopy|photocopied|handout)\b/i, 'printing'],
  [/\b(data|airtime|recharge)\b/i, 'data/airtime'],
  [/\b(food|feeding|lunch|dinner|breakfast|groceries)\b/i, 'food'],
];

type Clause = {
  sequential: boolean;
  raw: string;
  other: boolean;
  recipient: boolean;
  conditional: boolean;
  unrealised: boolean;
  planned: boolean;
  expense: boolean;
  elliptical: boolean;
  spendingCurrency: Currency | null;
};

// A small predicate lexicon, shared by boundary detection and scope resolution.
// Arguments (amount, person, course, date) are never part of the carried state.
const PREDICATE = /\b(?:spend|spent|pay|paid|buy|bought|print|printed|photocopied|receive|received|save|saved|borrow|borrowed|lend|lent|loaned|owe|owes|collect|collected|send|sent|gave|give|repay|repaid|withdraw|withdrew|earned|transferred|deposited|invested|returned|read|study|revise|practice|call|email|download|upload|submit|finish|write|attend|said|says|wrote|told|reported)\b/i;
const SPEECH = /\b(?:said|says|wrote|told|reported)\b|["“‘]|(?:^|\s)'(?=\w)/i;
const MODAL = /\b(?:might|could|would|may|maybe|probably|never|not|no|\w+n['’]t|wanted|planned|intended)\b/i;
const COMPLETED = /^(?:spent|paid|bought|printed|photocopied|received|saved|borrowed|lent|loaned|collected|sent|gave|repaid|withdrew|earned|transferred|deposited|invested|returned)$/;
const REPAYMENT_TAIL = /^(?:i\s+)?(?:will\s+)?(?:pay\s+(?:(?:him|her|them)\s+)?back|repay|return\s+it)\b/i;

function clauseHead(raw: string) {
  const action = PREDICATE.exec(raw);
  const verb = action?.[0].toLowerCase() ?? '';
  const prefix = action ? raw.slice(0, action.index).trim() : '';
  const academic = /^(?:[a-z]{2,4}[ -]?\d{3}\s+)?(?:test|exam|quiz|assignment|homework|practical)\b/i.test(raw);
  // Remove discourse markers and auxiliaries before looking for a subject.
  // An implicit subject differs from an explicit owner or possessive goal.
  const subject = prefix.toLowerCase().split(/\s+/).filter(word =>
    !/^(?:abeg|please|kindly|today|yesterday|tomorrow|then|if|unless|already|just|also|still|will|have|has|had|did|do|must|should|can|need|want|plan|going|to)$/.test(word)
    && !MODAL.test(word)).join(' ');
  const self = /^(?:i\b|my (?:goal|target|aim)\b)/.test(subject);
  const other = !self && !academic && !/^(?:allowance|salary|payment|money|remind|note|budget|goal|target|aim|make i)\b/.test(subject)
    && (/^(?:she|he|they|we|you|my \w+|mum|dad|mummy|daddy)\b/.test(subject)
      || (/^[a-z]+(?: [a-z]+)?$/.test(subject) && (COMPLETED.test(verb) || verb === 'owes')));
  const independent = academic || SPEECH.test(raw) || Boolean(verb && (!subject || self || other));
  return { verb, prefix, self, other, academic, independent };
}

function decomposeDump(text: string): Clause[] {
  // Full stop separates items like comma/semicolon/newline ("saved 5k
  // today. PHY test next week. printed 2300." = 3 items), but protected
  // dots must not split: decimals (1.5k, ₦2,000.50), abbreviations
  // (e.g. i.e. etc. Dr. approx.), initials (A. Bello), domains/files
  // (unilag.edu.ng, notes.pdf). Protect, split, restore.
  const DOT = '\u0001';
  const COMMA = '\u0003';
  const protectedText = text
    .replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, COMMA)
    .replace(/(\d)\.(\d)/g, `$1${DOT}$2`)
    .replace(/\b(?:[a-z]\.){2,}/gi, (m) => m.replace(/\./g, DOT))
    .replace(
      /\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|approx|appt|dept|fig|no)\./gi,
      (m) => m.replace(/\./g, DOT),
    )
    .replace(/\b([A-Z])\.(?=\s+[A-Z])/g, `$1${DOT}`)
    .replace(
      /\b(?:[\w-]+\.)+(?:com|ng|org|net|edu|gov|io|uk|pdf|docx?|xlsx?|pptx?|jpe?g|png|html?)\b/gi,
      (m) => m.replace(/\./g, DOT),
    );
  // Scan quoted material as one span, including internal conjunctions and
  // punctuation. Apostrophes inside contractions are not quote delimiters.
  const boundaries = /"[^"]*(?:"|$)|“[^”]*(?:”|$)|‘(?:[^’]|’(?=\w))*(?:’|$)|(?<!\w)'(?:[^']|'(?=\w))*(?:'|$)|([\n;,.]+|\b(?:and then|and also|and|then|also|plus|but|while|whereas)\b)/gi;
  const pieces: { join: string; start: number; end: number }[] = [];
  let start = 0, join = '';
  for (const match of protectedText.matchAll(boundaries)) {
    if (!match[1]) continue;
    const raw = text.slice(start, match.index).trim();
    if (raw) pieces.push({ join, start, end: match.index });
    if (raw || !/[;\n.]/.test(join)) join = match[1].toLowerCase();
    start = match.index + match[0].length;
  }
  if (text.slice(start).trim()) pieces.push({ join, start, end: text.length });

  const clauses: Clause[] = [];
  let sourceStart = 0;
  for (const { join, start, end } of pieces) {
    const raw = text.slice(start, end).trim();
    const prev = /[;\n.]/.test(join) ? undefined : clauses.at(-1);
    const comma = join.startsWith(',');
    const reading = readObviousActionTypo(raw).reading;
    const head = clauseHead(reading);
    const elliptical = Boolean(prev?.expense && /^(?:and|plus|also|and also)$/.test(join)
      && /^(?:[₦$£€]\s*)?\d[\d,.]*\s*(?:k|naira|dollars?|pounds?|euros?)?\s+(?:for|on)\b/i.test(raw));
    if (prev) {
      // Keep dependent complements, object lists and ellipsis of a failed
      // auxiliary ("but couldn't") attached to their governing predicate.
      const tail = (REPAYMENT_TAIL.test(raw) && !extractMoney(raw))
        || (comma && SPEECH.test(raw) && /\b(?:said|wrote|reported)$/i.test(prev.raw))
        || /^(?:date\s+)?(?:not sure|never sure|not confirmed|unknown|impromptu|tentative)\b/i.test(raw)
        || /^for\s+\d+(?:\.\d+)?h$/i.test(raw)
        || (/^(?:\d+(?:\.\d+)?\s*(?:k|hundred|naira|dollars?|pounds?|euros?)?|about\s+\d[\d,]*)$/i.test(raw)
          && MONEY_CONTEXT.test(prev.raw) && !extractMoney(prev.raw))
        || (SPENDING_PLAN.test(prev.raw) && /^(?:i )?(?:haven['’]t|have not) (?:bought|paid for) it(?: yet)?$/i.test(raw));
      if (tail || (!comma && (NOTE_PREFIX.test(prev.raw) || (!head.independent && !elliptical)))) {
        prev.raw = text.slice(sourceStart, end).trim();
        if (join === 'but' && /^(?:i )?(?:\w+n['’]t|could not|did not|failed to)(?:\s+do it)?$/i.test(raw)) prev.unrealised = true;
        continue;
      }
    }
    sourceStart = start;
    // An overt subject resets ownership. An omitted subject can inherit
    // it. A conditional antecedent governs its consequent even with "I".
    const reported = SPEECH.test(raw);
    const sharedSubject = !head.self && !head.academic && (!comma || COMPLETED.test(head.verb));
    const other = reported || head.other || Boolean(prev?.other && sharedSubject);
    // A third-person verb can describe the owner's receipt. Keep the
    // actor for the next conjunct even when this transfer is to the owner.
    const recipient = !reported && (/\b(?:(?:gave|give|sent|send|repaid|owes) me|paid me back)\b/i.test(raw)
      || /^(?:mum|dad|mummy|daddy) (?:sent|will send)\s+(?=[₦$£€\d])/i.test(raw));
    const conditional = /^(?:what )?(?:if|unless)\b/i.test(raw)
      || Boolean(prev?.conditional && join !== 'but' && join !== 'whereas');
    // Bare coordinated verbs can share a modal. A new subject, assessment
    // or independently inflected past verb closes its scope.
    const planned = /\b(?:will|must|should|(?:plan|intend|want|need|going) to)\b/i.test(head.prefix);
    const unrealised = MODAL.test(head.prefix)
      || Boolean((prev?.unrealised || prev?.planned) && !head.self && !head.other
        && !head.academic && !COMPLETED.test(head.verb));
    const expense = !recipient && (elliptical || /^(?:paid|spent|bought)$/.test(head.verb));
    // A unit may be shared within one coordinated spending phrase. Each
    // amount still comes from its own clause; a new explicit unit wins.
    const spendingCurrency = expense && EXPLICIT_CURRENCY.test(reading) ? extractMoney(reading)?.currency ?? null
      : elliptical ? prev?.spendingCurrency ?? null : null;
    clauses.push({ sequential: join === 'then' || join === 'and then', raw, other, recipient, conditional, unrealised, planned, expense, elliptical, spendingCurrency });
  }
  return clauses.filter(c => c.raw.length > 1);
}

export function splitDump(text: string): string[] {
  return decomposeDump(text).map(c => c.raw);
}

export interface MoneyHit {
  amount: number;
  currency: Currency;
  approximate: boolean;
  reason: string;
}

const SYMBOLS: Record<string, Currency> = { '₦': 'NGN', $: 'USD', '£': 'GBP', '€': 'EUR' };
const EXPLICIT_CURRENCY = /[₦$£€]|\b(?:naira|dollars?|pounds?|euros?|ngn|usd|gbp|eur)\b/i;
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
  const bare = segment.match(/\b(?:spent|spend|paid|pay|sent|received|bought|printed|photocopied|cost|took|entered|saved|borrowed|lent|repaid|refunded|withdrew|deposited|invested|contributed|owe|owes|budget|bill|expecting|limit|cap|rent|subscription|renews|fees)\b[^0-9]{0,24}?([\d,]{3,}(?:\.\d+)?)\b(?!\s*(?:hours?|minutes?|pages?|words?|questions?|percent|%)\b|[-/]\d)/i)
    || segment.match(/\b(?:about|around|roughly|for)\s+([\d,]{3,}(?:\.\d+)?)\b(?!\s*(?:hours?|minutes?|pages?|words?|questions?|percent|%)\b|[-/]\d)/i)
    || segment.match(/^\s*(?:food|transport|data|airtime|fare|lunch|dinner|breakfast|printing)\s+(?:na\s+)?([\d,]{2,}(?:\.\d+)?)\b(?!\s*(?:hours?|minutes?|pages?|words?)\b|[-/]\d)/i);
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
  // Reject common action/category/room tokens before a bare amount or
  // quantity. Keep real compact codes such as CPE119 and MTH 101.
  const nonCourses = new Set(['THE','AND','FOR','WITH','CAB','PAID','PAY','FOOD','DATA','FARE','COST','READ','PAGE','BOOK','BUY','SENT','OWE','RM','ROOM','FROM','CASH','FUEL','BUS','USED','SAVE','LENT','TOOK','NOTE','GOAL']);
  for (const m of segment.matchAll(/\b([A-Za-z]{2,4})[\s-]?(\d{3})\b/g)) {
    const code = m[1].toUpperCase();
    if (!nonCourses.has(code)) return `${code} ${m[2]}`;
  }
  return null;
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}
function addDays(base: Date, days: number): Date {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

const DATE_CHANGE = /\b(?:no be|cancelled|canceled|postponed|moved (?:to|from)|rescheduled|no longer|not on|not today|not tomorrow|not yesterday)\b|\bnot\s+(?:this |next )?(?:\d|\w+day\b)/i;
const MONTHS = 'january february march april may june july august september october november december'.split(' ');
const WEEKDAYS = WEEKDAY_NAMES.map(day => day.toLowerCase());
const DAY_COUNTS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven'];
const COUNT = `(?:\\d{1,3}|${DAY_COUNTS.join('|')})`;
const OFFSET = new RegExp(`\\b(?:((?:${COUNT}|a|the) )?days? (after|before|later)|in (${COUNT}) days?)\\b`, 'g');
const CALENDAR_TERM = new RegExp(String.raw`\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|` +
  String.raw`(?:this|next|last) week|today|tonight|this (?:morning|afternoon|evening|night)|tomorrow|yesterday|last night|` +
  String.raw`(?:this |next |last )?(?:${WEEKDAYS.join('|')})|(?:on the|every|due(?: on)?(?: the)?|by the) \d{1,2}(?:st|nd|rd|th))\b`, 'g');

export function extractDate(
  segment: string,
  now: Date,
  antecedent?: string,
): { date: string | null; certainty: DateCertainty; reason: string | null } {
  const s = segment.toLowerCase().replace(/\s+/g, ' ');
  const open = (reason: string) => ({ date: null, certainty: 'tentative' as const, reason: reason + ' — date left open, not invented' });
  // Domains contain calendar days, never elapsed hours. Intersect each
  // constraint with the bounded domain supplied by a point or an ISO week.
  let domain: string[] | undefined;
  let weekday: number | undefined;
  let inferredCalendarYear: number | undefined;
  const restrict = (days: string[]) => {
    domain = domain ? domain.filter(day => days.includes(day)) : days;
  };
  const weekStart = -((now.getUTCDay() + 6) % 7);
  const week = (n: number) => Array.from({ length: 7 }, (_, i) => isoDay(addDays(now, weekStart + 7 * n + i)));
  function calendar(year: number, month: number, day: number) {
    const d = new Date(Date.UTC(year, month - 1, day));
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return false;
    restrict([isoDay(d)]);
    return true;
  }

  // Only one offset edge is representable. "Later" requires a linked,
  // confirmed antecedent. "Before/after" requires a local reference.
  const offsets = [...s.matchAll(OFFSET)];
  if (/\b(?:within|between)\b.*\bdays?\b|\d\s*(?:-|–|to|or)\s*\d+ days?\b/.test(s)) return open('range of offsets');
  let shift = 0;
  if (offsets.length > 1) return open('multiple date dependencies');
  if (offsets.length) {
    const [phrase, count, op, fromNow] = offsets[0];
    const word = (count ?? fromNow ?? 'one').trim();
    if (!count && /^days? (?:later|before|after)/.test(phrase)
        && !/^day (?:after tomorrow|before yesterday)\b/.test(s.slice(offsets[0].index))) return open('missing offset');
    const n = /^\d+$/.test(word) ? Number(word) : /^(?:the|a)$/.test(word) ? 1 : DAY_COUNTS.indexOf(word);
    if (op === 'later' && !antecedent) return open('missing reference date');
    if (op === 'later' || fromNow) {
      restrict([isoDay(addDays(antecedent && op === 'later' ? new Date(antecedent) : now, n))]);
    } else {
      const reference = s.slice(offsets[0].index! + phrase.length).trim();
      if (!reference || s.slice(0, offsets[0].index).match(CALENDAR_TERM)) return open('unclear reference date');
      shift = op === 'before' ? -n : n;
    }
  }

  for (const match of s.matchAll(CALENDAR_TERM)) {
    const [term] = match;
    const words = term.split(' ');
    const day = WEEKDAYS.indexOf(words.at(-1)!);
    if (day >= 0) {
      if (weekday != null && weekday !== day) return open('conflicting weekdays');
      weekday = day;
      if (words[0] === 'this' || words[0] === 'last') restrict(week(words[0] === 'this' ? 0 : -1));
      // "Next Friday" has two common readings. A separate week or
      // absolute date can disambiguate it, a weekday alone cannot.
    } else if (term.endsWith(' week')) {
      restrict(week(words[0] === 'next' ? 1 : words[0] === 'last' ? -1 : 0));
    } else if (/^\d/.test(term)) {
      const nums = term.split(/[/-]/).map(Number);
      if (nums.length === 2 && /^\d-\d$/.test(term) && MONEY_CONTEXT.test(s)) continue;
      if (nums.length !== 3) return open('missing year');
      const [year, month, date] = term[4] === '-' ? nums : nums.reverse();
      if (year < 1000 || !calendar(year, month, date)) return open('invalid calendar date');
    } else if (/\d/.test(term)) {
      // "due 22nd December" is a complete month/day below, not a lone
      // monthly ordinal such as "due on the 22nd".
      if (new RegExp(`^ (?:of )?(?:${MONTHS.join('|')})\\b`).test(s.slice(match.index! + term.length))) continue;
      if (extractFrequency(s) !== 'monthly') return open('missing month');
      const date = parseInt(words.at(-1)!, 10);
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + Number(date < now.getUTCDate()), 1));
      if (!calendar(month.getUTCFullYear(), month.getUTCMonth() + 1, date)) return open('invalid recurrence date');
    } else {
      const delta = term === 'tomorrow' ? 1 : term === 'yesterday' || term === 'last night' ? -1 : 0;
      restrict([isoDay(addDays(now, delta))]);
    }
  }

  const monthName = new RegExp(`\\b(${MONTHS.join('|')})\\b`, 'g');
  for (const m of s.matchAll(monthName)) {
    const before = s.slice(0, m.index);
    const after = s.slice(m.index! + m[0].length);
    const left = before.match(/\b(\d{1,2})(?:st|nd|rd|th)? (?:of )?$/);
    const right = after.match(/^ (\d{1,2})(?:st|nd|rd|th)?\b/);
    const year = after.slice(right?.[0].length ?? 0).match(/^ (\d{4})\b/);
    if (m[0] === 'may' && !left && !right && !year && !/\b(?:in|by|due) $/.test(before)) continue;
    if (!(left || right)) return open('incomplete calendar date');
    const month = MONTHS.indexOf(m[0]) + 1;
    const date = Number(left?.[1] ?? right?.[1]);
    let inferredYear = now.getUTCFullYear();
    if (!year) {
      // A complete day/month has an ordinary calendar reading. Upcoming
      // work uses its next occurrence; a completed money event uses its
      // latest occurrence. Do not search other years to force weekday fit.
      const completed = /\b(?:paid|spent|bought|received|saved|borrowed|lent|repaid)\b/.test(s);
      const candidate = new Date(Date.UTC(inferredYear, month - 1, date));
      if (completed && isoDay(candidate) > isoDay(now)) inferredYear--;
      else if (!completed && isoDay(candidate) < isoDay(now)) inferredYear++;
      inferredCalendarYear = inferredYear;
    }
    if (!calendar(year ? +year[1] : inferredYear, month, date)) return open('invalid calendar date');
  }

  if (/\b(?:this|next|last) month\b|\bend of (?:the )?month\b|\bmonth ?end\b/.test(s) && !BUDGET.test(s)) return open('month without a day');
  if (/\b(?:days?|weeks?|months?) (?:before|after|later)\b/.test(s) && !offsets.length) return open('unsupported dependency');
  if (weekday != null && domain) domain = domain.filter(d => new Date(d).getUTCDay() === weekday);
  if (!domain && weekday == null && !offsets.length) {
    return { date: null, certainty: UNCERTAIN.test(s) ? 'tentative' : 'unknown', reason: null };
  }
  if (UNCERTAIN.test(s) || DATE_CHANGE.test(s) || /\b(?:unconfirmed|not confirmed|tentative|never sure)\b|\bmay (?!\d|i\b)[a-z]/.test(s))
    return open('uncertain or invalidated date');
  if (/\b(?:before|after|between|until|within|or)\b/.test(s.replace(OFFSET, ''))) return open('range or alternative');
  if (domain?.length !== 1) return open(domain?.length === 0 ? 'contradictory dates' : 'no unique day');
  return { date: isoDay(addDays(new Date(domain[0]), shift)), certainty: 'confirmed', reason: 'date agrees with calendar constraints'
    + (inferredCalendarYear == null ? '' : `; year ${inferredCalendarYear} follows the capture date and action`) };
}

// --- Trained ML classifier (Naive Bayes, ~/workspace/crystrack-ml/train.py,
// 33 rounds, savings family added). Rules keep exact extraction
// (amounts/dates/courses); ML decides type when rules are unsure.
export interface DumpModelWeights {
  classes: DumpItemType[]; alpha: number; classCount: Record<string, number>;
  total: Record<string, number>; vocabSize: number;
  features: Record<string, Record<string, number>>;
}
const ML = modelData as unknown as DumpModelWeights;
export interface SortDumpOptions { model?: DumpModelWeights; timezone?: string }

/** Local calendar day, represented as UTC noon for date-only arithmetic. */
export function dumpCalendarAnchor(now: Date, timezone: string): Date {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const value = (type: string) => Number(parts.find(part => part.type === type)?.value);
  return new Date(Date.UTC(value('year'), value('month') - 1, value('day'), 12));
}

export function resolveDumpTimezone(...candidates: unknown[]): string {
  for (const zone of candidates) {
    if (typeof zone !== 'string' || !zone.trim() || zone.length > 100) continue;
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: zone }).format(0);
      return zone;
    } catch { /* invalid timezone; try the next trusted fallback */ }
  }
  return 'Africa/Lagos';
}
function mlFeatures(segment: string): string[] {
  let s = segment.toLowerCase();
  s = s.replace(/\bgave me\b/g, ' borrowed ').replace(/\bpay (?:him|her|them) back\b/g, ' paidback ');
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
export function mlClassify(segment: string, model: DumpModelWeights = ML): { type: DumpItemType; confidence: number } {
  const ML = model;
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
  s = s.replace(/\b(?:day after tomorrow|yesterday|last night|today|tonight|this night|tomorrow|next week|this week|next month|this month|end of (?:the )?month|month ?end|in \d{1,3} days?)\b/gi, ' ');
  s = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ');
  s = s.replace(/\b(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi, ' ');
  s = s.replace(new RegExp(`\\b(?:on |due |by )?\\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:${MONTHS.join('|')})(?: \\d{4})?\\b`, 'gi'), ' ');
  s = s.replace(new RegExp(`\\b(?:on |due |by )?(?:${MONTHS.join('|')}) \\d{1,2}(?:st|nd|rd|th)?(?: \\d{4})?\\b`, 'gi'), ' ');
  s = s.replace(new RegExp(`\\b(?:${COUNT}) days? later\\b`, 'gi'), ' ');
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

const PERSON_STOP = new Set(['the','a','an','my','me','him','her','them','money','amount','today','tomorrow','yesterday','last','night','morning','evening','next','week','month','for','from','to','back','about','around','roughly','some','cash','loan','debt','guy','person','someone']);
// The predicate determines whether its grammatical subject is the debtor.
// A declaration has no cash recipient. A loan goes to the debtor, a
// repayment goes to the creditor. Never infer a party from correction memory.
function debtFrame(segment: string, scope?: Clause) {
  if (!scope || scope.conditional || scope.unrealised || scope.planned || SPEECH.test(segment)
    || NOTE_PREFIX.test(segment) || MODAL.test(segment) || /\b(?:if|unless|or|and)\b/i.test(segment)) return null;
  const match = /^(?:(.+?)\s+)?\b(owes?|borrowed|lent|loaned|repaid|paid|gave|returned)\b\s+(.+)$/i.exec(segment);
  if (!match) return null;
  const verb = match[2].toLowerCase();
  const declaration = verb.startsWith('owe');
  const repayment = /^(?:repaid|paid|gave|returned)$/.test(verb);
  const tail = match[3];
  if ((verb === 'paid' || verb === 'gave') && !/^(?:[a-z]+\s+)?back\b/i.test(tail)) return null;
  // A relative clause describes the original loan, not this payment.
  const reference = repayment && /\s+(?:out of (?:the )?[^,;]+? i borrowed|of what i lent)\b/i.exec(tail);
  if (verb === 'returned' && !reference) return null;
  const args = reference ? tail.slice(0, reference.index) : tail;
  const statement = segment.slice(0, segment.length - tail.length + args.length);

  function person(span: string) {
    const name = span.trim().replace(/^my\s+/i, '');
    if (/^(?:i|me)$/i.test(name)) return 'self';
    const words = name.split(/\s+/);
    if (words.length > 2 || words.some(w => !/^[a-z]+$/i.test(w) || PERSON_STOP.has(w.toLowerCase())
      || /^(?:he|she|they|we|you|it|self|still|just|already|i|that|this|naira|dollars?)$/i.test(w))) return null;
    return words.map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
  }
  const subject = (match[1] ?? '').replace(/\b(?:still|already|just)$/i, '').trim();
  const actor = subject ? person(subject) : scope.other || verb === 'owes' ? null : 'self';
  if (!actor && !(repayment && /^(?:he|she|they)$/i.test(subject))) return null;
  const marker = verb === 'borrowed' ? /\bfrom\s+/i : /\bto\s+/i;
  const complement = args.split(marker);
  if (complement.length > 2 || (verb === 'borrowed' && complement.length === 1)) return null;
  const object = (complement[1] ?? args).replace(/\bback\b/i, '').trim()
    .split(/(?:[₦$£€\d]|\b(?:today|yesterday|tomorrow|for|on|from|last|next)\b)/i, 1)[0];
  // "returned ... of what I lent" explicitly identifies the creditor.
  const target = verb === 'returned' && !object ? 'self' : person(object);
  if ((actor === 'self') === (target === 'self')) return null;
  const counterparty = actor === 'self' ? target : actor;
  if (!counterparty && !repayment && !(declaration && !object)) return null;

  const actorIsDebtor = verb !== 'lent' && verb !== 'loaned';
  const liability = actorIsDebtor === (actor === 'self');
  const recipient = declaration ? null : (actorIsDebtor !== repayment ? actor : target);
  const relation: DebtRelation = {
    actor, recipient,
    event: declaration ? 'debt_existing' : repayment
      ? (liability ? 'liability_repayment' : 'receivable_repayment')
      : (liability ? 'borrow' : 'lend'),
    cashMovement: declaration ? 'none' : recipient === 'self' ? 'in' : 'out',
  };
  return { statement, relation, counterparty, repayment, kind: liability ? 'liability' : 'receivable' } as const;
}

export function extractCounterparty(segment: string): string | null {
  const patterns = [
    /\b([A-Za-z]+(?: [A-Za-z]+)?) owes me\b/i,
    /\bi owe (?:my )?([A-Za-z]+(?: [A-Za-z]+)?)/i,
    /\bborrow(?:ed)?\b[^.]*?\bfrom (?:my )?([A-Za-z]+(?: [A-Za-z]+)?)/i,
    /\b(?:lent|lend|loaned) (?:my )?([A-Za-z]+(?: [A-Za-z]+)?)/i,
    /\bloan (?:from|to) (?:my )?([A-Za-z]+(?: [A-Za-z]+)?)/i,
    /\b([A-Za-z]+(?: [A-Za-z]+)?) gave me\b/i,
    /\bcollected\b[^.]*?\bfrom (?:my )?([A-Za-z]+(?: [A-Za-z]+)?)/i,
  ];
  for (const re of patterns) {
    const m = segment.match(re);
    if (!m) continue;
    const words = m[1].trim().split(/\s+/).filter((w) => !PERSON_STOP.has(w.toLowerCase()) && !/^\d/.test(w));
    if (words.length) return words.slice(0, 2).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  }
  return null;
}


export function extractVenue(segment: string): string | null {
  const m = segment.match(/\b(RM|Room|LAB|Lab|ELT|LT|DLI)\s*([A-Za-z0-9][A-Za-z0-9/& ]{0,18}?)(?=\s+(?:tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|at|by|before)\b|\s*$)/i)
    || segment.match(/\b(DLI\s+A1\/A2\/B\s+Hall)\b/i);
  if (!m) return null;
  const venue = (m[2] ? `${m[1].toUpperCase()} ${m[2]}` : m[1]).replace(/\s+/g, ' ').trim();
  return venue.length >= 3 ? venue : null;
}

export function extractDurationHours(segment: string): number | null {
  const m = segment.match(/\b(\d+(?:\.\d+)?)\s*h\b(?!undred)/i)
    || segment.match(/\bfor\s+(\d+(?:\.\d+)?)\s*hours?\b/i);
  return m ? Number(m[1]) : null;
}

// --- Personal correction memory -------------------------------------------
// A correction teaches the pattern, not the exact sentence: entities
// (amount/course/date/duration) are normalised away and wording is
// synonym-folded, so "borrowed 2000 from Tunde" -> Debt also adapts
// "I collected 3k from Faith" and "Faith gave me 5k, I will pay her back".
const SYNONYMS: Record<string, string> = {
  collected: 'borrowed', collect: 'borrowed', gave: 'lent-to-me', borrow: 'borrowed',
  lend: 'lent', loaned: 'lent', repaid: 'paidback', repay: 'paidback',
  saved: 'savings', save: 'savings', printed: 'printing', print: 'printing',
  bought: 'spent', buy: 'spent', paid: 'spent', pay: 'spent',
  received: 'income', sent: 'income', credited: 'income',
  test: 'assessment', exam: 'assessment', quiz: 'assessment', ca: 'assessment',
  read: 'study', revise: 'study', study: 'study',
};
const STOP = new Set(['i','me','my','the','a','an','to','for','from','of','on','in','at','it','is','was','will','go','don','na','o','abeg','please','today','tomorrow','yesterday','last','night','morning','evening','tonight','yesterday','this','that','with','and','him','her','them','he','she','they','we','you','your']);
function patternTokens(segment: string): Set<string> {
  let s = segment.toLowerCase();
  s = s.replace(/\bgave me\b/g, ' borrowed ').replace(/\bpay (?:him|her|them) back\b/g, ' paidback ');
  s = s.replace(/[₦$£€]\s*[\d,]+(?:\.\d+)?\s*k?\b/g, ' AMOUNT ');
  s = s.replace(/\b\d+(?:\.\d+)?k\b/g, ' AMOUNT ');
  s = s.replace(/\b\d+(?:\.\d+)?\s*hundred\b/g, ' AMOUNT ');
  s = s.replace(/\b[\d,]{3,}\b/g, ' AMOUNT ');
  s = s.replace(/\b[a-z]{2,4}[\s-]?\d{3}\b/g, ' COURSE ');
  s = s.replace(/\b\d+(?:\.\d+)?h\b/g, ' DURATION ');
  s = s.replace(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|this week|next month)\b/g, ' DAY ');
  const toks = (s.match(/[a-z']+|AMOUNT|COURSE|DURATION|DAY/g) ?? [])
    .map((t) => SYNONYMS[t] ?? t)
    .filter((t) => !STOP.has(t));
  return new Set(toks);
}
function semanticFamilies(segment: string): Set<string> {
  const s = segment.toLowerCase(); const f = new Set<string>();
  if (/\b(borrow\w*|owe\w*|collected|gave me)\b/.test(s) && !/\b(repaid|paid back)\b/.test(s)) f.add('debt-in');
  if (/\b(lent|lend|owes me|loaned)\b/.test(s)) f.add('debt-out');
  if (/\b(repaid|paid back|pay (?:him|her|them) back)\b/.test(s)) f.add('repayment');
  if (/\b(refund|paid me back|returned the)\b/.test(s)) f.add('refund-in');
  if (SAVINGS.test(s)) f.add('savings');
  if (BILL_WORD.test(s)) f.add(/\b(paid|spent)\b/.test(s) ? 'bill-paid' : 'bill-future');
  if (EXPECTED.test(s)) f.add('expected');
  if (BUDGET.test(s)) f.add('budget');
  if (/\b(assignment|homework|test|exam|quiz|practical|ca)\b/.test(s)) f.add('assessment');
  if (/\b(printed|printing|photocopy|handout)\b/.test(s)) f.add('printing');
  if (/\b(transport|fare|keke|okada|cab|bus|bolt|uber)\b/.test(s)) f.add('transport');
  if (/\b(data|airtime|recharge)\b/.test(s)) f.add('data');
  if (/\b(work ?out|exercise|pray|meditate|run|jog)\b/.test(s)) f.add('habit');
  if (/\b(read|study|revise|practice)\b/.test(s)) f.add('study');
  return f;
}
export function correctionSimilarity(segment: string, correction: DumpCorrection): number {
  const a = patternTokens(segment), b = patternTokens(correction.rawSegment);
  const inter = [...a].filter((t) => b.has(t)).length;
  const union = new Set([...a, ...b]).size || 1;
  const jaccard = inter / union;
  const fa = semanticFamilies(segment), fb = semanticFamilies(correction.rawSegment);
  const famShared = [...fa].filter((t) => fb.has(t)).length;
  const famScore = fa.size && fb.size ? famShared / Math.sqrt(fa.size * fb.size) : 0;
  const entity = (t: Set<string>) => ['AMOUNT', 'COURSE', 'DURATION', 'DAY'].filter((e) => t.has(e));
  const ea = entity(a), eb = entity(b);
  const entScore = ea.length || eb.length
    ? ea.filter((e) => eb.includes(e)).length / Math.max(ea.length, eb.length, 1) : 0.5;
  return Math.round((0.5 * jaccard + 0.35 * famScore + 0.15 * entScore) * 1000) / 1000;
}

export function classifySegment(segment: string, now: Date = new Date(), corrections: DumpCorrection[] = [], options: SortDumpOptions = {}): DumpProposal {
  const clauses = decomposeDump(segment);
  return classifyClause(segment, now, corrections, options, clauses.length === 1 ? clauses[0] : undefined);
}

function classifyClause(rawSegment: string, now: Date, corrections: DumpCorrection[], options: SortDumpOptions, scope?: Clause, antecedent?: string): DumpProposal {
  const { reading: segment, reason: typoReason } = readObviousActionTypo(rawSegment);
  const reasons: string[] = typoReason ? [typoReason] : [];
  // Do not let the first match silently win when several values compete
  // for one predicate. Keep the original text for the review question.
  const frame = debtFrame(segment, scope);
  const statement = frame?.statement ?? segment;
  const multiple = !scope || (MONEY_CONTEXT.test(statement) && /\b\d{3,}\s+or\s+\d{3,}\b/i.test(statement))
    || (statement.match(/[₦$£€]\s*\d[\d,.]*k?|\b\d[\d,.]*\s*(?:k|naira|dollars?|pounds?|euros?)\b/gi)?.length ?? 0) > 1;
  // An inherited spending predicate supplies grammar only. Read the amount
  // from this fragment, never from the preceding expense.
  let money = multiple ? null : extractMoney(statement) ?? (frame?.repayment ? extractMoney(`repaid ${statement}`) : null);
  if (!multiple && scope?.elliptical) {
    const leading = /^\s*(\d[\d,]*(?:\.\d+)?)\s+(?:for|on)\b/i.exec(statement);
    if (!money && leading) money = { amount: Number(leading[1].replace(/,/g, '')), currency: 'NGN', approximate: false, reason: `amount: ${leading[1]} under the preceding spending verb` };
    if (money && scope.spendingCurrency && !EXPLICIT_CURRENCY.test(statement)) money = {
      ...money, currency: scope.spendingCurrency,
      reason: `amount: ${money.amount}; ${scope.spendingCurrency} shared by these coordinated spending amounts`,
    };
  }
  const amount = money?.amount ?? null;
  const courseCode = extractCourseCode(statement);
  const anchor = options.timezone ? dumpCalendarAnchor(now, resolveDumpTimezone(options.timezone)) : now;
  const extracted = extractDate(statement, anchor, antecedent);
  const weekday = extractWeekday(segment);
  const dateReview = extracted.certainty === 'tentative' && extracted.reason != null && weekday == null;
  const tentative = ASSIGNMENT.test(segment) && (UNCERTAIN.test(segment) || /\b(?:not confirmed|tba|or)\b/i.test(segment));
  if (frame && !extracted.date && /\b(?:last|previous) (?:term|semester)\b/i.test(statement)) extracted.certainty = 'tentative';
  if (tentative) {
    extracted.date = null;
    extracted.certainty = 'tentative';
    extracted.reason = 'uncertain assessment date — left open, not invented';
  }
  const frequency = extractFrequency(segment);
  // "every Monday" is a recurring weekday, not a one-off date/deadline.
  const date = weekday != null ? null : extracted.date;
  const certainty: DateCertainty = weekday != null ? 'unknown' : extracted.certainty;
  const dateReason = weekday != null
    ? 'repeats on a named weekday — no one-off date invented'
    : extracted.reason;
  // Named-weekday schedule = recurring task ("read MTH 101 every Monday",
  // "practice piano every Saturday"). Course study on a named weekday is a
  // task even with "I want/need to"; other activities need bare schedule
  // wording, so "I want to workout every Monday" stays a habit goal.
  const courseStudy = Boolean(courseCode) && STUDY_VERB.test(segment);
  const recurringTask = amount == null
    && frequency === 'weekly'
    && RECURRING_TASK_VERB.test(segment)
    && !EXPLICIT_GOAL.test(segment)
    && (weekday != null
      ? (!HABIT_INTENT.test(segment) || courseStudy)
      : courseStudy && !HABIT_INTENT.test(segment));
  // Repeated intention (daily/weekly) with no money attached is a habit
  // goal; one-off errand verbs stay tasks even when repeated.
  const habitGoal = !recurringTask && amount == null
    && (frequency === 'daily' || frequency === 'weekly')
    && (HABIT_INTENT.test(segment) || HABIT_VERB_DAILY.test(segment))
    && !/\b(buy|pay|spend|send|call|submit|download|finish|assignment|homework|test|exam)\b/i.test(segment);
  // An intention to save is not money already set aside.
  const plannedSaving = SAVINGS.test(segment) && (
    /^(?:please\s+)?save\b/i.test(segment) ||
    /\b(?:save up|(?:want|need|plan|aim|hope) to save|will save|must save|going to save|goal(?: is to)? save|target(?: is to)? save)\b/i.test(segment)
  );
  // Explicit future errands must not become completed expenses merely
  // because they mention food, a price or the verb "pay".
  const plannedErrand = !PAST_SPEND.test(segment) && !INCOME.test(segment)
    && /\b(?:remind me to|i (?:need|want|have|plan) to|i must|i should|i will|going to)\s+(?:buy|pay|recharge|print|get|pick up)\b/i.test(segment)
    && !BILL_WORD.test(segment) && !BUDGET.test(segment) && !EXPECTED.test(segment) && !ASSIGNMENT.test(segment);
  const attributed = !frame && scope?.other && !scope.recipient && !NOTE_PREFIX.test(segment);
  const disputedParty = (DEBT_OWE.test(segment) || DEBT_OWED.test(segment))
    && /\b(?:from|owe|lent|lend|to) (?:my )?[a-z]+(?: [a-z]+)? (?:or|and) [a-z]+\b/i.test(segment);
  const prospective = scope?.planned && /\b(?:borrow|lend|repay|owe)\b/i.test(segment);
  const repayment = frame?.repayment || /\b(?:repaid|(?:paid|gave|give) (?:[a-z]+ )?back|debt repayment)\b/i.test(segment);
  const withheld = !scope ? 'Separate the actions before confirming.'
    : attributed ? 'Whose action is this? Check the speaker before confirming.'
    : dateReview && DATE_CHANGE.test(statement) ? 'Which existing event changed? Check the original wording before scheduling anything.'
    : multiple ? 'Which amount belongs to this action? Check the original wording before confirming.'
    : disputedParty ? 'Who is this debt with? Check the names before confirming.'
    : prospective || scope.conditional || (scope.unrealised && !BUDGET.test(segment)) ? 'Did this actually happen? Check the intention before confirming.'
    : repayment ? 'Which debt does this repay? Record it against the original debt in Wealth.'
    : null;
  const context = withheld ? 'review' : financialContext(segment, amount != null, !frequency && date != null && date > isoDay(anchor));
  let category = CATEGORIES.find(([re]) => re.test(segment))?.[1] ?? null;
  if (category === 'savings' && (!SAVINGS.test(segment) || plannedSaving)) category = null;
  if (money) reasons.push(money.reason);
  const dur = segment.match(/\b(\d+(?:\.\d+)?)\s*h\b/i);
  if (dur && !/hundred/i.test(segment)) reasons.push(`${dur[1]}h read as ${dur[1]} hours, not money`);
  if (category) reasons.push(`category: ${category}`);
  if (courseCode) reasons.push(`course: ${courseCode}`);
  if (dateReason) reasons.push(dateReason);
  if (!date && weekday == null && !tentative && !dateReview) reasons.push('no date stated — kept tentative, not invented');
  const resolved = frame && !multiple && !disputedParty && (!context || frame.repayment) ? frame : null;
  const counterparty = resolved ? resolved.counterparty : extractCounterparty(segment);
  const debtKind: DumpProposal['debtKind'] = resolved?.kind ?? (DEBT_OWED.test(segment) ? 'receivable' : DEBT_OWE.test(segment) ? 'liability' : null);
  const direction: DumpProposal['direction'] = /\b(will pay|expecting to pay|fees? (?:is )?coming|pay .{0,30}(?:next|end of)|spend)\b|\b(?:school )?fees?\b[^.]*\b(?:dey come|coming|next month|due)\b/i.test(segment) ? 'expense' : 'income';
  const wealthCategory = extractWealthCategory(segment);
  if (frequency) reasons.push(`repeats: ${frequency}`);
  let type: DumpItemType = 'note';
  let confidence = 0.4;
  if (context === 'review') {
    type = 'note';
    reasons.push(withheld ?? 'negated or hypothetical transaction — no confirmed movement');
  } else if (resolved) {
    type = 'debt';
    confidence = 0.9;
    reasons.push(resolved.relation.cashMovement === 'none' ? 'existing balance, no new cash movement'
      : resolved.kind === 'liability' ? 'borrowing, money received' : 'lending, money given');
  } else if (scope?.elliptical) {
    type = 'expense'; confidence = 0.85;
    reasons.push('separate amount and purpose under the preceding spending verb');
  } else if (tentative && !NOTE_PREFIX.test(segment)) {
    type = 'assignment';
  } else if (context) {
    type = 'expected'; confidence = 0.85;
    reasons.push('planned outflow — no payment recorded');
  } else if (NOTE_PREFIX.test(segment)) {
    type = 'note'; confidence = 0.85;
    reasons.push('you marked it as a note');
  } else if (NOTE_SLANG.test(segment) && amount == null) {
    type = 'note'; confidence = 0.7;
    reasons.push(/\baza\b/i.test(segment) ? 'aza = account details, filed as note'
      : /\bbilling\b/i.test(segment) ? 'billing = someone asking for money, filed as note'
      : 'sapa/broke = money is tight, filed as note');
  } else if (plannedSaving) {
    type = 'goal'; confidence = 0.85;
    reasons.push('future savings goal — no money moved yet');
  } else if (plannedErrand) {
    type = 'task'; confidence = 0.85;
    reasons.push('future errand — not an expense already paid');
  } else if (SAVINGS.test(segment) && !WITHDREW_SAVINGS.test(segment)) {
    type = 'goal'; confidence = amount != null ? 0.9 : 0.75;
    reasons.push('savings kept aside — goal contribution, not spending');
  } else if (BUDGET.test(segment) && (amount != null || /\b(limit|cap|budget)\b/i.test(segment))) {
    type = 'budget'; confidence = amount != null ? 0.9 : 0.65;
    reasons.push(`monthly budget limit (${wealthCategory}) — a cap, not spending yet`);
  } else if (BILL_WORD.test(segment) && (frequency != null || BILL_FUTURE.test(segment)) && !(EXPECTED.test(segment) && !frequency) && !/\b(paid|spent|bought)\b/i.test(segment)) {
    type = 'bill'; confidence = amount != null ? 0.9 : 0.65;
    reasons.push(`recurring bill (${wealthCategory}${frequency ? `, ${frequency}` : ''}) — counts against safe-to-spend when due`);
  } else if (!debtKind && EXPECTED.test(segment) && !EXPECTED_DONE.test(segment) && (amount != null || /\b(money|allowance|salary|payment|transfer|alert|fees|send|pay)\b/i.test(segment))) {
    type = 'expected'; confidence = amount != null ? 0.85 : 0.6;
    reasons.push(direction === 'income' ? 'money expected in — not landed yet' : 'money expected out — not paid yet');
  } else if (debtKind && !/\b(repaid|repay|paid back)\b/i.test(segment)) {
    type = 'debt'; confidence = amount != null && counterparty ? 0.9 : amount != null ? 0.7 : 0.6;
    reasons.push(debtKind === 'liability'
      ? `you owe${counterparty ? ` ${counterparty}` : ' someone'} — tracked as a debt to repay`
      : `${counterparty ?? 'Someone'} owes you — tracked as money to collect`);
    if (!counterparty) reasons.push('who is it with? add the name on the card');
  } else if (/\b(repaid|repay|debt repayment)\b/i.test(segment) && !REPAYMENT_TO_ME.test(segment)) {
    type = 'expense'; confidence = amount != null ? 0.9 : 0.7;
    reasons.push('repaid a debt — money out');
  } else if (WITHDREW_SAVINGS.test(segment) || REPAYMENT_TO_ME.test(segment) || /\b(refunded|refund|returned the)\b/i.test(segment)) {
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
  } else if (recurringTask) {
    type = 'task'; confidence = 0.9;
    reasons.push(weekday != null
      ? `recurring ${WEEKDAY_NAMES[weekday]} task — schedule kept, not a goal`
      : 'recurring weekly task — schedule kept, not a goal');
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
    resolved || context || scope?.elliptical || tentative ? type
    : NOTE_PREFIX.test(segment) ? 'note'
    : plannedSaving ? 'goal'
    : plannedErrand ? 'task'
    : SAVINGS.test(low) && !WITHDREW_SAVINGS.test(low) ? 'goal'
    : BUDGET.test(low) && amount != null ? 'budget'
    : BILL_WORD.test(low) && (frequency != null || BILL_FUTURE.test(low)) && !(EXPECTED.test(low) && !frequency) && !/\b(paid|spent|bought)\b/.test(low) ? 'bill'
    : !debtKind && EXPECTED.test(low) && !EXPECTED_DONE.test(low) && (amount != null || /\b(money|allowance|salary|payment|transfer|alert|fees|send|pay)\b/.test(low)) ? 'expected'
    : debtKind && !/\b(repaid|repay|paid back)\b/.test(low) ? 'debt'
    : /\b(repaid|repay|debt repayment)\b/.test(low) && !REPAYMENT_TO_ME.test(low) ? 'expense'
    : WITHDREW_SAVINGS.test(low) || REPAYMENT_TO_ME.test(low) || /\b(refunded|refund|returned the)\b/.test(low) ? 'income'
    : PAID_BACK.test(low) ? 'expense'
    : /\b(credit alert|alert don enter|cashed out|cash out|allowance|salary|credited)\b/.test(low) ? 'income'
    : /\b(assignment|homework|exam|quiz|practical|ca test)\b/.test(low) || (courseCode && /\bca\b/.test(low)) ? 'assignment'
    : NOTE_SLANG.test(low) && amount == null && !/\b(sent|received|paid|spent)\b/.test(low) ? 'note'
    : recurringTask ? 'task'
    : habitGoal ? 'goal'
    : /\b(goal|target|aim)\b/.test(low) ? 'goal'
    : null;
  if (strong) {
    if (strong !== type) reasons.push(`strong signal: ${strong}`);
    type = strong; confidence = Math.max(confidence, 0.85);
  } else if (confidence < 0.8) {
    const ml = mlClassify(segment, options.model);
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
  if (['expense', 'income', 'bill', 'budget', 'expected', 'debt'].includes(type) && amount == null) confidence = Math.min(confidence, 0.65);
  if (type === 'debt' && !counterparty) confidence = Math.min(confidence, 0.7);
  if (UNCERTAIN.test(segment)) { confidence -= 0.1; reasons.push('uncertain wording'); }
  confidence = Math.max(0.1, Math.min(0.95, Math.round(confidence * 100) / 100));

  const venue = extractVenue(segment);
  const durationHours = extractDurationHours(segment);
  if (venue) reasons.push(`venue: ${venue}`);
  if (durationHours != null) reasons.push(`duration: ${durationHours}h`);

  // Personal correction memory: the user's corrected filing wins over the
  // first suggestion for similar-fashion dumps. Amount/date/course always
  // come from THIS dump, never copied from the old one.
  let finalType = type;
  let finalCategory = category;
  let finalWealthCategory = ['bill', 'budget', 'expected'].includes(type) ? wealthCategory : null;
  let finalDebtKind = type === 'debt' ? debtKind : null;
  let finalDirection = type === 'expected' ? direction : null;
  let finalFrequency = frequency;
  let finalCounterparty = type === 'debt' ? counterparty : null;
  let correctionSettled = false;
  let correctionConflict = false;
  // A learned type can settle ambiguous receipts. It cannot change a
  // locally explicit role, direction of debt, or withdrawn assertion.
  if (corrections.length && context !== 'review' && !tentative && !scope?.elliptical) {
    const explicit = context || plannedSaving || plannedErrand || debtKind || NOTE_PREFIX.test(segment)
      || (scope?.recipient && !MONEY_IN_FROM_PERSON.test(segment))
      || (courseCode && ASSIGNMENT.test(segment))
      || (money && /^(?:i )?(?:spent|paid|bought|received|saved)\b/i.test(segment));
    const scored = corrections
      .filter(c => !explicit || c.correctedType === type)
      .map((c) => ({ c, score: correctionSimilarity(segment, c) }))
      .filter((x) => x.score >= 0.45)
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    const conflict = scored.find((x) => x.c.correctedType !== best?.c.correctedType && x.score >= (best?.score ?? 0) - 0.08);
    if (best && conflict) {
      // Conflicting corrections ASK, never guess: the question blocks
      // filing until he chooses, and that choice becomes the newest lesson.
      correctionConflict = true;
      confidence = Math.min(confidence, 0.5);
      reasons.unshift('your past corrections point two ways here — check me');
    } else if (best) {
      const c = best.c;
      correctionSettled = ['debt', 'income'].includes(c.correctedType);
      const savingsGuard = category === 'savings' && c.correctedType === 'expense';
      if (!savingsGuard && c.correctedType !== type) {
        reasons.unshift(`Learned from your correction — similar to "${c.rawSegment}" which you filed as ${c.correctedType}, not ${c.proposedType}`);
        finalType = c.correctedType;
        confidence = Math.max(confidence, Math.min(0.92, 0.55 + best.score * 0.45));
      } else if (savingsGuard) {
        reasons.push('savings is never filed as spending — check me if this was not savings');
        confidence = Math.min(confidence, 0.65);
      } else {
        reasons.unshift(`Learned from your correction — matches how you filed "${c.rawSegment}" before`);
        confidence = Math.max(confidence, Math.min(0.92, 0.6 + best.score * 0.4));
      }
      if (c.corrected?.category && category !== 'savings') finalCategory = c.corrected.category;
      if (c.corrected?.wealthCategory && ['bill', 'budget', 'expected'].includes(finalType)) finalWealthCategory = c.corrected.wealthCategory;
      if (finalType === 'debt') {
        finalDebtKind = finalDebtKind ?? c.corrected?.debtKind ?? 'liability';
        finalCounterparty = resolved ? resolved.counterparty : counterparty
          ?? (c.corrected?.counterparty && segment.toLowerCase().includes(c.corrected.counterparty.toLowerCase())
            ? c.corrected.counterparty : null);
        if (!finalCounterparty) confidence = Math.min(confidence, 0.7);
      }
      if (finalType === 'expected') finalDirection = c.corrected?.direction ?? finalDirection ?? 'income';
      if (c.corrected?.frequency && !finalFrequency) finalFrequency = c.corrected.frequency;
    }
  }
  // Always ask on bare money-in from a person: no debt/income default.
  // The provisional type is only a card placeholder; the question blocks
  // filing until Emmanuel chooses (see dump-box), and that choice is
  // recorded as a correction so similar-fashion dumps settle next time.
  const ambiguousMoneyIn = context !== 'review' && amount != null
    && MONEY_IN_FROM_PERSON.test(segment)
    && !MONEY_IN_SETTLED.test(segment)
    && !correctionSettled;
  let question: string | null = null;
  if (correctionConflict) {
    confidence = Math.min(confidence, 0.5);
    question = 'Your past corrections point two ways for dumps like this. Choose the type before confirming.';
  } else if (ambiguousMoneyIn) {
    confidence = Math.min(confidence, 0.5);
    question = `Is this a debt you must repay${counterparty ? ` to ${counterparty}` : ''}, income/gift, or repayment to you? Choose the type before confirming.`;
    reasons.push('collected from someone could be a loan, gift or repayment — asking, not defaulting');
  }
  confidence = Math.max(0.1, Math.min(0.95, Math.round(confidence * 100) / 100));
  // A learned category must not turn a future saving plan into a
  // contribution; new amounts and intent always come from this dump.
  if (plannedSaving) {
    finalType = 'goal';
    if (finalCategory === 'savings') finalCategory = null;
  }
  if (plannedErrand && finalType === 'expense') {
    finalType = 'task';
    confidence = Math.min(confidence, 0.65);
    question = 'Is this a future errand or money already spent? Choose the type before confirming.';
  }
  // Similar wording in correction memory cannot establish that money moved.
  if (context === 'review') {
    finalType = 'note';
    finalCategory = finalWealthCategory = null;
    confidence = Math.min(confidence, 0.5);
    question ??= withheld ?? 'Did money actually move? Keep as a note or choose a type before confirming.';
  } else if (context && (['expense', 'income', 'expected', 'debt', 'bill'].includes(finalType)
    || (finalType === 'goal' && finalCategory === 'savings'))) {
    finalType = 'expected';
    finalDirection = 'expense';
    if (context === 'prompt') {
      confidence = Math.min(confidence, 0.65);
      question ??= 'Is this an expected payment or a reminder? Choose the type before confirming.';
    }
  }
  if (resolved && !resolved.counterparty) question ??= 'Who is this debt with? Confirm the counterparty before filing.';
  if (dateReview) {
    confidence = Math.min(confidence, 0.65);
    question ??= 'Which date should apply? Check the original wording before confirming.';
  }
  if (tentative && finalType === 'assignment') {
    confidence = Math.min(confidence, 0.65);
    question ??= 'Is the assessment date confirmed? Check it before scheduling.';
  }
  if (money && money.currency !== 'NGN' && ['expense', 'income'].includes(finalType)) {
    confidence = Math.min(confidence, 0.65);
    question ??= 'Check the original currency and conversion before confirming this transaction.';
  }
  type = finalType;

  const title = cleanDumpTitle(segment, {
    type: finalType,
    amount,
    courseCode,
    category: finalCategory,
    wealthCategory: finalWealthCategory,
  });
  if (title.toLowerCase() !== segment.replace(/\s+/g, ' ').trim().toLowerCase()) {
    reasons.push(`clean title: "${title}" (your words kept as the raw dump)`);
  }
  return {
    raw: rawSegment,
    ...(resolved && { relation: resolved.relation }),
    type,
    title,
    amount,
    currency: money?.currency ?? null,
    amountApproximate: money?.approximate ?? false,
    category: finalCategory,
    courseCode,
    date,
    dateCertainty: context === 'review' && !date && !tentative && !dateReview ? 'unknown' : certainty,
    confidence,
    confidenceLabel: confidenceLabel(confidence),
    needsReview: confidence < 0.8 || question != null,
    question,
    reasons,
    frequency: finalFrequency,
    weekday,
    counterparty: resolved ? resolved.counterparty : finalType === 'debt' ? finalCounterparty : ambiguousMoneyIn ? counterparty : null,
    debtKind: resolved ? resolved.kind : finalType === 'debt' ? (finalDebtKind ?? (ambiguousMoneyIn ? 'liability' : null)) : ambiguousMoneyIn ? 'liability' : null,
    direction: finalType === 'expected' ? finalDirection : null,
    wealthCategory: finalWealthCategory,
    venue,
    durationHours,
  };
}

export function sortDump(text: string, now: Date = new Date(), corrections: DumpCorrection[] = [], options: SortDumpOptions = {}): DumpProposal[] {
  let antecedent: string | undefined;
  return decomposeDump(text).map(clause => {
    const card = classifyClause(clause.raw, now, corrections, options, clause, clause.sequential ? antecedent : undefined);
    antecedent = !clause.other && !clause.conditional && !clause.unrealised && !card.needsReview
      && card.dateCertainty === 'confirmed' ? card.date ?? undefined : undefined;
    return card;
  });
}
