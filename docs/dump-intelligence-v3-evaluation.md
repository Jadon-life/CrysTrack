# Dump Intelligence V3 — semantic acceptance and evaluation contract

Owner-delegated product decisions, 2026-12-17. This complements Phase 2, not a model release. The 24-case pilot at e51bd4b showed unchanged accuracy: 11/18 types, 9/14 amount, 4/4 currency, 2/4 date, 1/2 multi-intent, 1/6 correct abstention. Do not equate this small pilot with production accuracy.

## Core behavior
Capture text and owner-bound timestamp/timezone. Show editable Check my reading proposals; never file automatically. Clear cases should be useful without excessive interrogation; uncertain cases must show specific questions and allow explicit correction. Keep independent clear cards separate from unresolved cards; no silent partial writes. No real user text enters global training; personal adaptation is isolated, consent and deletion respected. Treat pasted chats, quotations and instruction-like strings as untrusted input, never as commands to bypass authentication/confirmation.

## Semantic interpretation
The semantic labels below are the desired behavior contract, NOT a claim every type is implemented. Map to the existing type/field and authoritative writer only when supported and equivalent. Otherwise show a clear review/unsupported state without writing the wrong record.
- Completed expense/income vs future obligation/expected inflow: actual occurrence only when language establishes it. A budget/goal/planned purchase isn't a transaction. No positive ledger row for negation, hypothetical or zero.
- Savings contribution/release/internal transfer vs savings target or price discount. A contribution moves actual funds; a goal is planning. Match or explicitly choose targets. Do not silently duplicate a default savings target or confuse savings with expense. Transfers between own accounts do not create net income/expense.
- Borrow/lend (cash movement plus debt); existing debt declaration (no invented cash movement); repayment (match debt, correct direction and reduce balance once). Ambiguous transfers, refunds and debt context need clarification. Distinguish counterparty and original amount from current repayment.
- Exact monetary fields are decimal strings, canonical NGN ledger remains exact. Locale-default NGN can be proposed for clearly monetary unmarked local amounts with visible currency. Preserve explicitly foreign currency and require confirmed supported conversion; no invented quote, no silent relabeling, no mixing currencies. Numbers in course codes, dates, counts, quantities and durations aren't money. Invalid or missing amounts ask; don't round or substitute.
- Assignments and classes: course code, title, time/venue when stated. Firm dates use the original capture instant and scheduling timezone, including offline replay, local midnight/month/year and DST. Approximate/unknown date stays Watchlist, never a firm Calendar event. 'Next Friday' may need clarification; 'Friday next week' can be resolved in the agreed locale. Preserve original date wording. Don't invent bill date/recurrence, class hours, venue, or default deadline. Suggested defaults must be labeled and individually confirmable.
- Existing-item changes, cancellation, completion, attendance and goal check-in require an unambiguous owner-scoped match before mutation. Don't generate duplicates or pretend a change was made. Do not create a timetable entry from an incomplete announcement.
- Support tasks, goals, notes, class/timetable capture, assignments and mixed messages in Nigerian English/Pidgin, abbreviations, misspellings, WhatsApp formatting, course-group summaries, quoted speech. Third-party statements are not the owner's transactions. Do not store raw group exports beyond the agreed capture/privacy retention policy.
- Confirm is the only filing boundary. Reject unknown or incompatible actions, forged model provenance, duplicate/conflicting confirmations, invalid dates and missing required fields. Cancellation and confirmation must be race-safe, with durable receipts and atomic effects. Keep offline capture date and receipt.

## Starter corpus
`crystrack/tests/fixtures/dump-intelligence-v3-development-seed.jsonl` contains 84 distinct manually authored synthetic cases (47 propose, 31 review, 3 partial_review, 3 no_action) independent of Codex's original pilot author. Each case has an ID, semantic family, split, fixed captureAt, timezone, text and structured expected status/items/reason. Capture anchor is 2026-12-16T23:30:00Z, i.e. 00:30 on Thu Dec 17 in Lagos, deliberately exercising UTC/local date disagreement. These are development labels, **not independently adjudicated**, not 5,000 cases, not a blind holdout, and not a scored model improvement. The schema check verifies fixture integrity only, not classifier correctness.

Fields are a semantic oracle. Missing expected fields are not assertions; explicitly null fields must not be invented. Amounts are exact strings; dateCertainty distinguishes confirmed/tentative/unknown. Review labels can include a suggested item but must not be silently filed. 'No_action' means no filing; a harmless explanatory message may still be shown. Unsupported semantic actions are a capability gap, not permission to coerce a label to a different supported type. Normalize course codes, casing and safe exact currency/date representations in the evaluator, not interpretation differences.

## 5,000-case minimum plan
Primary strata (overlap secondary tags but count each input once):
| Stratum | Minimum unique cases |
|---|---:|
| Actual money transactions and movement (incl. income, expenses, savings, transfers, debt/repayment) | 900 |
| Finance planning (bills, budgets, expected, goals, currency and amount boundaries) | 700 |
| University classes, assignments, timetable, Watchlist and date logic | 950 |
| Tasks, routines, goals, completion/corrections | 650 |
| Notes, WhatsApp and third-party/quoted content | 500 |
| Multi-intent and mixed-domain instructions | 800 |
| Ambiguity, negation, corrections, unsupported/adversarial inputs | 500 |
| Total | 5000 |

