// Owner-scoped shadow comparison. A candidate needs an independently
// validated version before the historical promotion thresholds can apply.
//
// Every dump is sorted by the LIVE model (shown to the user) and the SHADOW
// candidate (never shown). When the user confirms/corrects the card, that
// final filing is ground truth and both proposals are scored automatically.
// Decision is checked after EVERY scored dump:
//
//   - Earliest promotion: 30 scored dumps, candidate has at least 5 more
//     fully-correct proposals than live AND at least 10 percentage points
//     higher fully-correct accuracy -> promote candidate automatically.
//   - Hard decision: 100 scored dumps OR 30 days since shadow start,
//     whichever comes first AFTER the 30-dump minimum. Promote only if the
//     candidate is strictly ahead (more fully-correct); tie or loss keeps
//     live and discards the candidate.
//   - Fewer than 30 scored by day 30: extend until 30. No decision is ever
//     made on a tiny sample.
//   - Early discard: if at/after 30 scored the LIVE model leads by the same
//     decisive margin (>=5 more fully-correct and >=10pp), the candidate is
//     discarded immediately instead of wasting the full window.
//
// "Fully correct" = type matches the user's final filing AND every scored
// field the user settled (amount, course, date, counterparty) matches.
// Strictly personal: state and scores are per user_id; a score for another
// user can never enter this state. No cross-user pooling, even anonymised.
// Promotion is versioned: the previous live version stays in history and
// rollback restores it. This module is pure logic; persistence lives in the
// API routes (dump_model_state / dump_shadow_scores, migration 0030).
import candidateModel from './dump-model';
import liveModel from './dump-model-live';
import type { DumpItemType, DumpModelWeights, DumpProposal } from './dump-sorter';

export const LIVE_BASELINE_VERSION = 'live-baseline-2026-12';
export const CANDIDATE_VERSION = 'candidate-r24-2026-12';

export const SHADOW_RULES = {
  /** No decision before this many scored dumps. */
  minScored: 30,
  /** Early decisive margin: fully-correct count lead required. */
  earlyMarginCount: 5,
  /** Early decisive margin: accuracy lead in percentage points. */
  earlyMarginPp: 10,
  /** Hard decision at this many scored dumps. */
  hardScored: 100,
  /** Hard decision this many days after shadow start (after minScored). */
  hardDays: 30,
} as const;

const MODELS: Record<string, DumpModelWeights> = {
  [LIVE_BASELINE_VERSION]: liveModel as unknown as DumpModelWeights,
  [CANDIDATE_VERSION]: candidateModel as unknown as DumpModelWeights,
};

export function modelWeights(version: string): DumpModelWeights | null {
  return knownModelVersion(version) ? MODELS[version] : null;
}
export function knownModelVersion(version: unknown): version is string {
  return typeof version === 'string' && Object.hasOwn(MODELS, version);
}

export type ShadowStatus = 'shadowing' | 'promoted' | 'discarded' | 'idle';

export interface ShadowState {
  userId: string;
  liveVersion: string;
  shadowVersion: string | null;
  status: ShadowStatus;
  startedAt: string | null;
  scored: number;
  liveFullyCorrect: number;
  shadowFullyCorrect: number;
  liveTypeCorrect: number;
  shadowTypeCorrect: number;
  /** Previous live versions, oldest first; rollback pops the last. */
  history: string[];
  decidedAt: string | null;
  decisionReason: string | null;
}

export function initialShadowState(userId: string, now: Date = new Date()): ShadowState {
  return {
    userId,
    liveVersion: LIVE_BASELINE_VERSION,
    shadowVersion: CANDIDATE_VERSION,
    status: 'shadowing',
    startedAt: now.toISOString(),
    scored: 0,
    liveFullyCorrect: 0,
    shadowFullyCorrect: 0,
    liveTypeCorrect: 0,
    shadowTypeCorrect: 0,
    history: [],
    decidedAt: null,
    decisionReason: null,
  };
}

/** The user's final filing: ground truth for scoring. */
export interface DumpTruth {
  type: DumpItemType;
  amount: number | null;
  courseCode: string | null;
  eventDate: string | null;
  counterparty: string | null;
}

export interface ProposalScore {
  typeCorrect: boolean;
  fullyCorrect: boolean;
  fieldResults: Record<'amount' | 'courseCode' | 'eventDate' | 'counterparty', boolean | null>;
}

const normText = (v: string | null | undefined) =>
  v == null ? null : v.trim().toLowerCase().replace(/\s+/g, ' ') || null;

