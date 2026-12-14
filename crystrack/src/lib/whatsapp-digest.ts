// WhatsApp digest v1 (feat/whatsapp-v1, 2026-12-13).
//
// Emmanuel wakes to 999+ messages across many groups; the important
// announcements, venue changes, deadlines, discussion topics and materials
// get buried, and Nigerian group banter includes false alarms/jokes. This
// module turns a WhatsApp *text* export (.txt, or the .txt inside a zip)
// into a digest he can scan in a minute:
//
//   - urgent first: venue changes / cancellations, ASAP
//   - announcements & deadlines & payments, each with the ORIGINAL quote
//   - a trust label per announcement: confirmed / likely / unverified,
//     judged from sender authority (class rep / admin / lecturer),
//     corroboration by other senders, and corrections / laughter after it
//   - discussion topics clustered (course codes + a Nigerian-campus lexicon)
//   - materials as POINTERS only (media omitted, PDF/image/file names).
//     Heavy files stay in NotebookLM/Drive; CrysTrack never stores them.
//
// Rules-first and ₦0: no AI call, no network, deterministic. It never
// invents a date, venue or amount — extracted fields are verbatim text
// from the message, and every claim carries its quote so he can check it.
// The raw export is parsed in memory and not persisted by callers; only
// the digest (with its short quotes) may be saved.

export type TrustLabel = 'confirmed' | 'likely' | 'unverified';

export type AnnouncementKind =
  | 'venue_change'
  | 'cancellation'
  | 'deadline'
  | 'payment'
  | 'test_exam'
  | 'assignment'
  | 'class_schedule'
  | 'announcement';

export interface WhatsAppMessage {
  index: number;
  /** ISO timestamp when the export line carried a parseable date+time. */
  at: string | null;
  /** Verbatim date/time text from the export line. */
  atText: string;
  sender: string | null; // null = system message
  text: string;
  system: boolean;
}

export interface DigestAnnouncement {
  kind: AnnouncementKind;
  urgent: boolean;
  sender: string;
  at: string | null;
  atText: string;
  /** Original message, verbatim (truncated only past 500 chars). */
  quote: string;
  courseCode: string | null;
  /** Verbatim venue text when a venue was named, else null. */
  venue: string | null;
  /** Verbatim due/date phrase ("by Friday", "tomorrow 8am"), never invented. */
  dueText: string | null;
  /** Verbatim amount text ("₦2,500", "5k"), never converted silently. */
  amountText: string | null;
  label: TrustLabel;
  /** True when a later correction/laughter marks this as a false alarm. */
  falseAlarm: boolean;
  /** The correction message, verbatim, when one was found. */
  correction: { sender: string; quote: string } | null;
  /** Distinct other senders who repeated/confirmed the key facts. */
  corroborators: string[];
  /** Plain-language reasons for the label (Sure/Fairly sure style, no %). */
  reasons: string[];
}

export interface DigestTopic {
  topic: string;
  messageCount: number;
  participants: string[];
  firstAtText: string;
  lastAtText: string;
  samples: { sender: string; quote: string }[];
}

export interface DigestMaterial {
  kind: 'pdf' | 'image' | 'video' | 'audio' | 'document' | 'media' | 'file';
  /** File name when the export named one; null for "media omitted". */
  name: string | null;
  sender: string | null;
  atText: string;
  quote: string;
  /** Pointer guidance: where the heavy file should live. */
  pointerNote: string;
}

export interface WhatsAppDigest {
  groupName: string | null;
  stats: {
    totalMessages: number;
    userMessages: number;
    systemMessages: number;
    senderCount: number;
    mediaCount: number;
    firstAtText: string | null;
    lastAtText: string | null;
  };
  urgent: DigestAnnouncement[];
  announcements: DigestAnnouncement[];
  topics: DigestTopic[];
  materials: DigestMaterial[];
  /** Senders treated as authoritative, and why — shown, never hidden. */
  authoritativeSenders: { sender: string; why: string }[];
  limits: string[];
}