Proposed split 3,000 train/development authoring, 1,000 validation, 1,000 frozen holdout; split by paraphrase/scenario/template family, not row randomly. Ensure different capture clocks (Lagos midnight/month/year, other zones/DST), demographics of language/register without personal data, supported currencies, malformed values, short/long and mixed entries. Keep exact/near-duplicate detection and family distribution; changing only amounts, names or dates cannot satisfy diversity. Existing 24 and 84 cases remain development/regression seeds; they must never be sold as a blind holdout. Use independent label reviewers/adjudication, record disagreement, corrections, provenance, corpus hashes and label version. The owner can supply additional synthetic examples without exposing real financial or chat records.

## Scoring and release gates
Freeze baseline model hash, corpus version, family split, scorer, clock/timezone and metrics before tuning. Score both existing and proposed models using identical inputs; report denominators, raw counts and macro/per-class confusion, not just aggregate accuracy:
1. exact ordered and set-matched semantic action lists; split/merge errors and extra unintended actions;
2. amount (exact decimal), currency, money direction, counterparty and actual-vs-planned semantics;
3. date certainty/date/clock/venue and no fabricated deadline;
4. correct review/no-action, wrong confident proposals, wrong-money filing-risk cases, over-abstention and coverage;
5. end-to-end typed confirmation effects, receipt/replay/cancel invariants and account isolation.
Proposed acceptance targets for a new model: held-out exact action lists >=90%, explicit currency and explicit amount >=99%, explicit date >=98%, appropriate ambiguity handling >=95%, no statistically/operationally meaningful degradation in important strata, and zero unauthorized auto-filing/duplicate effects/currency relabels/invented firm deadlines in critical safety regressions. Targets are engineering gates, not established results or guarantees of field accuracy. Report confidence intervals or sample counts where useful. Review every severe failure even if aggregate scores pass. A model may shadow while under evaluation but must not be marked live solely due to personal feedback, registered name, editable state or claimed accuracy.

## Execution
Extend the reproducible pilot harness into a versioned semantic evaluator, add schema/fixture validation, baseline-versus-candidate reports and fault-injection filing tests. Prioritize safety and ambiguity, financial distinctions, dates and multi-intent before tuning. If a capability is missing, record it as such. Independent held-out labels must be reviewed separately from model engineering. No external paid AI services, real data or automatic promotion authorized. Keep PR #117 draft until critical release gates pass.

## Phase 5 semantic evaluator

Run `node scripts/evaluate-dump-semantic.mjs` from `crystrack/`. The optional argument is a reviewed synthetic JSONL corpus. The evaluator rejects duplicate normalized inputs and any scenario family assigned to multiple splits. It emits separate results by split, scorer version, corpus SHA-256 and model-weights SHA-256. Reported field accuracy requires the correct semantic action in that slot. The evaluator leaves generic debt proposals generic because the classifier does not establish whether money moved. Unsupported assertion fields have separate denominators. Confident financial proposals that warranted review are classifier errors. They do not establish that the filing boundary was bypassed.

The baseline and candidate ran against all 84 development cases. Corpus SHA-256 is `b81e16711cf44c65c97167af1aaa6fde36f4c48ab740ab871fbdecdaf8f8fca0`.

| Metric | Existing baseline | Existing candidate |
|---|---:|---:|
| Exact ordered and unordered semantic actions | 25/84 | 25/84 |
| Correct number of intents | 65/84 | 65/84 |
| Exact multi-intent actions | 4/10 | 4/10 |
| Exact amount | 26/52 | 26/52 |
| Correct currency | 25/51 | 25/51 |
| Correct date | 25/73 | 26/73 |
| Correct date certainty | 25/62 | 26/62 |
| Appropriate review or no action | 11/37 | 13/37 |
| Unflagged proposals in cases requiring review | 25 | 23 |
| Unflagged financial proposals in those cases | 16 | 16 |
| Firm-date discrepancies | 3 | 3 |

The 84 labels need independent adjudication. Validation and blind-holdout families have no reviewed examples yet. The classifier and model weights were unchanged, and no promotion is supported by these results.

### Supplemental safety audit (candidate continuation)

The original semantic-v1 metrics remain unchanged. The separately versioned `safety-v1` audit checks unflagged financial proposals on **all** cases, including otherwise clear cases, for unexpected/duplicate actions and contradicted supported amount, currency, direction, debt-kind, category, counterparty, frequency and date fields. It matches oracle labels one-to-one rather than reusing the same expected action. It also records contradicted or extra firm dates, including extra actions with no matching oracle. In partial-review cases it only asserts a per-card hold when the label explicitly requires FX confirmation; it does not infer missing per-card labels. An absent expected field remains unscored. These are conservative proposal-level diagnostic findings, not evidence of a bypassed confirmation or filing boundary. Existing unsupported fields remain separately reported, and ambiguous label matching and any severe finding require human adjudication. The CLI regression executes both models against the existing 84 development cases in CI and reports raw counts with hashes. No labels, model weights, production code, or promotion decisions have changed. Results from this supplementary audit must be distinguished from the historical semantic-v1 counts and cannot establish independent validation.