export function scoreProposal(
  proposal: Pick<DumpProposal, 'type' | 'amount' | 'courseCode' | 'date' | 'counterparty'>,
  truth: DumpTruth,
): ProposalScore {
  const fieldResults: ProposalScore['fieldResults'] = {
    amount: truth.amount == null && proposal.amount == null ? null
      : truth.amount != null && proposal.amount != null
        && Math.abs(truth.amount - proposal.amount) < 0.005,
    courseCode: truth.courseCode == null && proposal.courseCode == null ? null
      : normText(truth.courseCode) === normText(proposal.courseCode)
        && truth.courseCode != null && proposal.courseCode != null,
    eventDate: truth.eventDate == null && proposal.date == null ? null
      : truth.eventDate === proposal.date && truth.eventDate != null,
    counterparty: truth.counterparty == null && proposal.counterparty == null ? null
      : normText(truth.counterparty) === normText(proposal.counterparty)
        && truth.counterparty != null && proposal.counterparty != null,
  };
  const typeCorrect = proposal.type === truth.type;
  const fieldsOk = Object.values(fieldResults).every((r) => r !== false);
  return { typeCorrect, fullyCorrect: typeCorrect && fieldsOk, fieldResults };
}

export interface ShadowDecision {
  action: 'continue' | 'promote' | 'discard';
  reason: string;
}

export function shadowAccuracy(state: ShadowState) {
  const n = state.scored;
  return {
    live: n ? state.liveFullyCorrect / n : 0,
    shadow: n ? state.shadowFullyCorrect / n : 0,
  };
}

/** Pure decision check, run after every scored dump. */
export function decideShadow(state: ShadowState, now: Date = new Date()): ShadowDecision {
  const { minScored, earlyMarginCount, earlyMarginPp, hardScored, hardDays } = SHADOW_RULES;
  if (state.status !== 'shadowing' || !state.shadowVersion) {
    return { action: 'continue', reason: 'no shadow comparison running' };
  }
  if (state.scored < minScored) {
    return {
      action: 'continue',
      reason: `insufficient data: ${state.scored}/${minScored} scored dumps — no decision on a tiny sample`,
    };
  }
  const acc = shadowAccuracy(state);
  const countLead = state.shadowFullyCorrect - state.liveFullyCorrect;
  const ppLead = (acc.shadow - acc.live) * 100;
  const started = state.startedAt ? new Date(state.startedAt).getTime() : now.getTime();
  const ageDays = (now.getTime() - started) / 86_400_000;
  const hardDue = state.scored >= hardScored || ageDays >= hardDays;

  if (!hardDue) {
    if (countLead >= earlyMarginCount && ppLead >= earlyMarginPp) {
      return {
        action: 'promote',
        reason: `early decisive win at ${state.scored} scored: candidate +${countLead} fully-correct, +${ppLead.toFixed(1)}pp accuracy`,
      };
    }
    if (-countLead >= earlyMarginCount && -ppLead >= earlyMarginPp) {
      return {
        action: 'discard',
        reason: `early decisive loss at ${state.scored} scored: live +${-countLead} fully-correct, +${(-ppLead).toFixed(1)}pp accuracy`,
      };
    }
    return {
      action: 'continue',
      reason: `no decisive margin yet at ${state.scored} scored (candidate lead ${countLead}, ${ppLead.toFixed(1)}pp)`,
    };
  }
  const trigger = state.scored >= hardScored
    ? `${state.scored} scored dumps` : `${Math.floor(ageDays)} days`;
  if (countLead > 0) {
    return {
      action: 'promote',
      reason: `hard decision (${trigger}): candidate strictly ahead +${countLead} fully-correct (${(acc.shadow * 100).toFixed(1)}% vs ${(acc.live * 100).toFixed(1)}%)`,
    };
  }
  return {
    action: 'discard',
    reason: countLead === 0
      ? `hard decision (${trigger}): tie ${state.shadowFullyCorrect}-${state.liveFullyCorrect} fully-correct — tie keeps live, candidate discarded`
      : `hard decision (${trigger}): candidate behind by ${-countLead} fully-correct — live kept, candidate discarded`,
  };
}

/**
 * Apply one scored dump (user confirm/correction = truth) and run the
 * decision. Promotion requires the exact validated candidate version supplied
 * by trusted release code. Live traffic supplies no approval. Throws on cross-user contamination.
 */