export interface DigestOptions {
  groupName?: string | null;
  /** Names Emmanuel trusts (class rep, admin). Matched case-insensitively. */
  authoritativeSenders?: string[];
  /** Extra material file names found beside the .txt in a zip export. */
  zipMaterialNames?: string[];
  now?: Date;
  /**
   * Where the messages came from. Only changes the honest-limits wording:
   * 'listener' = Android notification capture of selected groups,
   * 'paste' = text pasted/shared in (the iPhone path), 'export' = file.
   */
  source?: 'export' | 'listener' | 'paste';
}

const MAX_QUOTE = 500;
const POINTER_NOTE =
  'Pointer only — keep the heavy file in NotebookLM/Drive; CrysTrack just remembers it was shared here.';

function quoteOf(text: string): string {
  const clean = text.replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim();
  return clean.length > MAX_QUOTE ? `${clean.slice(0, MAX_QUOTE)}…` : clean;
}

// ---------------------------------------------------------------- parsing

// Android: 13/12/2026, 7:42 am - Sender: text   (also 24h, also 2-digit year)
// iOS:     [13/12/2026, 7:42:15 am] Sender: text
const ANDROID_RE =
  /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?\s*-\s+(.*)$/;
const IOS_RE =
  /^\[(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?\]\s+(.*)$/;

interface RawLine {
  a: number;
  b: number;
  year: number;
  hour: number;
  minute: number;
  second: number;
  ampm: string | null;
  rest: string;
  atText: string;
}

function matchLine(line: string): RawLine | null {
  const m = ANDROID_RE.exec(line) ?? IOS_RE.exec(line);
  if (!m) return null;
  const [, a, b, y, h, min, sec, ampm, rest] = m;
  const atText = line.slice(0, line.length - rest.length).replace(/[\[\]\-]\s*$/, '').trim();
  return {
    a: Number(a),
    b: Number(b),
    year: Number(y) < 100 ? 2000 + Number(y) : Number(y),
    hour: Number(h),
    minute: Number(min),
    second: Number(sec ?? 0),
    ampm: ampm ? ampm.toLowerCase() : null,
    rest,
    atText,
  };
}

/**
 * Nigeria writes day/month/year. Only flip to month/day when the export
 * proves it (a second component > 12 somewhere, and none in the first).
 */
function detectDayFirst(lines: RawLine[]): boolean {
  let firstOver12 = false;
  let secondOver12 = false;
  for (const l of lines) {
    if (l.a > 12) firstOver12 = true;
    if (l.b > 12) secondOver12 = true;
  }
  if (secondOver12 && !firstOver12) return false;
  return true; // DMY default for Nigeria
}

function toIso(l: RawLine, dayFirst: boolean): string | null {
  const day = dayFirst ? l.a : l.b;
  const month = dayFirst ? l.b : l.a;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let hour = l.hour;
  if (l.ampm === 'pm' && hour < 12) hour += 12;
  if (l.ampm === 'am' && hour === 12) hour = 0;
  if (hour > 23 || l.minute > 59) return null;
  // Export times are the phone's local time (Africa/Lagos, UTC+1, no DST).
  // Store as Lagos wall-clock converted to UTC so ordering/diffs are sane.
  const utc = Date.UTC(l.year, month - 1, day, hour - 1, l.minute, l.second);
  return new Date(utc).toISOString();
}

const SYSTEM_HINTS =
  /(messages and calls are end-to-end encrypted|created (this )?group|changed the subject|changed this group's icon|joined using|was added|added you|left$|removed|security code changed|changed their phone number|turned on disappearing messages|turned off disappearing messages)/i;

export function parseWhatsAppExport(text: string): WhatsAppMessage[] {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rawLines = clean.split('\n');
  const heads: (RawLine | null)[] = rawLines.map((l) => matchLine(l.replace(/^[\u200e\u200f]+/, '')));
  const dayFirst = detectDayFirst(heads.filter((h): h is RawLine => h !== null));

  const messages: WhatsAppMessage[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const head = heads[i];
    if (!head) {
      // Continuation of the previous message (multi-line message).
      const prev = messages[messages.length - 1];
      if (prev && rawLines[i].trim()) prev.text += `\n${rawLines[i]}`;
      continue;
    }
    const rest = head.rest.replace(/^[\u200e\u200f]+/, '');
    // Sender is up to the first ": " — but system lines have no sender.
    const colon = rest.indexOf(': ');
    let sender: string | null = null;
    let body = rest;
    if (colon > 0 && colon <= 60 && !SYSTEM_HINTS.test(rest.slice(0, colon + 20))) {
      sender = rest.slice(0, colon).trim();
      body = rest.slice(colon + 2);
    }
    const system = sender === null || SYSTEM_HINTS.test(body);
    messages.push({
      index: messages.length,
      at: toIso(head, dayFirst),
      atText: head.atText,
      sender: system ? null : sender,
      text: body.trim(),
      system,
    });
  }
  return messages;
}

// ------------------------------------------------------------ classification

const COURSE_RE = /\b([A-Z]{2,4})\s?(\d{3})\b/;
function courseCodeOf(text: string): string | null {
  const m = COURSE_RE.exec(text.toUpperCase());
  return m ? `${m[1]} ${m[2]}` : null;
}

const VENUE_WORD =
  '(?:lecture theatre|lecture hall|lt\\s?\\d*|hall|theatre|auditorium|classroom|lab(?:oratory)?|venue|room\\s?\\d+|block\\s?[a-z]|main auditorium|new hall|old hall|engineering block|science block)';
const VENUE_CHANGE_RE = new RegExp(
  `(venue (?:has )?(?:changed|change|moved)|class (?:has )?(?:moved|shifted|changed)|moved to|shifted to|now (?:at|in|holding)|no longer (?:at|in)|instead of .*?(?:now|use)|use (?:the )?${VENUE_WORD}|holding (?:at|in) (?:the )?${VENUE_WORD})`,
  'i',
);
const CANCEL_RE =
  /\b(class|lecture|test|exam|tutorial|practical|lab) (?:is |has been )?(cancelled|canceled|postponed|shifted|rescheduled|will not hold|won'?t hold|no longer holding)\b|\bno (class|lecture) (today|tomorrow)\b/i;
const DEADLINE_RE =
  /\b(deadline|due (?:on|by|date)?|submit (?:by|before|on)|submission (?:closes|deadline|ends)|closes? (?:by|on)|last day (?:to|for)|pay (?:by|before)|payment deadline)\b/i;
const PAYMENT_RE =
  /\b(pay|payment|dues|levy|fee|fees|contribution|contribute|transfer|account number|bank|opay|palmpay|moniepoint)\b/i;
const AMOUNT_RE = /(₦\s?\d{1,3}(?:,\d{3})+(?:\.\d+)?|₦\s?\d+(?:\.\d+)?|\b\d+(?:\.\d+)?\s?k\b|\b\d{3,}(?:,\d{3})*\s?(?:naira|ngn)\b)/i;
const TEST_RE = /\b(test|exam|examination|quiz|ca test|mid[- ]?semester|impromptu test)\b/i;
const ASSIGNMENT_RE = /\b(assignment|homework|lab report|practical report|project (?:due|submission))\b/i;
const SCHEDULE_RE =
  /\b(class|lecture|tutorial|practical) (?:holds|will hold|is holding|starts|begins|by|at)\b|\btimetable\b/i;
const ANNOUNCE_RE =
  /\b(announcement|please note|kindly note|important notice|notice to all|all students|reminder|be informed|this is to inform|good (?:morning|afternoon|evening) (?:everyone|all|class))\b/i;
const DUE_TEXT_RE =
  /\b((?:by|before|on|due|closes?|deadline(?: is)?)\s+(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day(?:\s+\d{1,2}(?::\d{2})?\s*(?:am|pm))?|tomorrow(?:\s+\d{1,2}(?::\d{2})?\s*(?:am|pm))?|today|tonight|\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}(?:st|nd|rd|th)?(?:\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)?(?:\s*,?\s*\d{1,2}(?::\d{2})?\s*(?:am|pm))?))/i;
const VENUE_PHRASE = `(?:the\\s+)?(?:[A-Z][\\w']*\\s+){0,3}${VENUE_WORD}(?:\\s+\\d+)?`;
const VENUE_AFTER_RE = new RegExp(
  `\\b(?:holding (?:at|in)|moved to|shifted to|now (?:at|in)|use|at|in)\\s+(${VENUE_PHRASE})\\b`,
  'i',
);
const VENUE_TEXT_RE = new RegExp(`\\b(${VENUE_PHRASE})\\b`, 'gi');

/** The new venue, verbatim: prefer the place after "holding at/moved to". */
function venueOf(text: string): string | null {
  const after = VENUE_AFTER_RE.exec(text);
  if (after && after[1].trim().toLowerCase() !== 'venue') return after[1].trim();
  for (const m of text.matchAll(VENUE_TEXT_RE)) {
    const candidate = m[1].trim();
    // Bare "venue" ("venue has changed") names no place; skip it.
    if (candidate.toLowerCase() !== 'venue' && candidate.toLowerCase() !== 'the venue') return candidate;
  }
  return null;
}

function classify(text: string): AnnouncementKind | null {
  // Past-tense personal updates ("I don pay my dues") corroborate an
  // announcement; they are not announcements themselves.
  if (/\b(i don pay|i have paid|i paid|i don submit|i have submitted|i submitted)\b/i.test(text)) return null;
  if (VENUE_CHANGE_RE.test(text)) return 'venue_change';
  if (CANCEL_RE.test(text)) return 'cancellation';
  // A correction is evidence about an earlier claim, not a new announcement
  // (unless it carries a new venue/cancellation, handled above).
  if (/\b(false alarm|na joke|just joking|i was joking|ignore (that|the last|my last)|disregard)\b/i.test(text)) return null;
  if (DEADLINE_RE.test(text) && PAYMENT_RE.test(text)) return 'payment';
  if (DEADLINE_RE.test(text)) return 'deadline';
  if (PAYMENT_RE.test(text) && AMOUNT_RE.test(text)) return 'payment';
  if (TEST_RE.test(text) && /\b(tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|will hold|holds|impromptu|by \d|at \d)/i.test(text))
    return 'test_exam';
  if (ASSIGNMENT_RE.test(text) && /\b(due|submit|deadline|tomorrow|monday|tuesday|wednesday|thursday|friday|next week)/i.test(text))
    return 'assignment';
  if (SCHEDULE_RE.test(text)) return 'class_schedule';
  if (ANNOUNCE_RE.test(text) && text.length >= 40) return 'announcement';
  return null;
}

// ------------------------------------------------------------- trust labels

const AUTHORITY_NAME_RE =
  /\b(class rep|course rep|rep\b|admin|hod|lecturer|prof|dr\.?|president|secretary|coordinator|tutor)\b/i;
const AUTHORITY_SELF_RE =
  /\b(i am|i'?m) (your |the )?(class rep|course rep|admin|president)\b|\bfrom the (class rep|course rep|hod|lecturer|department)\b|\blecturer (said|asked|instructed)\b/i;

const CORRECTION_RE =
  /\b(false alarm|it'?s a joke|just joking|i was joking|na joke|ignore (that|the last|my last)|not true|that'?s (fake|a lie)|fake news|sorry,? (it'?s )?wrong|wrong info|disregard|no test|test (is )?not (holding|today|tomorrow)|cancel that|prank)\b/i;
const LAUGH_RE = /(😂|🤣|\blol\b|\blmao\b|\blmfao\b|😹)/i;
const CONFIRM_RE =
  /\b(confirmed|it'?s true|yes,? (true|confirmed)|lecturer confirmed|rep confirmed|for real|no be joke|seriously,? it'?s true)\b/i;

const STOP = new Set(
  'the a an and or to of in at on for is are will be by with from this that it we you all please kindly note class today tomorrow'.split(' '),
);
function keyTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().replace(/[^a-z0-9₦ ]/g, ' ').split(/\s+/)) {
    if (w.length >= 4 && !STOP.has(w)) out.add(w);
  }
  const course = courseCodeOf(text);
  if (course) out.add(course.toLowerCase().replace(' ', ''));
  return out;
}

interface TrustResult {
  label: TrustLabel;
  falseAlarm: boolean;
  correction: { sender: string; quote: string } | null;
  corroborators: string[];
  reasons: string[];
}

function judgeTrust(
  msg: WhatsAppMessage,
  messages: WhatsAppMessage[],
  authority: Map<string, string>,
): TrustResult {
  const reasons: string[] = [];
  let score = 0;
  const senderKey = (msg.sender ?? '').toLowerCase();
  const authorityWhy = authority.get(senderKey);
  if (authorityWhy) {
    score += 3;
    reasons.push(`Sent by ${msg.sender} (${authorityWhy})`);
  } else if (AUTHORITY_SELF_RE.test(msg.text)) {
    score += 2;
    reasons.push('Sender speaks for the class rep / lecturer in the message itself');
  }

  const tokens = keyTokens(msg.text);
  const corroborators = new Set<string>();
  const laughers = new Set<string>();
  let correction: TrustResult['correction'] = null;

  // Bounded look-ahead: corrections and corroboration land soon after.
  // 80 messages keeps 999+ exports fast (no O(n²) scan).
  const end = Math.min(messages.length, msg.index + 81);
  for (let i = msg.index + 1; i < end; i++) {
    const next = messages[i];
    if (next.system || !next.sender) continue;
    const sameSender = next.sender.toLowerCase() === senderKey;
    if (!correction && CORRECTION_RE.test(next.text)) {
      // A correction must actually be about THIS announcement: same sender
      // retracting, or it shares the course/key words, or it lands within
      // a few messages plainly referring back ("ignore that", "na joke").
      // A false-alarm joke about GST 111 must not cancel a PHY 101 venue
      // change announced minutes earlier.
      const nextTokens = keyTokens(next.text);
      let shared = 0;
      for (const t of tokens) if (nextTokens.has(t)) shared++;
      const course = courseCodeOf(msg.text);
      const sameCourse =
        course !== null && courseCodeOf(next.text) === course;
      const refersBack =
        i - msg.index <= 4 &&
        /\b(ignore|false alarm|joke|disregard|prank|fake|not true)\b/i.test(next.text);
      if (sameSender || sameCourse || shared >= 2 || refersBack) {
        correction = { sender: next.sender, quote: quoteOf(next.text) };
      }
    }
    if (LAUGH_RE.test(next.text) && !sameSender) laughers.add(next.sender);
    if (!sameSender && !correction) {
      if (CONFIRM_RE.test(next.text)) corroborators.add(next.sender);
      else {
        // Repeating the key facts (course/venue/amount words) corroborates.
        const nextTokens = keyTokens(next.text);
        let shared = 0;
        for (const t of tokens) if (nextTokens.has(t)) shared++;
        if (shared >= 3 && classify(next.text) !== null) corroborators.add(next.sender);
      }
    }
  }

  if (correction) {
    reasons.push(`Corrected afterwards by ${correction.sender} — treated as a false alarm`);
    return { label: 'unverified', falseAlarm: true, correction, corroborators: [], reasons };
  }
  if (/\b(joke|prank|lol|😂|🤣)\b/i.test(msg.text) && !authorityWhy) {
    score -= 2;
    reasons.push('The message itself reads like banter/joke');
  }
  if (laughers.size >= 3 && !authorityWhy) {
    score -= 2;
    reasons.push(`${laughers.size} people laughed right after it — possible joke, verify first`);
  }
  if (corroborators.size >= 2) {
    score += 2;
    reasons.push(`Confirmed/repeated by ${corroborators.size} other people`);
  } else if (corroborators.size === 1) {
    score += 1;
    reasons.push(`Also said by ${[...corroborators][0]}`);
  }
  if (!authorityWhy && corroborators.size === 0 && reasons.length === 0) {
    reasons.push('Only one person said this and nobody confirmed it yet');
  }
  const label: TrustLabel = score >= 3 ? 'confirmed' : score >= 1 ? 'likely' : 'unverified';
  return { label, falseAlarm: false, correction: null, corroborators: [...corroborators].slice(0, 6), reasons };
}

// ------------------------------------------------------------------ topics

const TOPIC_LEXICON: [string, RegExp][] = [
  ['Timetable & venue', /\b(timetable|venue|lecture theatre|lt ?\d|which hall|where is (the )?class)\b/i],
  ['Past questions & test prep', /\b(past questions?|pq\b|test prep|revision|tutorial questions?)\b/i],
  ['Handouts, printing & materials', /\b(handout|printing|photocopy|slides?|lecture notes?|materials?)\b/i],
  ['Fees, dues & payments', /\b(dues|levy|school fees?|payment|transfer|account number)\b/i],
  ['Hostel & accommodation', /\b(hostel|accommodation|roommate|bed space)\b/i],
  ['Transport', /\b(transport|bus|shuttle|keke|fare|gate)\b/i],
  ['Data, airtime & phones', /\b(data|airtime|recharge|mtn|glo|airtel)\b/i],
  ['Attendance & registration', /\b(attendance|registration|course form|matric|screening)\b/i],
  ['Lab & practical', /\b(lab|practical|experiment|lab report)\b/i],
  ['Assignment help', /\b(assignment|homework|who (has|don) (do|finish))\b/i],
];

function clusterTopics(messages: WhatsAppMessage[]): DigestTopic[] {
  const buckets = new Map<
    string,
    { count: number; people: Set<string>; first: string; last: string; samples: { sender: string; quote: string }[] }
  >();
  for (const m of messages) {
    if (m.system || !m.sender || m.text.length < 3) continue;
    const course = courseCodeOf(m.text);
    let topic: string | null = course ? `${course} discussion` : null;
    if (!topic) {
      for (const [name, re] of TOPIC_LEXICON) {
        if (re.test(m.text)) {
          topic = name;
          break;
        }
      }
    }
    if (!topic) continue;
    let bucket = buckets.get(topic);
    if (!bucket) {
      bucket = { count: 0, people: new Set(), first: m.atText, last: m.atText, samples: [] };
      buckets.set(topic, bucket);
    }
    bucket.count++;
    bucket.people.add(m.sender);
    bucket.last = m.atText;
    if (bucket.samples.length < 2 && m.text.length >= 15 && !isMediaPlaceholder(m.text)) {
      bucket.samples.push({ sender: m.sender, quote: quoteOf(m.text) });
    }
  }
  const min = messages.length > 200 ? 3 : 2;
  return [...buckets.entries()]
    .filter(([, b]) => b.count >= min)
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 12)
    .map(([topic, b]) => ({
      topic,
      messageCount: b.count,
      participants: [...b.people].slice(0, 12),
      firstAtText: b.first,
      lastAtText: b.last,
      samples: b.samples,
    }));
}

// --------------------------------------------------------------- materials

const MEDIA_OMITTED_RE =
  /^[\u200e\u200f\s]*(<media omitted>|media omitted|image omitted|video omitted|audio omitted|sticker omitted|gif omitted|document omitted|contact card omitted)$/i;
const FILE_ATTACHED_RE = /^(.+?\.(pdf|docx?|pptx?|xlsx?|jpe?g|png|gif|mp4|mp3|opus|zip))\s*\(file attached\)$/i;
const BARE_FILE_RE = /^([\w .()\-]+\.(pdf|docx?|pptx?|xlsx?|jpe?g|png|mp4|mp3))$/i;

export function isMediaPlaceholder(text: string): boolean {
  const t = text.trim();
  return MEDIA_OMITTED_RE.test(t) || FILE_ATTACHED_RE.test(t) || BARE_FILE_RE.test(t);
}

function materialKind(name: string | null, text: string): DigestMaterial['kind'] {
  const hay = `${name ?? ''} ${text}`.toLowerCase();
  if (/\.pdf\b|pdf/.test(hay)) return 'pdf';
  if (/\.(jpe?g|png|gif)\b|image omitted/.test(hay)) return 'image';
  if (/\.mp4\b|video omitted/.test(hay)) return 'video';
  if (/\.(mp3|opus)\b|audio omitted/.test(hay)) return 'audio';
  if (/\.(docx?|pptx?|xlsx?)\b|document omitted/.test(hay)) return 'document';
  if (name) return 'file';
  return 'media';
}

function collectMaterials(messages: WhatsAppMessage[], zipNames: string[]): DigestMaterial[] {
  const out: DigestMaterial[] = [];
  const seenNames = new Set<string>();
  for (const m of messages) {
    if (m.system) continue;
    const t = m.text.trim();
    const attached = FILE_ATTACHED_RE.exec(t) ?? BARE_FILE_RE.exec(t);
    if (attached) {
      const name = attached[1].trim();
      if (seenNames.has(name.toLowerCase())) continue;
      seenNames.add(name.toLowerCase());
      out.push({
        kind: materialKind(name, t),
        name,
        sender: m.sender,
        atText: m.atText,
        quote: quoteOf(t),
        pointerNote: POINTER_NOTE,
      });
    } else if (MEDIA_OMITTED_RE.test(t)) {
      out.push({
        kind: materialKind(null, t),
        name: null,
        sender: m.sender,
        atText: m.atText,
        quote: quoteOf(t),
        pointerNote: 'Exported without media, so no file name — ask the sender or check the chat; keep any copy in NotebookLM/Drive.',
      });
    }
  }
  // Files sitting beside _chat.txt in a zip: names only, contents untouched.
  for (const name of zipNames) {
    const base = name.split('/').pop() ?? name;
    if (!base || seenNames.has(base.toLowerCase())) continue;
    seenNames.add(base.toLowerCase());
    out.push({
      kind: materialKind(base, ''),
      name: base,
      sender: null,
      atText: '',
      quote: base,
      pointerNote: POINTER_NOTE,
    });
  }
  return out.slice(0, 200);
}

// ------------------------------------------------------------------ digest

export function buildWhatsAppDigest(text: string, options: DigestOptions = {}): WhatsAppDigest {
  return buildDigestFromMessages(parseWhatsAppExport(text), options);
}

/**
 * Same digest, from already-structured messages. The Android listener sync
 * and the iPhone paste path feed messages in directly instead of forging
 * export text (which a crafted message body could spoof).
 */
export function buildDigestFromMessages(
  input: WhatsAppMessage[],
  options: DigestOptions = {},
): WhatsAppDigest {
  // Defensive copy with stable indexes: trust judgement uses msg.index as
  // position, so re-index whatever the caller handed us, in caller order.
  const messages = input.map((m, index) => ({ ...m, index }));
  const userMessages = messages.filter((m) => !m.system && m.sender);

  // Authority: names Emmanuel supplied + names that carry a role + anyone
  // who introduced themselves as rep/admin in the chat.
  const authority = new Map<string, string>();
  const authorityDisplay = new Map<string, string>();
  for (const name of options.authoritativeSenders ?? []) {
    if (name.trim()) {
      authority.set(name.trim().toLowerCase(), 'you marked them trusted');
      authorityDisplay.set(name.trim().toLowerCase(), name.trim());
    }
  }
  for (const m of userMessages) {
    const sender = m.sender as string;
    const key = sender.toLowerCase();
    if (!authority.has(key) && AUTHORITY_NAME_RE.test(sender)) {
      authority.set(key, 'name carries a class role');
      authorityDisplay.set(key, sender);
    }
    if (!authority.has(key) && AUTHORITY_SELF_RE.test(m.text)) {
      authority.set(key, 'introduced themselves as rep/admin in this chat');
      authorityDisplay.set(key, sender);
    }
  }

  const announcements: DigestAnnouncement[] = [];
  for (const m of userMessages) {
    if (isMediaPlaceholder(m.text) || m.text.length < 12) continue;
    const kind = classify(m.text);
    if (!kind) continue;
    const trust = judgeTrust(m, messages, authority);
    const due = DUE_TEXT_RE.exec(m.text);
    const amount = AMOUNT_RE.exec(m.text);
    const venue = kind === 'venue_change' || kind === 'class_schedule' ? venueOf(m.text) : null;
    announcements.push({
      kind,
      urgent: (kind === 'venue_change' || kind === 'cancellation') && !trust.falseAlarm,
      sender: m.sender as string,
      at: m.at,
      atText: m.atText,
      quote: quoteOf(m.text),
      courseCode: courseCodeOf(m.text),
      venue,
      dueText: due ? due[1].trim() : null,
      amountText: amount ? amount[1].trim() : null,
      label: trust.label,
      falseAlarm: trust.falseAlarm,
      correction: trust.correction,
      corroborators: trust.corroborators,
      reasons: trust.reasons,
    });
  }

  // Dedupe near-identical repeats (same sender reposting the same notice),
  // keeping the first — corroboration already counted other senders.
  const seen = new Set<string>();
  const deduped = announcements.filter((a) => {
    const key = `${a.sender.toLowerCase()}|${a.quote.toLowerCase().slice(0, 120)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const urgent = deduped.filter((a) => a.urgent);
  const rest = deduped.filter((a) => !a.urgent);
  // Newest first within each group; exports are chronological, so reverse.
  urgent.reverse();
  rest.reverse();

  const materials = collectMaterials(messages, options.zipMaterialNames ?? []);
  const senders = new Set(userMessages.map((m) => m.sender as string));

  return {
    groupName: options.groupName?.trim() || null,
    stats: {
      totalMessages: messages.length,
      userMessages: userMessages.length,
      systemMessages: messages.length - userMessages.length,
      senderCount: senders.size,
      mediaCount: materials.length,
      firstAtText: messages[0]?.atText ?? null,
      lastAtText: messages[messages.length - 1]?.atText ?? null,
    },
    urgent: urgent.slice(0, 20),
    announcements: rest.slice(0, 80),
    topics: clusterTopics(messages),
    materials,
    // Capped: a huge export must not produce an unbounded digest row.
    authoritativeSenders: [...authority.entries()].slice(0, 50).map(([key, why]) => ({
      sender: authorityDisplay.get(key) ?? key,
      why,
    })),
    limits: [
      'Rules-first digest, no AI: it can miss announcements phrased unusually — every item keeps its original quote so you can check.',
      'Trust labels are judgement from sender role, corroboration and corrections in these messages only; WhatsApp does not mark group admins reliably, so add your class rep/admin names for sharper labels.',
      'Materials are pointers only (names/placeholders). Heavy files belong in NotebookLM/Drive, not CrysTrack.',
      options.source === 'listener'
        ? 'Captured from notifications of your selected groups only: no history, no media files, and anything WhatsApp did not post as a notification is not here.'
        : options.source === 'paste'
          ? 'Built from the text you pasted/shared in only — import a full export for topics and corroboration across the whole group.'
          : 'This is export-based, not live: it only knows what was in the file you imported.',
    ],
  };
}
