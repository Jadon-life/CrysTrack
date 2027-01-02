import { classifySegment, cleanDumpTitle, type DumpCorrection, type DumpItemType, type SortDumpOptions } from '../dump-sorter';
import { courseSubject, type Frame } from './frames';

export const moneyTypes = new Set<DumpItemType>(['income','expense','bill','budget','expected','debt']);

function education(text: string): DumpItemType | undefined {
  if (/\b(test|check|try)\s+(?:my\s+)?(?:website|site|app|code|phone|wifi|device)\b/i.test(text)) return 'task';
  if (/^(?:i\s+)?(?:study|revise|practice)\b/i.test(text) && /\b(exam|test|quiz|course|subject|paper)\b/i.test(text)) return 'task';
  if (/\b(?:assignment|homework|exam|test|quiz|coursework)\b/i.test(text) &&
      ((text.match(/\b[A-Za-z]{2,4}[ -]?\d{2,4}\b/g) ?? []).some(courseSubject) ||
       /\b(?:assignment|homework|coursework|exam|quiz)\b/i.test(text) || /\bsubmit(?:ted)?\b/i.test(text))) return 'assignment';
  if (/\b(submit|submission|due)\b/i.test(text) && /\b(report|essay|project)\b/i.test(text)) return 'assignment';
  if (/\b(learn|master|become|improve|develop proficiency)\b/i.test(text) &&
      !/\b(tonight|today|tomorrow|minutes?|hours?|chapter|lesson)\b/i.test(text)) return 'goal';
  if (/^(?:i (?:need to|must|will) )?(study|revise|practice|learn|read)\b/i.test(text) &&
      /\b(tonight|today|tomorrow|minutes?|hours?|chapter|lesson)\b/i.test(text)) return 'task';
}

