import { clauses } from './clauses';
import { frame, mentions } from './frames';
import { resolve, moneyTypes } from './resolve';
import { dumpCalendarAnchor, resolveDumpTimezone, type DumpCorrection, type SortDumpOptions } from '../dump-sorter';

export function interpret(text:string, now:Date | null, corrections:DumpCorrection[]=[], options:SortDumpOptions={}) {
  const timezone=resolveDumpTimezone(options.timezone);
  const anchor=dumpCalendarAnchor(now ?? new Date(0),timezone);
  const modelOnly={model:options.model};
  const memory=corrections.filter(c=>!moneyTypes.has(c.correctedType) && !moneyTypes.has(c.proposedType));
  const frames=clauses(text).map(frame);
  const held:string[]=[];
  const events: ReturnType<typeof resolve>[]=[];
  for (const f of frames) {
    const prev=events.at(-1);
    if (prev && f.link==='condition') {
      events.pop();
      if (!f.money.length && !prev.f.money.length) {
        held.push('Conditional action kept for review. No unconditional task was created.');
        continue;
      }
    }
    if (prev && prev.role==='origination' && /^(?:and )?(?:i )?(?:must|will|have to) (?:repay|pay .*back)\b/i.test(f.raw)) {
      prev.p.raw=text.slice(prev.f.start,f.end);
      continue;
    }
    if (prev && prev.f.attributed && /(?:said|says|reported)$/i.test(prev.f.raw) && f.attributed) {
      f.speaker=prev.f.speaker;
      f.actor=f.speaker;
      events.pop();
    }
    if (prev && f.link==='correction') {
      events.pop();
      if (/^no$/i.test(f.raw)) continue;
    }
    if (prev && /^(?:but )?(?:couldn't|couldn’t|scratch that|cancel that|never mind)/i.test(f.raw)) {
      events.pop();
      continue;
    }
    if (f.negative && !f.attributed && !/\b(not sure|not confirmed|not yet decided)\b/i.test(f.raw)) continue;
    if (prev && f.link==='continuation' && /\b(?:said|says|reported|wrote)$/i.test(prev.f.raw)) {
      f.attributed=true;
      f.speaker=prev.f.actor;
      f.actor='owner';
      f.start=prev.f.start;
      f.raw=text.slice(prev.f.start,f.end);
      events.pop();
    }
    // A bare amount can inherit a completed payment only across the
    // immediately adjacent conjunction. Never infer NGN after foreign money.
    if (prev && prev.f.id+1===f.id && f.link==='continuation' &&
        prev.p.type==='expense' && prev.p.currency==='NGN' && prev.p.amount &&
        !prev.block && !prev.ask && prev.f.actor==='owner' && !prev.f.attributed &&
        prev.f.modality==='actual' && !prev.f.negative && !f.negative && !f.attributed &&
        /^(?:paid|spent|pay)$/.test(prev.f.predicate ?? '') &&
        /^\s+(and|plus)\s+$/i.test(text.slice(prev.f.end,f.start)) &&
        /^\d[\d,.]*\s+for\s+[a-z]/i.test(f.raw)) {
      f.money=mentions(f,true);
    }
    const elliptical=!!prev && prev.p.type==='expense' && !!f.money.length &&
      /^(?:NGN\s*|[₦$£€])?\d[\d,.]*k?\s+(?:for|on)\b/i.test(f.raw);
    if (elliptical) f.predicate='pay';
    const event=resolve(f,anchor,modelOnly,memory,elliptical);
    if (!now && (event.p.date || /\b(today|yesterday|tomorrow|next|this)\b/i.test(f.raw))) {
      event.p.date=null;
      event.p.dateCertainty='unknown';
      event.ask='Supply the capture date and timezone before resolving this date.';
    }
    if (prev && prev.f.modality==='conditional' && f.link==='continuation') {
      event.block='Clarify whether the condition applies to this action too.';
    }
    if (prev?.role==='obligation' && event.p.type==='expense' && !/\b(for|on)\b/i.test(f.raw)) {
      event.role='installment';
      event.block=prev.block='Settle the linked installment in Wealth to avoid counting the payment twice.';
    }
    if (f.link==='correction') event.block='Review the replacement details before recording a corrected event.';
    events.push(event);
  }
  // Equal prices alone are insufficient evidence of a duplicate.
  const seen=new Map<string,typeof events[number]>();
  const duplicateCue=/\b(?:duplicate|(?:typed|entered|recorded|sent) twice|same (?:trip|payment|purchase))\b/i.test(text);
  for (const event of events) {
    if (!event.p.amount || (!moneyTypes.has(event.p.type) && event.role!=='contribution')) continue;
    const key=JSON.stringify([event.p.type,event.p.amount,event.p.currency,event.p.date]);
    const prior=seen.get(key);
    if (prior && (duplicateCue || prior.f.raw.toLowerCase()===event.f.raw.toLowerCase())) {
      prior.block=event.block='Possible repeated transaction. Verify the original before entering it once in Wealth.';
    }
    seen.set(key,event);
  }
  const cards=events.map(({p,f,role,block,ask,clockTime})=>{
    const question=block || ask;
    const disposition=block ? 'blocked' : ask ? 'clarify' : 'confirm';
    return {...p, question, needsReview:!!question || p.needsReview,
      semantic:{version:2, disposition,role,frame:f,
        temporal:{clockTime,date:p.date,certainty:p.dateCertainty,role:p.dateRole,frequency:p.frequency,
          validity:role==='cap' ? f.raw.match(/\b(?:this|next|last) month\b/i)?.[0] : undefined},
        capturedAt:now?.toISOString() ?? null,timezone}};
  });
  const clear=cards.filter(c=>!c.question).length;
  return {frames,cards,held,decision:!cards.length ? (held.length ? 'review' : 'no_action') : !clear ? 'review' : clear===cards.length && !held.length ? 'propose' : 'partial_review'};
}

// The server rebuilds the evidence from the owner's capture before accepting edits.
export function filingError(card: ReturnType<typeof interpret>['cards'][number], edit: {
  correctedType?: string; amount?: number|null; category?: string; direction?: string; debtKind?: string;
  debtMovement?: string; counterparty?: string;
}) {
  const {semantic:s}=card;
  const type=edit.correctedType ?? card.type;
  const explicitDebtResolution = type==='debt' && (
    (s.role==='balance' && edit.debtMovement==='existing') ||
    (s.role==='origination' && edit.debtMovement==='new')
  );
  if (s.disposition==='blocked' && !explicitDebtResolution) return card.question || 'This operation cannot be filed here.';
  if (s.frame.actor !== 'owner' && ['task','goal','assignment'].includes(type))
    return 'This action belongs to another person and cannot be filed as the owner’s record.';
  if (type==='debt') {
    if (s.frame.actor!=='owner' || s.frame.negative || s.frame.attributed || s.frame.modality==='conditional')
      return 'No confirmed owner debt event is available to file.';
    if (!['liability','receivable'].includes(edit.debtKind ?? card.debtKind ?? ''))
      return 'Choose whether you owe this money or it is owed to you.';
    if (!['existing','new'].includes(edit.debtMovement ?? ''))
      return 'Confirm whether this is an existing debt or new money that has moved.';
    if (!(edit.counterparty ?? card.counterparty)?.trim()) return 'Add who this debt is with before confirming.';
  }
  const savings=s.role==='target' || s.role==='contribution';
  const financial=moneyTypes.has(card.type) || savings;
  if (savings && (card.type!=='goal' || s.frame.actor!=='owner' ||
    (s.role==='contribution' ? s.frame.modality!=='actual' : !['actual','planned'].includes(s.frame.modality))))
    return 'Review the savings intention and target in Wealth.';
  if (type!==card.type && (financial || moneyTypes.has(type as typeof card.type) || s.frame.attributed))
    return 'This change would alter who moved money or its purpose. Review the original capture.';
  if (type==='budget' || edit.category==='savings' || edit.category==='savings_target' ||
    (!savings && (card.category==='savings' || card.category==='savings_target')))
    return 'Use Wealth to confirm the linked financial operation.';
  if (edit.direction && edit.direction!==card.direction) return 'The payment direction conflicts with the capture.';
  if (financial) {
    const value=edit.amount===undefined ? card.amount : edit.amount;
    if (!value || !Number.isFinite(value) || Number(value.toFixed(2))!==value || value>100000000)
      return 'Enter a positive amount with at most two decimal places.';
    if (card.currency && card.currency!=='NGN') return 'Use Wealth for foreign currency.';
    if (s.frame.negative || s.frame.attributed || s.frame.modality==='conditional') return 'No verified owner transaction.';
  }
  if (type==='debt') {
    const value=edit.amount===undefined ? card.amount : edit.amount;
    if (!value || !Number.isFinite(value) || Number(value.toFixed(2))!==value || value>100000000)
      return 'Enter a positive amount with at most two decimal places.';
    if (card.currency && card.currency!=='NGN') return 'Use Wealth for foreign currency.';
  }
  return null;
}
