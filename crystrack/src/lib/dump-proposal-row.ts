import type { DumpProposal } from '@/lib/dump-sorter';

export function dumpProposalRow(p: DumpProposal) {
  return {
    raw_segment: p.raw,
    proposed_type: p.type,
    title: p.title,
    amount: p.amount,
    currency: p.currency,
    course_code: p.courseCode,
    event_date: p.date,
    date_certainty: p.dateCertainty,
    confidence: p.confidence,
    reasons: p.reasons,
    extracted: {
      needsReview: p.needsReview, confidenceLabel: p.confidenceLabel, amountApproximate: p.amountApproximate,
      category: p.category, frequency: p.frequency, weekday: p.weekday, counterparty: p.counterparty, debtKind: p.debtKind,
      direction: p.direction, wealthCategory: p.wealthCategory, venue: p.venue, durationHours: p.durationHours,
      question: p.question,
      ...(p.relation && { relation: p.relation }),
      requiresLinkedDebt: p.relation?.event.endsWith('_repayment') || /\b(?:repa(?:id|y(?:ment|ing)?)|pa(?:id|y)\b[^.!?\n]{0,45}\bback)\b/i.test(p.raw)
        || (p.amount != null && /\b(?:gave|give)\b[^.!?\n]{0,45}\bback\b/i.test(p.raw)),
    },
    status: p.needsReview ? 'needs_review' : 'proposed',
  };
}