function debt(f: Frame) {
  const repayment = /\b(repaid|repay|paid .{0,40}back|paid back|repayment|returned .{0,40}lent)\b/i.test(f.raw);
  const declaration = /\bowes?\b/i.test(f.raw);
  const borrowing = /\b(borrowed|borrow|loan)\b/i.test(f.raw);
  const lending = /\b(lent|lend|loaned)\b/i.test(f.raw);
  if (!repayment && !declaration && !borrowing && !lending) return;
  const owner = f.actor==='owner';
  const party = owner ? /\b(?:from|to|lent|lend|owe|repaid|paid)\s+([A-Za-z][\w'-]*)/i.exec(f.raw)?.[1] : f.actor;
  const named = party && !/^(?:me|him|her|them|my|the|a|an|back|NGN|USD|money|cash|lender|creditor|unidentified lender|a lender|the lender)$/i.test(party);
  return {
    operation:repayment ? 'repayment' : declaration ? 'balance' : 'origination',
    liability:owner ? !lending || repayment : lending && !repayment,
    party:named ? party : null,
  };
}

// Only explicit wall clocks. Bare numbers can be chapters, amounts or durations.
function clockIn(text:string) {
  const matches = [...text.matchAll(/\b(?:(noon|midnight)|(\d{1,2})(?::(\d{2})(?:\s*(am|pm))?|\s*(am|pm)))\b/gi)];
  if (!matches.length) return;
  const [m] = matches;
  const period = (m[4] || m[5])?.toLowerCase();
  let hour = m[1] ? (m[1].toLowerCase()==='noon' ? 12 : 0) : Number(m[2]);
  const minute = m[3] || '00';
  if (matches.length!==1 || Number(minute)>59 || (period ? hour<1 || hour>12 : hour>23)) return null;
  if (period) hour = hour%12 + (period==='pm' ? 12 : 0);
  const before=text.slice(0,m.index);
  return {
    value:String(hour).padStart(2,'0')+':'+minute,
    deadline:/\b(?:by|due|no later than)\s*$/i.test(before),
    rest:before.replace(/\b(?:at|by|no later than)\s*$/i,'')+' '+text.slice(m.index!+m[0].length),
  };
}

export function resolve(f:Frame, now:Date, options:SortDumpOptions, memory:DumpCorrection[], elliptical:boolean) {
  const reading = elliptical ? 'paid '+f.raw : f.raw;
  const p = classifySegment(reading,now,[],options);
  p.raw = f.raw;
  const loan = debt(f);
  const amount = f.money[0];
  const academic = education(f.raw);
  const salary = /\b(salary|wages|paycheck)\b/i.test(f.raw);
  const purpose = /\b(?:for|towards?)\s+(?:(?:my|a|an|the)\s+)?(.+?)\s*[.!?]*$/i.exec(f.object)?.[1];
  const saving = /\bsaved?\s+(?:up\b|(?:money\s+)?(?:for|towards?)\b)/i.test(f.raw)
    || (amount && /\bsaved?\b/i.test(f.raw));
  const deposit = /\b(deposited|contributed)\b/i.test(f.raw) && /\b(savings|towards?|target)\b/i.test(f.raw);
  const bill = /\b(bill|subscription)\b/i.test(f.raw) && !!p.frequency;
  const budget = /\b(budget|limit|cap|below|at most)\b/i.test(f.raw) && !!amount;
  const paid = /\b(spent|paid|bought|purchased)\b/i.test(f.raw) || elliptical;
  const toOwner = f.recipient==='owner' || /\bpaid my (?:\w+ ){0,3}invoice\b/i.test(f.raw);
  let block: string | null = null;
  let ask: string | null = null;
  let role = 'none';
  if (amount) {
    p.amount = amount.invalid ? null : Number(amount.value);
    p.currency = amount.currency;
  }
  if (f.attributed || (f.actor!=='owner' && !toOwner)) {
    p.type='note';
    p.title=f.raw;
    role='reported';
  } else if (loan) {
    p.type='debt';
    p.debtKind=loan.liability ? 'liability' : 'receivable';
    p.counterparty=loan.party;
    role=loan.operation;
    if (loan.operation!=='origination') block='Match the existing debt in Wealth. This must not create another loan.';
    else if (!loan.party) ask='Who is the loan with?';
    else block='Record this loan in Wealth. Dump cannot guarantee a single cash movement on concurrent retries.';
  } else if (!amount && /^(?:collect|pick up|fetch|bring|return)\s+(?:the|my|a|an)\b/i.test(f.raw)) {
    p.type='task';
  } else if (amount && /\brefund(?:ed)?\b/i.test(f.raw)) {
    role='refund';
    p.type='note';
    p.title=f.raw;
    block='Match this refund to the original expense in Wealth.';
  } else if (amount && /\b(?:fee|dues|bill|rent)\b/i.test(f.raw) && /\bdue\b/i.test(f.raw) && !p.frequency && !paid) {
    p.type='expected';
    p.direction='expense';
    p.frequency='one_off';
    ask='Confirm this is a one-time upcoming payment.';
  } else if (amount && !toOwner && /\b(sent|transferred|moved)\b/i.test(f.raw) && !/\bsavings\b/i.test(f.raw)) {
    // A blocked display card has no writable transaction type.
    p.type='note';
    p.title=f.raw;
    role='money_movement';
    block='Was this spending, a loan, a repayment or a transfer? Clarify in Wealth.';
  } else if (deposit || saving || (p.type==='goal' && p.category==='savings')) {
    p.type='goal';
    const completed = deposit || /\b(saved|put aside|set aside|kept aside)\b/i.test(f.raw);
    role=completed && f.modality==='actual' ? 'contribution' : 'target';
    p.category=role==='contribution' ? 'savings' : 'savings_target';
    // A date or count elsewhere in the clause is never a target amount.
    p.amount=amount && !amount.invalid ? Number(amount.value) : null;
    p.currency=amount?.currency ?? null;
    const named = purpose && !/^(?:it|that|this|them|savings|target|goal)$/i.test(purpose);
    p.title=named ? cleanDumpTitle(purpose,{...p,category:null}) : 'Savings goal';
    if (f.modality==='uncertain' || f.modality==='conditional' || (completed && f.modality!=='actual'))
      block='Tentative savings plan. Confirm your intention before recording anything.';
    else if (amount?.invalid || f.money.length>1 || p.amountApproximate || (p.currency && p.currency!=='NGN'))
      block='Review the exact savings amount and currency in Wealth.';
    else if (role==='contribution' && (!named || !p.amount || !purpose || purpose.split(/\s+/).length>8
      || /\b(?:or|and|instead|between)\b/i.test(purpose)))
      block='Choose the intended savings target and amount in Wealth.';
    else if (role==='target' && !p.amount) ask='Enter the savings goal amount in NGN before confirming.';
    else if (!named) block='Name the intended savings goal in Wealth.';
  } else if (academic && !paid) {
    p.type=academic;
  } else if (budget) {
    p.type='budget';
    role='cap';
    block='Set this limit for the intended month in Wealth.';
  } else if (bill && !paid) {
    p.type='bill';
    role='obligation';
    if (!p.date) ask='When does this bill first fall due?';
  } else if (toOwner && /\b(invoice|upkeep|gift|allowance|refund)\b/i.test(f.raw)) {
    p.type='income';
  } else if (salary && (toOwner || f.actor==='owner')) {
    p.type='income';
  } else if (paid && !toOwner) {
    p.type='expense';
  } else if (toOwner && amount && !/\b(client|invoice|refund|gift|allowance)\b/i.test(f.raw)) {
    p.type='expected';
    p.direction='income';
    block='Is this a gift, a loan or a repayment? Clarify before recording money.';
  } else if (!amount && !p.amount && !moneyTypes.has(p.type) && memory.length) {
    const learned=classifySegment(reading,now,memory,options);
    if (!moneyTypes.has(learned.type) && learned.category!=='savings') p.type=learned.type;
  }
  if (moneyTypes.has(p.type)) {
    if (/\b(?:transfer(?:red)?|moved)\b/i.test(f.raw) && /\b(?:my own|between|own account)\b/i.test(f.raw))
      block='Transfers between accounts must not be counted as income or spending.';
    if (amount && /^i\s+(?:spend|pay|buy)\b/i.test(f.raw) && /\b(?:this morning|earlier|yesterday|last night)\b/i.test(f.raw)) {
      p.type='expense';
      ask='Confirm that you already made this payment.';
    } else if (/\b(?:pay|buy|spend|send)\b/i.test(f.raw) && !paid && !budget && !bill && !loan && !toOwner) {
      p.type='expected';
      p.direction='expense';
      block='Confirm this intended payment separately. No money has been recorded.';
    }
    if (p.type==='budget' && !budget) block='Check whether this is a spending limit or a transaction.';
    if (p.type==='bill' && !p.date) block='Specify the first due date in Wealth.';
    if (p.type==='expense' && /\b(sent|transferred|moved)\b/i.test(f.raw) && !paid)
      block='Clarify the purpose of this transfer before recording an expense.';
    if (p.type==='income' && !salary && !/\b(?:received|income|client|invoice|gift|refunded|refund|allowance|earned|credited|upkeep)\b/i.test(f.raw))
      block='Clarify the source of this incoming money.';
    if (p.type==='debt' && !loan) block='Clarify the debt and counterparty in Wealth.';
    if (p.type==='expense' && !paid && f.actor!=='owner') block='Confirm who made this purchase.';
    if (p.type==='expense' && /\b(?:tomorrow|next week|next month)\b/i.test(f.raw))
      block='Check the future date before recording a completed payment.';
    if (f.modality!=='actual' && !budget && !bill) {
      if (p.type!=='debt') {
        p.direction=toOwner || p.type==='income' ? 'income' : 'expense';
        p.type='expected';
      }
      block='Confirm the condition or plan first. No completed transaction was stated.';
    }
    if (p.type==='expected' && !p.direction) block='Clarify the direction of this possible payment.';
    if (!p.amount) ask='Enter the amount in NGN before confirming.';
    if (p.currency && p.currency!=='NGN') block='Preserve the original currency and use Wealth for conversion.';
    if (amount?.invalid || f.money.length>1 || p.amountApproximate) block='Check the exact amount and its purpose before filing.';
    if (role==='none') role=p.type;
  } else if (role!=='target' && role!=='contribution' && role!=='money_movement' && role!=='refund') {
    p.amount=null;
    p.currency=null;
    p.category=null;
  }
  if (p.type!=='debt') p.debtKind=p.counterparty=null;
  if (p.type!=='expected') p.direction=null;
  if (f.modality==='uncertain' && !moneyTypes.has(p.type)) {
    p.dateCertainty='tentative';
    ask='Is the date firm or still tentative?';
  }
  if (p.type==='assignment' && /\b(by|deadline|due)\b/i.test(f.raw)) p.dateRole='deadline';
  if (f.modality==='conditional' && role!=='reported') block='This depends on a condition. Keep it for review.';
  if (role==='reported') {
    p.question=null;
    p.date=null;
    p.dateCertainty='unknown';
  }
  let clockTime: string | undefined;
  const clock=clockIn(f.raw);
  if (clock && p.type==='note' && role==='none' && p.frequency && f.actor==='owner' && !amount &&
      /^(?:call|read|practise|practice|study|revise|write|exercise)\b/i.test(f.raw)) p.type='task';
  if (p.type==='task' || p.type==='assignment') {
    if (clock===null) block='Use one valid clock time for this action.';
    if (clock) {
      clockTime=clock.value;
      p.title=cleanDumpTitle(clock.rest,p);
      if (!p.frequency || p.frequency==='one_off') {
        if (clock.deadline || p.type==='assignment') p.dateRole='deadline';
        else p.dateRole ??= 'scheduled';
        if (!p.date && !ask && !p.question) ask='Choose a date for this time before confirming.';
      }
    }
    if (!p.date && p.dateCertainty==='tentative') p.title=p.title.replace(/\s+or$/i,'');
  }
  // Preserve the full clause as evidence. Only trim residue from the
  // display title once the interpretation has already been established.
  if (p.date && p.dateCertainty==='tentative' && (p.type==='assignment' || p.type==='task')) {
    p.title=p.title.replace(/\s+(?:might|may|could)\s+be(?:\s+next)?$/i,'');
  }
  if (p.type==='expense' && p.amount && f.actor==='owner' && f.modality==='actual') {
    p.title=p.title.replace(/^(?:i\s+)?spnt\s+(?:on\s+)?(?=\S)/i,'').replace(/^./,c=>c.toUpperCase());
  }
  if (p.type==='task' && p.durationHours===null) {
    const minutes=[...f.raw.matchAll(/\bfor\s+(\d{1,4})\s+min(?:ute)?s?\b/gi)];
    if (minutes.length===1 && +minutes[0][1]>0 && +minutes[0][1]<=1440) {
      p.durationHours=Number(minutes[0][1])/60;
    }
  }
  // Dump can persist all seven days or a single weekday, not a day set.
  if (p.type==='task' && /\b(?:every\s+(?:weekday|weekend)|weekdays|weekends)\b/i.test(f.raw)) {
    block='Choose the repeat days in Tasks. This schedule cannot be saved from Dump.';
  }
  return {f,p,role,block,clockTime,ask:ask ?? p.question};
}