export function applyScoredDump(
  state: ShadowState,
  score: { userId: string; live: ProposalScore; shadow: ProposalScore },
  now: Date = new Date(),
  validatedCandidate: string | null = null,
): { state: ShadowState; decision: ShadowDecision } {
  if (score.userId !== state.userId) {
    throw new Error('shadow score user mismatch — corrections/scores are strictly personal, never pooled');
  }
  if (state.status !== 'shadowing') {
    return { state, decision: { action: 'continue', reason: 'no shadow comparison running' } };
  }
  const next: ShadowState = {
    ...state,
    scored: state.scored + 1,
    liveFullyCorrect: state.liveFullyCorrect + (score.live.fullyCorrect ? 1 : 0),
    shadowFullyCorrect: state.shadowFullyCorrect + (score.shadow.fullyCorrect ? 1 : 0),
    liveTypeCorrect: state.liveTypeCorrect + (score.live.typeCorrect ? 1 : 0),
    shadowTypeCorrect: state.shadowTypeCorrect + (score.shadow.typeCorrect ? 1 : 0),
  };
  const decision = decideShadow(next, now);
  if (decision.action === 'promote' && next.shadowVersion !== validatedCandidate) {
    return { state: next, decision: { action: 'continue', reason: 'candidate awaits independent validation' } };
  }
  if (decision.action === 'promote' && next.shadowVersion) {
    next.history = [...next.history, next.liveVersion];
    next.liveVersion = next.shadowVersion;
    next.shadowVersion = null;
    next.status = 'promoted';
    next.decidedAt = now.toISOString();
    next.decisionReason = decision.reason;
  } else if (decision.action === 'discard') {
    next.shadowVersion = null;
    next.status = 'discarded';
    next.decidedAt = now.toISOString();
    next.decisionReason = decision.reason;
  }
  return { state: next, decision };
}

/** Roll live back to the previous version. History is preserved. */
export function rollbackShadow(state: ShadowState, now: Date = new Date()): ShadowState {
  const previous = state.history[state.history.length - 1];
  if (!previous) throw new Error('no previous model version recorded — nothing to roll back to');
  return {
    ...state,
    liveVersion: previous,
    shadowVersion: null,
    status: 'idle',
    history: [...state.history.slice(0, -1), state.liveVersion],
    decidedAt: now.toISOString(),
    decisionReason: `rolled back from ${state.liveVersion} to ${previous}`,
  };
}

/** Start shadowing a new candidate against the current live version. */
export function startShadow(
  state: ShadowState,
  candidateVersion: string,
  now: Date = new Date(),
): ShadowState {
  if (!knownModelVersion(candidateVersion)) throw new Error(`unknown model version: ${candidateVersion}`);
  if (candidateVersion === state.liveVersion) throw new Error('candidate is already the live version');
  return {
    ...state,
    shadowVersion: candidateVersion,
    status: 'shadowing',
    startedAt: now.toISOString(),
    scored: 0,
    liveFullyCorrect: 0,
    shadowFullyCorrect: 0,
    liveTypeCorrect: 0,
    shadowTypeCorrect: 0,
    decidedAt: null,
    decisionReason: null,
  };
}

// A registered candidate is available for shadow evaluation. A release must
// explicitly add it to the live approval policy and database constraint.
function approvedLiveVersion(version: unknown): version is string {
  return version === LIVE_BASELINE_VERSION;
}

/** DB row (dump_model_state) <-> ShadowState. */
export function stateFromRow(row: Record<string, unknown> | null, userId: string): ShadowState {
  if (!row) return initialShadowState(userId);
  const base = initialShadowState(userId);
  const live = approvedLiveVersion(row.live_version) ? row.live_version : base.liveVersion;
  const shadow = knownModelVersion(row.shadow_version) ? (row.shadow_version as string) : null;
  const status = (['shadowing', 'promoted', 'discarded', 'idle'] as const)
    .includes(row.status as ShadowStatus) ? (row.status as ShadowStatus) : 'idle';
  return {
    userId,
    liveVersion: live,
    shadowVersion: status === 'shadowing' ? shadow : null,
    status: status === 'shadowing' && !shadow ? 'idle' : status,
    startedAt: typeof row.started_at === 'string' ? row.started_at : null,
    scored: Number(row.scored ?? 0),
    liveFullyCorrect: Number(row.live_fully_correct ?? 0),
    shadowFullyCorrect: Number(row.shadow_fully_correct ?? 0),
    liveTypeCorrect: Number(row.live_type_correct ?? 0),
    shadowTypeCorrect: Number(row.shadow_type_correct ?? 0),
    history: Array.isArray(row.history) ? row.history.filter(approvedLiveVersion) : [],
    decidedAt: typeof row.decided_at === 'string' ? row.decided_at : null,
    decisionReason: typeof row.decision_reason === 'string' ? row.decision_reason : null,
  };
}

export function stateToRow(state: ShadowState) {
  return {
    user_id: state.userId,
    live_version: state.liveVersion,
    shadow_version: state.shadowVersion,
    status: state.status,
    started_at: state.startedAt,
    scored: state.scored,
    live_fully_correct: state.liveFullyCorrect,
    shadow_fully_correct: state.shadowFullyCorrect,
    live_type_correct: state.liveTypeCorrect,
    shadow_type_correct: state.shadowTypeCorrect,
    history: state.history,
    decided_at: state.decidedAt,
    decision_reason: state.decisionReason,
    updated_at: new Date().toISOString(),
  };
}
