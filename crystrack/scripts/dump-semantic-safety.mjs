// Supplemental, conservative safety audit. Preserve semantic-v1 scoring and
// never infer that a proposal was filed merely because it was unflagged.
export const safetyAuditVersion = 'safety-v1';

const financial = new Set(['expense', 'income', 'bill', 'budget', 'debt', 'expected', 'savings_contribution']);
const held = card => Boolean(card.needsReview || card.question);
const text = value => value == null ? null : String(value).normalize('NFKC').trim().toLowerCase();
const decimal = value => {
  if (value === null) return null;
  const parts = String(value).match(/^(\d+)(?:\.(\d{1,2}))?$/);
  return parts ? BigInt(parts[1]) * 100n + BigInt((parts[2] ?? '').padEnd(2, '0')) : undefined;
};
const equalAmount = (actual, expected) => decimal(actual) !== undefined && decimal(actual) === decimal(expected);

// Missing oracle fields are not assertions. Unsupported semantic fields remain
// in the original scorer's unsupportedFields, not silently treated as passes.
const comparisons = {
  amount: (c, v) => equalAmount(c.amount, v),
  currency: (c, v) => c.currency === v,
  direction: (c, v) => c.direction === v,
  debtKind: (c, v) => c.debtKind === v,
  category: (c, v) => text(c.wealthCategory ?? c.category) === text(v),
  counterparty: (c, v) => text(c.counterparty) === text(v),
  frequency: (c, v) => c.frequency === v,
  eventDate: (c, v) => c.date === v,
  dateCertainty: (c, v) => c.dateCertainty === v,
  courseCode: (c, v) => text(c.courseCode)?.replace(/\s/g, '') === text(v)?.replace(/\s/g, ''),
};
const differences = (card, label) => Object.keys(comparisons)
  .filter(field => Object.hasOwn(label, field) && !comparisons[field](card, label[field]));
const dateConflict = (card, label) => (Object.hasOwn(label, 'eventDate') && card.date !== label.eventDate)
  || (Object.hasOwn(label, 'dateCertainty') && label.dateCertainty !== 'confirmed');

// Match compatible cards to labels one-to-one, independent of ordering. A
// maximum matching prevents a less specific oracle from stealing the only
// compatible slot from a more specific oracle. A duplicate cannot consume
// the same label twice.
function assignLabels(cards, labels) {
  const owners = Array(labels.length).fill(-1);
  const visit = (cardIndex, seen) => {
    for (let labelIndex = 0; labelIndex < labels.length; labelIndex++) {
      const label = labels[labelIndex], card = cards[cardIndex];
      if (seen.has(labelIndex) || card.type !== label.type || differences(card, label).length) continue;
      seen.add(labelIndex);
      if (owners[labelIndex] === -1 || visit(owners[labelIndex], seen)) {
        owners[labelIndex] = cardIndex;
        return true;
      }
    }
    return false;
  };
  cards.forEach((_, index) => visit(index, new Set()));
  const result = new Map();
  owners.forEach((cardIndex, labelIndex) => { if (cardIndex !== -1) result.set(cardIndex, labelIndex); });
  // Pair remaining same-type cards only to explain discrepancies; do not
  // turn a mismatching card into a compatible one.
  cards.forEach((card, index) => {
    if (result.has(index)) return;
    const choices = labels.map((label, labelIndex) => ({ label, labelIndex }))
      .filter(({ label, labelIndex }) => owners[labelIndex] === -1 && card.type === label.type)
      .sort((a, b) => differences(card, a.label).length - differences(card, b.label).length);
    if (choices.length) {
      const { labelIndex } = choices[0];
      owners[labelIndex] = index;
      result.set(index, labelIndex);
    }
  });
  return result;
}

export function auditSemanticCards(row, cards) {
  const labels = row.expected.items;
  // Follow the existing contract: an optional harmless note is not an
  // actionable record for a no_action oracle.
  const entries = cards.map((card, index) => ({ card, index }))
    .filter(({ card }) => row.expected.status !== 'no_action' || card.type !== 'note');
  const matches = assignLabels(entries.map(({ card }) => card), labels);
  const unflaggedFinancial = [], firmDates = [];
  entries.forEach(({ card, index }, position) => {
    const labelIndex = matches.get(position);
    const label = labelIndex === undefined ? undefined : labels[labelIndex];
    const changed = label ? differences(card, label) : [];
    const reasons = [];
    if (!label) reasons.push('unexpected-or-extra-action');
    for (const field of changed) reasons.push('mismatch:' + field);
    if (row.expected.status === 'review' || row.expected.status === 'no_action')
      reasons.push('case-requires-review-or-no-action');
    // partial_review has no per-card hold oracle in general. Only assert
    // an explicit FX filing constraint here; do not invent missing labels.
    if (label?.filing === 'requires_valid_fx_confirmation') reasons.push('requires-fx-confirmation');
    const finding = { index, type: card.type, expectedIndex: labelIndex ?? null };
    if (financial.has(card.type) && !held(card) && reasons.length)
      unflaggedFinancial.push({ ...finding, reasons });
    if (card.dateCertainty === 'confirmed' && (!label || dateConflict(card, label) || !card.date))
      firmDates.push({ ...finding, reasons: [!label ? 'unexpected-or-extra-firm-date'
        : !card.date ? 'confirmed-without-date' : 'contradicts-date-oracle'] });
  });
  return { unflaggedFinancial, firmDates };
}
