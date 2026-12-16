'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  CircleDollarSign,
  HandCoins,
  PiggyBank,
  Plus,
  ReceiptText,
  ShieldCheck,
  Target,
  TrendingDown,
  TrendingUp,
  WalletCards,
} from 'lucide-react';
import { GlassCard } from '@/components/shared/glass-card';
import { Button } from '@/components/ui/button';
import { MoneyAmount } from '@/components/wealth/money-amount';
import { manualMoneyHint, editableMoney, moneyPresentation } from '@/lib/money-presentation';
import { RecurringBills } from '@/components/wealth/recurring-bills';
import { MonthlyBudgets } from '@/components/wealth/monthly-budgets';
import { CsvTools } from '@/components/wealth/csv-tools';
import { CreateModal } from '@/components/shared/create-modal';
import { EXPERIENCE_CONFIG } from '@/config/experience';
import { fetcher, isQueued, patch, post } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { suggestCategory } from '@/lib/wealth';
import { reportSchema, type WealthReport } from '@/lib/wealth-report';
import { decimal, kobo } from '@/lib/budget-money';
import { dayInTimezone } from '@/lib/today-progress';
import { AiDomainContent } from '@/components/ai/domain-insight-card';
import { CalmDisclosure } from '@/components/shared/calm-disclosure';
import { nextDailyBoundary } from '@/lib/today-streak';
import { useWealthCurrency } from '@/lib/wealth-currency';
import { sourceAmountToNgn, type InputMoneyCurrency } from '@/lib/wealth-input-currency';
import { isRestrictedPreview } from '@/lib/preview/mode';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { Gauge } from '@/components/prototype/scene';

const emptyData = {
  entries: [] as any[],
  week: undefined as WealthReport['week'],
  targets: [] as any[],
  debts: [] as any[],
  expectedFlows: [] as any[],
  summary: null as any,
  cashflow: [] as any[],
  reporting: null as any,
};

export default function WealthPage() {
  const [data, setData] = useState(emptyData);
  const [ledgerRevision,setLedgerRevision] = useState(0);
  const [showRecent, setShowRecent] = useState(false);
  const [flowDay, setFlowDay] = useState<string | null>(null);
  const [flowTab, setFlowTab] = useState<'expense'|'income'|'saving'>('expense');
  const readGeneration=useRef(0);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('');
  const { currency, setCurrency, rate, loadingRate } = useWealthCurrency();

  const [showEntry, setShowEntry] = useState(false);
  const [entryCurrency, setEntryCurrency] = useState<InputMoneyCurrency>('NGN');
  const expenseIntent = useRef<{key:string;id:string;date:string}|null>(null);
  const [showTarget, setShowTarget] = useState(false);
  const [showDebt, setShowDebt] = useState(false);
  const [showExpected, setShowExpected] = useState(false);
  const [repayingDebt, setRepayingDebt] = useState<any>(null);
  const [confirmingFlow, setConfirmingFlow] = useState<any>(null);
  const [selectedTarget, setSelectedTarget] = useState<any>(null);

  const [entry, setEntry] = useState({
    flowKind: 'expense',
    amount: '',
    date: '',
    source: '',
    category: '',
    note: '',
    targetId: '',
  });
  const [target, setTarget] = useState({ title: '', targetAmount: '', deadline: '', description: '' });
  const [debt, setDebt] = useState({ kind: 'receivable', counterparty: '', amount: '', dueDate: '', note: '' });
  const [expected, setExpected] = useState({
    direction: 'income',
    title: '',
    category: '',
    amountMin: '',
    amountMax: '',
    frequency: 'monthly',
    expectedOn: '',
    timingHint: '',
    note: '',
  });
  const [repaymentAmount, setRepaymentAmount] = useState('');
  const [actualAmount, setActualAmount] = useState('');

  const load = useCallback(async (_analyze = true) => {
    const generation=++readGeneration.current;
    setLoading(true);setData(emptyData);
    try {
      const nextData = reportSchema.parse(await fetcher('/api/wealth', { cache: 'no-store' }));
      if (generation!==readGeneration.current) return;
      setData({ ...nextData, week: nextData.week });setStatus('');
      setLedgerRevision(n=>n+1);
    } catch (error: any) {
      if(generation===readGeneration.current){setData(emptyData);setStatus('Wealth is temporarily unavailable. Refresh to verify your balances; no records were changed.');}
    } finally {
      if(generation===readGeneration.current)setLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const money = (value: number | string) =>
    moneyPresentation(value, currency, rate?.usdNgn, {}).text;

  const summary = data.summary;
  const series = useMemo(() => data.cashflow.map(m=>({...m,income:Number(m.income),expenses:Number(m.expenses),incomeExact:m.income,expensesExact:m.expenses})), [data.cashflow]);
  const categoryData = useMemo(() => (summary?.categoryPatterns || []).slice(0,5).map((item:any)=>({name:item.category,value:Number(item.current),exact:item.current})),[summary]);
  useEffect(()=>{const generationState=readGeneration;const refresh=()=>{if(document.visibilityState!=='hidden')void load(false);};window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);return()=>{window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh);generationState.current++;};},[load]);
  useEffect(()=>{if(!data.reporting)return;const t=setTimeout(()=>void load(false),nextDailyBoundary(data.reporting.timezone));return()=>clearTimeout(t);},[data.reporting,load]);


  const saveEntry = async () => {
    const normalized = sourceAmountToNgn(entry.amount, entryCurrency, rate?.usdNgn, rate?.stale);
    if (!normalized) throw new Error('Use a positive exact amount, or refresh the USD quote before saving.');
    const amount = Number(normalized.ngn);

    const key = JSON.stringify(entry);
    if (!expenseIntent.current || expenseIntent.current.key !== key) expenseIntent.current = {key,id:crypto.randomUUID(),date:entry.date || new Date().toISOString()};
    // Every money entry carries a stable receipt ID + fixed date, so an
    // offline replay is the same entry, never a second one (no double
    // counting for income/savings either, not just expenses).
    const saved = await post('/api/finance/entries', {
      ...entry,
      amount,
      note: entryCurrency === 'USD' ? [entry.note, `Source ${normalized.origin}, at $1 = ₦${normalized.quote} (reference quote at entry time)`].filter(Boolean).join(' · ') : entry.note,
      targetId: entry.targetId || null,
      date: expenseIntent.current.date,
      requestId: expenseIntent.current.id,
    });
    if (isQueued(saved)) setStatus('Saved on this device. It will sync automatically when the connection returns.');
    expenseIntent.current = null;
    setEntry({ flowKind: 'expense', amount: '', date: '', source: '', category: '', note: '', targetId: '' });
    setEntryCurrency('NGN');
    await load();
  };

  const saveTarget = async () => {
    await post('/api/finance/targets', {
      title: target.title,
      targetAmount: Number(target.targetAmount),
      deadline: target.deadline || null,
      description: target.description,
    });
    setTarget({ title: '', targetAmount: '', deadline: '', description: '' });
    await load();
  };

  const saveDebt = async () => {
    await post('/api/wealth/debts', {
      ...debt,
      amount: Number(debt.amount),
      dueDate: debt.dueDate || null,
    });
    setDebt({ kind: 'receivable', counterparty: '', amount: '', dueDate: '', note: '' });
    await load();
  };

  const repayDebt = async () => {
    if (!repayingDebt) return;
    await patch('/api/wealth/debts', {
      debtId: repayingDebt.id,
      amount: Number(repaymentAmount),
    });
    setRepayingDebt(null);
    setRepaymentAmount('');
    await load();
  };

  const saveExpected = async () => {
    await post('/api/wealth/expected', {
      ...expected,
      amountMin: Number(expected.amountMin),
      amountMax: expected.amountMax ? Number(expected.amountMax) : null,
      expectedOn: expected.expectedOn || null,
    });
    setExpected({
      direction: 'income',
      title: '',
      category: '',
      amountMin: '',
      amountMax: '',
      frequency: 'monthly',
      expectedOn: '',
      timingHint: '',
      note: '',
    });
    await load();
  };

  const confirmFlow = async () => {
    if (!confirmingFlow) return;
    await patch('/api/wealth/expected', {
      flowId: confirmingFlow.id,
      action: 'confirm',
      actualAmount: Number(actualAmount),
    });
    setConfirmingFlow(null);
    setActualAmount('');
    await load();
  };

  const categorySuggestion = suggestCategory(entry.source, data.entries);
  const categories = EXPERIENCE_CONFIG.wealth.categories;

  const openEntry = (flowKind: string) => {
    setEntry((current) => ({
      ...current,
      flowKind,
      category: flowKind.includes('saving')
        ? 'Savings'
        : current.category === 'Savings'
          ? ''
          : current.category,
    }));
    setShowEntry(true);
  };



  const balanceCard = (
    { label, value, icon: Icon, tone, note }: { label: string; value: any; icon: any; tone: string; note: string },
    className?: string,
  ) => (
    <GlassCard key={label} padding="md" className={className}>
      <div className="flex items-center justify-between">
        <Icon className={cn('w-5 h-5', tone)} />
        <span className="text-xs text-[var(--theme-text-muted)]">{currency}</span>
      </div>
      <p className="text-xs text-[var(--theme-text-muted)] mt-4">{label}</p>
      <div className="wealth-number text-xl sm:text-2xl font-semibold text-white mt-1 break-words"><MoneyAmount amount={value} currency={currency} rate={rate?.usdNgn} mode="summary" /></div>
      <p className="text-xs leading-relaxed text-[var(--theme-text-muted)] mt-1">{note}</p>
    </GlassCard>
  );

  const detailCards = [
    { label: 'Net cashflow', value: summary?.netSpendableFlow || 0, icon: summary?.netSpendableFlow >= 0 ? TrendingUp : TrendingDown, tone: summary?.netSpendableFlow >= 0 ? 'text-[#A9E4F7]' : 'text-[#A9E4F7]', note: 'Income − expenses − savings' },
    { label: 'Net position', value: summary?.netPosition || 0, icon: CircleDollarSign, tone: 'text-[#A9E4F7]', note: 'Available + saved + owed to you − owed' },
  ];

  const anchorDay = data.reporting?.today || new Date().toISOString().slice(0, 10);
  const ledgerZone = data.reporting?.timezone || 'UTC';
  const datedEntries = (data.week?.entries ?? data.entries as WealthReport['entries']).map(item => ({
    item, key: dayInTimezone(ledgerZone, new Date(item.date)).dateKey,
  }));
  const barDays = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(`${anchorDay}T12:00:00Z`); day.setUTCDate(day.getUTCDate() - (6 - i));
    const key = day.toISOString().slice(0, 10);
    const rows = datedEntries.filter(row => row.key === key && (row.item.flow_kind || row.item.type) === flowTab);
    const daily = data.week?.days[i];
    const total = daily ? kobo(daily[flowTab]) : rows.reduce((sum, row) => sum + kobo(row.item.amount), BigInt(0));
    return { label: i === 6 ? 'Today' : ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][day.getUTCDay()], total, key, rows };
  });
  const flowTotal = barDays.reduce((sum, day) => sum + day.total, BigInt(0));
  const maxFlow = barDays.reduce((max, day) => day.total > max ? day.total : max, BigInt(1));
  const selectedFlow = barDays.find(day => day.key === flowDay);
  const oldestEntry = datedEntries.at(-1)?.key;
  const fullWeek = Boolean(data.week) || !(data.reporting?.ledgerCount > datedEntries.length && (!oldestEntry || oldestEntry >= barDays[0].key));
  const completeRows = data.week ? data.week.days.reduce((sum, day) => sum + day.count, 0) <= data.week.entries.length : fullWeek;
  const recordRows = (selectedFlow?.rows ?? barDays.toReversed().flatMap(day => day.rows)).map(({ item }) => item);
  const flowLabel = { expense: 'Spending', income: 'Income', saving: 'Savings' }[flowTab];
  const flowRange = `${new Date(`${barDays[0].key}T12:00:00Z`).toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'})} – ${new Date(`${anchorDay}T12:00:00Z`).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})}`;
  return (
    <div className="arctic-secondary arctic-wealth space-y-4 pb-8">
      <div className="page-head">
        <span className="proto-eyebrow">Know where it goes</span>
        <h1>Money, counted.</h1>
        <p>Your balance, spending and savings. Clear enough to make the next decision.</p>
      </div>

      {summary && (
      <div className="ref-grid ref-grid--wealth">
        <section className="panel arctic-balance-panel" aria-label="Available balance">
          <div className="flex items-start justify-between gap-3">
            <p className="proto-eyebrow">Available balance</p>
            <div className="proto-segmented" aria-label="Wealth display currency">
              <button type="button" onClick={() => setCurrency('NGN')} aria-pressed={currency==='NGN'} className={currency === 'NGN' ? 'is-active' : ''}>₦</button>
              <button type="button" onClick={() => setCurrency('USD')} aria-pressed={currency==='USD'} className={currency === 'USD' ? 'is-active' : ''}>$</button>
            </div>
          </div>
          <p className="wealth-balance"><MoneyAmount amount={summary.availableBalance || 0} currency={currency} rate={rate?.usdNgn} mode="summary" /></p>
          <p className="balance-date sub">{new Date(`${anchorDay}T12:00:00Z`).toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'})} · {currency}</p>
          <p className="mt-5 text-sm"><span style={{color:'var(--muted)'}}>Safe to spend</span>&nbsp; <strong className="tabular-nums">{money(summary.safeToSpend || 0)}</strong></p>
          <p className="sub">After bills, expected spending &amp; due debt</p>
          <div className="wealth-actions">
            <button type="button" onClick={() => openEntry('income')} className="flex min-h-[52px] flex-1 items-center justify-center gap-2 rounded-2xl text-sm font-semibold" style={{background:'var(--accent)',color:'var(--accent-ink)'}}><Plus className="w-4 h-4" /> Add money</button>
            <button type="button" className="arctic-btn min-h-[52px]" onClick={() => openEntry('expense')}>Spent</button>
            <button type="button" className="arctic-btn min-h-[52px]" onClick={() => openEntry('saving')}>Save</button>
          </div>
          <div className="balance-footer border-t" style={{borderColor:'var(--line)'}}>
            <span style={{color:'var(--muted)'}}>Saved separately</span>
            <strong className="text-lg tabular-nums">{money(summary.savedBalance || 0)}</strong>
          </div>
        </section>

        <section className="panel arctic-money-chart" aria-label="Money moved">
          <div className="flex items-start justify-between gap-3">
            <div><h2>Money moved</h2><p className="sub">Last seven days</p><p className="sub">{flowRange}</p></div>
            <p className="money-period-total">{fullWeek ? money(decimal(selectedFlow?.total ?? flowTotal)) : '—'}</p>
          </div>
          <div className="filter-pills mt-5" role="group" aria-label="Money moved type">
            {([['expense','Spending'],['income','Income'],['saving','Savings']] as const).map(([key,label]) => (
              <button key={key} type="button" aria-pressed={flowTab===key} className={flowTab===key?'is-active':''} onClick={() => setFlowTab(key)}>{label}</button>
            ))}
          </div>
          {fullWeek ? <div className="money-chart-scroll"><div className="bar-chart money-bars" role="group" aria-label="Choose a day to see ledger entries">
            {barDays.map(d => (
              <button key={d.key} type="button" className="col" aria-pressed={selectedFlow === d}
                aria-label={`${d.label}, ${decimal(d.total)} Nigerian naira`} onClick={() => setFlowDay(flowDay === d.key ? null : d.key)}>
                <span className="money-bar-tip" aria-hidden="true">{money(decimal(d.total))}</span><span className="money-bar-track"><span className={`bar${selectedFlow === d ? ' today' : ''}`} style={{height:`${Math.max(4, Number(d.total * BigInt(104) / maxFlow))}px`}} /></span>
                <span className="lab" aria-hidden="true">{d.label}</span>
              </button>
            ))}
          </div></div> : <p className="mt-5 text-sm">The recent ledger is too full to show exact totals for all seven days.</p>}
          <div className="chart-caption flex items-center justify-between" style={{color:'var(--muted)'}}>
            <span>Whole week&nbsp; <strong style={{color:'var(--text)'}}>{fullWeek ? money(decimal(flowTotal)) : '—'}</strong></span>
            {selectedFlow ? <button type="button" className="arctic-btn" onClick={() => setFlowDay(null)}>Show whole week</button> : <span>Tap a bar to inspect</span>}
          </div>
        </section>
      </div>
      )}

      {status && <div className="rounded-xl border border-[var(--theme-border)] bg-black/25 px-4 py-3 text-sm text-white">{status}</div>}

      {isRestrictedPreview() && <p role="status" className="px-1 text-xs" style={{color:'var(--muted)'}}>Synthetic demonstration: the USD preview uses a fixed demo rate of ₦1,550 per $1, not a real or tradeable exchange rate. Amounts are entered in naira; demo finances are read-only.</p>}
      {rate?.stale && <p role="status" className="rounded-xl bg-[#0B2A3D]/75 px-3 py-2 text-xs text-white">Using a cached USD reference rate. NGN records stay exact.</p>}
      {!rate && <p role="status" className="rounded-xl bg-[#0B2A3D]/75 px-3 py-2 text-xs text-white">{loadingRate ? 'Loading reference exchange rate…' : 'USD conversion unavailable; NGN ledger remains intact.'}</p>}

      {!summary ? <GlassCard padding="md"><div role="status" className="text-sm text-white">{loading?'Verifying the complete ledger…':'Wealth is temporarily unavailable. Refresh to verify your balances; no records were changed.'}</div><Button className="mt-3" disabled={loading} onClick={()=>void load(false)}>Refresh Wealth</Button></GlassCard> : <>
      <div className="arctic-wealth-lower">
      <GlassCard padding="md" className="arctic-weekly-record">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="dashboard-panel-title text-base">The weekly record</h2>
            <p className="text-xs text-[var(--theme-text-muted)] mt-1">{flowLabel} · {selectedFlow?.label ?? 'Whole week'} · {recordRows.length} {completeRows ? 'entries' : 'recent entries shown'}</p>
          </div>
          <button type="button" onClick={() => openEntry('expense')} className="inline-flex min-h-10 shrink-0 items-center whitespace-nowrap rounded-lg px-2 text-xs font-semibold text-[var(--theme-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7]">+ Add</button>
        </div>

        <div id="recent-money-rows" className="arctic-ledger-rows">
          {recordRows.slice(0, showRecent ? recordRows.length : 4).map((item: any) => {
            const kind = String(item.flow_kind || item.type || '');
            const positive = ['income', 'borrow', 'receivable_repayment', 'savings_release'].includes(kind);
            const neutral = kind === 'transfer';
            return (
              <div key={item.id} className="ledger-row">
                <div className={cn(
                  'ledger-icon w-9 h-9 rounded-xl grid place-items-center border border-white/10',
                  positive ? 'bg-[#1E7EA0]/10 text-[#A9E4F7]' : neutral ? 'bg-white/5 text-white/60' : 'bg-[#1E7EA0]/10 text-[#A9E4F7]',
                )}>
                  {positive ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownRight className="w-4 h-4" />}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="ledger-title">{item.source || item.category || kind.replaceAll('_', ' ')}</p>
                  <p className="text-xs text-[var(--theme-text-muted)] mt-1">{item.category || 'Uncategorised'} · {formatDate(item.date, data.reporting.timezone)}</p>
                </div>
                <p className={cn('wealth-number ledger-amount', positive ? 'text-[#A9E4F7]' : neutral ? 'text-white/70' : 'text-[#A9E4F7]')}>
                  {positive ? '+' : neutral ? '' : '-'}{money(item.amount)}
                </p>
              </div>
            );
          })}
        </div>
        {!recordRows.length && <p className="text-xs text-[var(--theme-text-muted)] py-6 text-center">No matching entries in the recent ledger.</p>}
        {!completeRows && <p className="mt-3 text-xs text-[var(--muted)]">Use CSV tools under More for the complete record.</p>}
        {recordRows.length > 4 && <button type="button" aria-expanded={showRecent} aria-controls="recent-money-rows" onClick={()=>setShowRecent(value=>!value)} className="mt-3 inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold text-[#A9E4F7] hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7]">{showRecent ? 'Show fewer transactions' : `Show all ${recordRows.length} recent transactions`}</button>}
      </GlassCard>

      <GlassCard padding="md" className="arctic-savings-goals">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="dashboard-panel-title text-base">Savings goals</h2>
            <p className="text-xs text-[var(--theme-text-muted)] mt-1">Kept separate from spending.</p>
          </div>
          <button type="button" onClick={() => setShowTarget(true)} className="inline-flex min-h-10 shrink-0 items-center whitespace-nowrap rounded-lg px-2 text-xs font-semibold text-[var(--theme-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7]">+ New goal</button>
        </div>

        <div className="arctic-savings-list">
          {data.targets.map((item: any) => {
            const current = Number(item.current_amount || 0);
            const targetAmount = Number(item.target_amount || 0);
            const percent = targetAmount > 0 ? Math.max(0, Math.min(100, Math.round((current / targetAmount) * 100))) : 0;
            return (
              <motion.button type="button" layoutId={`target-${item.id}`} key={item.id} onClick={() => setSelectedTarget(item)}
                className="arctic-savings-row text-left transition-colors"
                aria-label={`${item.title}, ${percent}% saved. View details`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-white truncate">{item.title}</p>
                    <p className="text-xs text-[var(--theme-text-muted)] mt-1">{item.deadline ? `Target ${formatDate(item.deadline, data.reporting.timezone)}` : 'No fixed deadline'}</p>
                  </div>
                  <Target className="w-4 h-4 text-[var(--theme-primary)]" />
                </div>
                <div className="h-2 rounded-full bg-white/10 overflow-hidden mt-4">
                  <div className="h-full rounded-full" style={{ width: `${percent}%`, background: 'var(--accent)', transition: 'width 1s cubic-bezier(.22,1,.36,1)' }} />
                </div>
                <div className="flex justify-between gap-3 mt-2">
                  <p className="wealth-number text-xs text-white">{money(item.current_amount || 0)}</p>
                  <p className="text-xs text-[var(--theme-text-muted)]">{percent}% of {money(item.target_amount || 0)}</p>
                </div>
              </motion.button>
            );
          })}
          {!data.targets.length && <p className="md:col-span-2 text-xs text-[var(--theme-text-muted)] py-6 text-center">No savings goals yet. Add one, then use Save to put money aside.</p>}
        </div>
      </GlassCard>

      </div>
      <GlassCard padding="md">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl grid place-items-center bg-[#1E7EA0]/10 text-[#A9E4F7]">
            <ReceiptText className="w-4 h-4" />
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="dashboard-panel-title text-sm">Bills coming</h2>
            <p className="text-xs text-[var(--theme-text-muted)] mt-1">
              {summary?.billsDueThisMonth && summary.billsDueThisMonth !== '0.00'
                ? `${money(summary.billsDueThisMonth)} due this month. Bills are plans; payment always needs your confirmation.`
                : 'No bills due this month. Bills are plans; payment always needs your confirmation.'}
            </p>
          </div>
        </div>
        <CalmDisclosure title="Manage bills & subscriptions" description="Add, edit or confirm a bill payment" className="mt-4">
          <RecurringBills currency={currency} rate={rate} ledgerRevision={ledgerRevision} onChange={load} />
        </CalmDisclosure>
      </GlassCard>

      <GlassCard padding="md">
        <div className="flex items-center justify-between">
          <div>
            <h2 id="wealth-debts" tabIndex={-1} className="dashboard-panel-title text-sm">Debts</h2>
              <p className="text-xs text-[var(--theme-text-muted)] mt-1">Who owes you, and who you owe. Kept separate from income and spending.</p>
            </div>
            <button type="button" onClick={() => setShowDebt(true)} className="inline-flex min-h-10 shrink-0 items-center whitespace-nowrap rounded-lg px-2 text-xs font-semibold text-[var(--theme-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7]">+ Add debt</button>
          </div>

          <div className="space-y-2 mt-4">
            {data.debts.filter((item: any) => item.status === 'open').slice(0, 8).map((item: any) => (
              <div key={item.id} className="flex items-center gap-3 rounded-xl border border-white/10 bg-black/10 p-3">
                <div className={cn('w-9 h-9 rounded-xl grid place-items-center', item.kind === 'receivable' ? 'bg-[#1E7EA0]/10 text-[#A9E4F7]' : 'bg-[#1E7EA0]/10 text-[#A9E4F7]')}>
                  <HandCoins className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-semibold text-white truncate">{item.counterparty}</p>
                  <p className="text-xs text-[var(--theme-text-muted)] mt-1">
                    {item.kind === 'receivable' ? 'Owes you' : 'You owe'} {money(item.outstanding_amount)}
                    {item.due_date ? ` · ${formatDate(item.due_date, data.reporting.timezone)}` : ''}
                  </p>
                </div>
                <button type="button" onClick={() => { setRepayingDebt(item); setRepaymentAmount(editableMoney(String(item.outstanding_amount))); }} className="inline-flex min-h-10 shrink-0 items-center whitespace-nowrap rounded-lg px-2 text-xs font-semibold text-[var(--theme-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7]">Repay</button>
              </div>
            ))}
            {!data.debts.some((item: any) => item.status === 'open') && <p className="text-xs text-[var(--theme-text-muted)] py-6 text-center">No debts. Nobody owes you, and you owe nobody.</p>}
          </div>
        </GlassCard>
      <CalmDisclosure title="More" description="Budgets, CSV tools, expected money, insights and balance details" testId="wealth-more">
        <CalmDisclosure title="Budgets" description="Monthly limits by category">
          <MonthlyBudgets currency={currency} rate={rate} ledgerRevision={ledgerRevision} />
        </CalmDisclosure>
        <CalmDisclosure title="CSV tools" description="Import a bank statement or export your records">
          <CsvTools onChange={load} />
        </CalmDisclosure>
        <CalmDisclosure title="Expected money" description="Manage unconfirmed income and expense plans">
        <GlassCard padding="md">
          <div className="flex items-center justify-between">
            <div>
              <p className="dashboard-panel-title text-sm">Expected money</p>
              <p className="text-xs text-[var(--theme-text-muted)] mt-1">Exact amount or range; exact date is optional.</p>
            </div>
            <button type="button" onClick={() => setShowExpected(true)} className="inline-flex min-h-10 shrink-0 items-center whitespace-nowrap rounded-lg px-2 text-xs font-semibold text-[var(--theme-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7]">+ Add expected</button>
          </div>

          <div className="space-y-2 mt-4">
            {data.expectedFlows.filter((item: any) => item.status === 'active').slice(0, 8).map((flow: any) => (
              <div key={flow.id} className="flex items-center gap-3 rounded-xl border border-white/10 bg-black/10 p-3">
                <div className={cn('w-9 h-9 rounded-xl grid place-items-center', flow.direction === 'income' ? 'bg-[#1E7EA0]/10 text-[#A9E4F7]' : 'bg-[#1E7EA0]/10 text-[#A9E4F7]')}>
                  {flow.direction === 'income' ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownRight className="w-4 h-4" />}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-semibold text-white truncate">{flow.title}</p>
                  <p className="text-xs text-[var(--theme-text-muted)] mt-1">
                    {money(flow.amount_min)}
                    {flow.amount_max && Number(flow.amount_max) !== Number(flow.amount_min) ? ` – ${money(flow.amount_max)}` : ''}
                    {' · '}{flow.timing_hint || flow.frequency.replace('_', ' ')}
                  </p>
                </div>
                <button type="button" onClick={() => { setConfirmingFlow(flow); setActualAmount(editableMoney(String(flow.amount_min))); }} className="inline-flex min-h-10 shrink-0 items-center whitespace-nowrap rounded-lg px-2 text-xs font-semibold text-[var(--theme-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7]">
                  {flow.direction === 'income' ? 'Received' : 'Paid'}
                </button>
              </div>
            ))}
            {!data.expectedFlows.some((item: any) => item.status === 'active') && <p className="text-xs text-[var(--theme-text-muted)] py-6 text-center">No expected money added yet.</p>}
          </div>
        </GlassCard>        </CalmDisclosure>
      <CalmDisclosure title="Spending insights & forecast" description="Cashflow, category patterns, projections and existing AI commentary" testId="wealth-analysis">
      <section className="grid xl:grid-cols-12 gap-4">
        <GlassCard padding="md" className="xl:col-span-7">
          <div className="flex items-center justify-between mb-4">
            <div>
              <p className="dashboard-panel-title text-sm">Cashflow</p>
              <p className="text-xs text-[var(--theme-text-muted)] mt-1">Six-month view of actual recorded money.</p>
            </div>
            <span className="text-xs text-[var(--theme-text-muted)]">This month: {money(summary?.monthIncome || 0)} in · {money(summary?.monthExpenses || 0)} out</span>
          </div>
          <div className="h-64"><div className="sr-only"><table><caption>Six-month recorded cashflow, exact NGN</caption><thead><tr><th scope="col">Month</th><th scope="col">Income</th><th scope="col">Expenses</th><th scope="col">Savings less releases</th></tr></thead><tbody>{data.cashflow.map(month=><tr key={month.key}><th scope="row">{month.key}</th>{[month.income,month.expenses,month.savings].map((amount,index)=><td key={index}><MoneyAmount amount={amount} mode="statement" inspect={false}/></td>)}</tr>)}</tbody></table></div>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series} aria-label="Six-month recorded income and expenses; exact NGN amounts are in the accompanying table">
                <defs>
                  <linearGradient id="incomeFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#4DB6D6" stopOpacity={0.32} />
                    <stop offset="100%" stopColor="#4DB6D6" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="expenseFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#A9E4F7" stopOpacity={0.28} />
                    <stop offset="100%" stopColor="#A9E4F7" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="rgba(255,255,255,.07)" vertical={false} />
                <XAxis dataKey="label" stroke="rgba(255,255,255,.5)" fontSize={12} tickLine={false} axisLine={false} />
                <YAxis hide />
                <Tooltip
                  contentStyle={{ background: 'rgba(11,42,61,.94)', border: '1px solid rgba(255,255,255,.15)', borderRadius: 12 }}
                  formatter={(_value: any, name: any, info: any) => money(info.payload[name+'Exact'])}
                />
                <Area isAnimationActive={false} type="monotone" dataKey="income" stroke="#4DB6D6" fill="url(#incomeFill)" strokeWidth={2} />
                <Area isAnimationActive={false} type="monotone" dataKey="expenses" stroke="#A9E4F7" fill="url(#expenseFill)" strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </GlassCard>

        <GlassCard padding="md" className="xl:col-span-5">
          <AiDomainContent domain="wealth" fallback={summary?.deterministicRemark}/>

          <div className="grid grid-cols-2 gap-3 mt-3">
            <div className="rounded-xl border border-white/10 bg-black/10 p-3">
              <p className="text-xs text-[var(--theme-text-muted)]">Savings rate</p>
              <p className="wealth-number text-xl font-semibold text-white mt-1">{summary?.savingsRatePct == null ? '—' : `${Math.round(summary.savingsRatePct)}%`}</p>
            </div>
            <div className="rounded-xl border border-white/10 bg-black/10 p-3">
              <p className="text-xs text-[var(--theme-text-muted)]">Spending pace</p>
              <p className="text-sm font-semibold text-white mt-1 capitalize">{summary?.spendingVelocity || 'insufficient'}</p>
            </div>
          </div>
        </GlassCard>

        <GlassCard padding="md" className="xl:col-span-7">
          <div className="flex items-center justify-between mb-4">
            <div>
              <p className="dashboard-panel-title text-sm">Spending pattern</p>
              <p className="text-xs text-[var(--theme-text-muted)] mt-1">CrysTrack compares your current pace with up to three recent months.</p>
            </div>
            <p className="text-xs text-[var(--theme-text-muted)]">Projected month: {money(summary?.projectedMonthExpenses || 0)}</p>
          </div>

          <div className="grid md:grid-cols-[220px_1fr] gap-5 items-center">
            <div className="h-52">
              {categoryData.length ? (
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart aria-label="Expenses by category this month; exact amounts are listed beside the chart">
                    <Pie isAnimationActive={false} data={categoryData} innerRadius={58} outerRadius={82} paddingAngle={2} dataKey="value">
                      {categoryData.map((item: any, index: number) => (
                        <Cell key={index} aria-label={`${item.name}: NGN ${item.exact} recorded expenses this month`} fill={['#A9E4F7', '#4DB6D6', '#4DB6D6', '#A9E4F7', '#A9E4F7'][index % 5]} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{ background: 'rgba(11,42,61,.94)', border: '1px solid rgba(255,255,255,.15)', borderRadius: 12 }}
                      formatter={(_value: any, _name: any, info: any) => money(info.payload.exact)}
                    />
                  </PieChart>
                </ResponsiveContainer>
              ) : <div className="h-full grid place-items-center text-xs text-[var(--theme-text-muted)]">No expense pattern yet.</div>}
            </div>

            <div className="space-y-2">
              {(summary?.categoryPatterns || []).slice(0, 6).map((item: any) => (
                <div key={item.category} className="grid grid-cols-[1fr_auto] gap-3 rounded-xl border border-white/10 bg-black/10 px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-xs font-medium text-white truncate">{item.category}</p>
                      <p className="text-xs text-[var(--theme-text-muted)]">{Math.round(item.sharePct)}% of spending</p>
                    </div>
                    <div className="h-1.5 rounded-full bg-white/10 overflow-hidden mt-2">
                      <div className="h-full rounded-full bg-[var(--theme-primary)]" style={{ width: `${Math.min(100, item.sharePct)}%` }} />
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="wealth-number text-xs font-semibold text-white">{money(item.current)}</p>
                    <p className={cn('text-xs mt-1', (item.vsBaselinePct ?? 0) > 15 ? 'text-[#A9E4F7]' : (item.vsBaselinePct ?? 0) < -15 ? 'text-[#A9E4F7]' : 'text-[var(--theme-text-muted)]')}>
                      {item.vsBaselinePct == null ? 'learning' : `${item.vsBaselinePct > 0 ? '+' : ''}${Math.round(item.vsBaselinePct)}% vs baseline`}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </GlassCard>

        <GlassCard padding="md" className="xl:col-span-5">
          <p className="dashboard-panel-title text-sm">Forecast</p>
          <p className="text-xs text-[var(--theme-text-muted)] mt-1">Expected money never changes your actual balance until you confirm it.</p>

          <div className="rounded-xl border border-white/10 bg-black/12 p-4 mt-4">
            <p className="text-xs uppercase tracking-wide text-[var(--theme-text-muted)]">Projected month-end available</p>
            <p className="wealth-number text-2xl font-semibold text-white mt-2">
              {money(summary?.projectedMonthEndLow || 0)} – {money(summary?.projectedMonthEndHigh || 0)}
            </p>
            <p className="text-xs text-[var(--theme-text-muted)] mt-2">Range reflects unconfirmed expected income/expenses and liabilities due this month.</p>
          </div>

          <div className="grid grid-cols-2 gap-3 mt-3">
            <div className="rounded-xl border border-white/10 bg-black/10 p-3">
              <p className="text-xs text-[var(--theme-text-muted)]">Owed to you</p>
              <p className="wealth-number text-lg font-semibold text-[#A9E4F7] mt-1">{money(summary?.receivables || 0)}</p>
            </div>
            <div className="rounded-xl border border-white/10 bg-black/10 p-3">
              <p className="text-xs text-[var(--theme-text-muted)]">You owe</p>
              <p className="wealth-number text-lg font-semibold text-[#A9E4F7] mt-1">{money(summary?.liabilities || 0)}</p>
            </div>
          </div>
        </GlassCard>
      </section>

      </CalmDisclosure>
        <CalmDisclosure title="Balance details" description="Net cashflow and net position" testId="wealth-balances">
          <p className="w-fit rounded-lg bg-black/60 px-3 py-2 text-xs text-white" data-testid="wealth-report-status">All {data.reporting?.ledgerCount} recorded transactions · {data.reporting?.month} · {data.reporting?.timezone}</p>
          <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {detailCards.map((card) => balanceCard(card))}
          </section>
        </CalmDisclosure>
      <CalmDisclosure title="Currency & reporting help" description="NGN source amounts, reference rate and saved timezone" testId="wealth-report-help">
      <section className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#E6F8FF]">
        <span className="font-semibold text-white/90">Canonical ledger: NGN</span>
        {rate ? (
          <>
            <span>$1 = ₦{rate.usdNgn.toLocaleString('en-NG', { maximumFractionDigits: 2 })}</span>
            <span>{isRestrictedPreview() ? 'Synthetic example quote — not current market FX' : rate.stale ? 'Cached reference rate' : 'Current reference rate'}</span>
            {rate.updatedAt && <span>Updated {new Date(rate.updatedAt).toLocaleString()}</span>}
            {!isRestrictedPreview() && <a className="hover:text-white underline underline-offset-2" href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer">Rates by ExchangeRate-API</a>}
          </>
        ) : <span>{loadingRate ? 'Loading reference exchange rate…' : 'USD conversion unavailable; NGN ledger remains intact.'}</span>}
      </section>
      <p className="text-xs leading-relaxed text-[#E6F8FF]">Saved timezone changes re-bucket history without changing records. Approximate amounts offer exact details; plans never change actual balances until confirmed.</p>
      </CalmDisclosure>

      </CalmDisclosure>

      </>}

      <CreateModal isOpen={showEntry} onClose={() => setShowEntry(false)} title={entry.flowKind === 'income' ? 'Add money' : entry.flowKind === 'saving' ? 'Save' : entry.flowKind === 'savings_release' ? 'Release from savings' : 'Spent'} onSubmit={saveEntry}>
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-white/85 mb-1.5">Type</label>
            <select value={entry.flowKind} onChange={(event) => setEntry((current) => ({ ...current, flowKind: event.target.value, category: event.target.value.includes('saving') ? 'Savings' : current.category }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white">
              <option value="income" className="bg-[#0B2A3D]">Income received</option>
              <option value="expense" className="bg-[#0B2A3D]">Expense</option>
              <option value="saving" className="bg-[#0B2A3D]">Move to savings</option>
              <option value="savings_release" className="bg-[#0B2A3D]">Release from savings</option>
            </select>
          </div>
          <div>
            <label htmlFor="wealth-entry-unit" className="block text-xs font-semibold text-white/85 mb-1.5">Enter amount in</label>
            <select id="wealth-entry-unit" value={entryCurrency} onChange={(e) => {setEntryCurrency(e.target.value as InputMoneyCurrency); setEntry(v => ({...v,amount:''}));}} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white">
              <option value="NGN">₦ Nigerian naira</option><option value="USD">$ US dollars</option>
            </select>
            <label htmlFor="wealth-entry-amount" className="block text-xs font-semibold text-white/85 mt-3 mb-1.5">Amount ({entryCurrency}) *</label>
            <input id="wealth-entry-amount" aria-label={`Amount (${entryCurrency})`} aria-describedby="manual-money-hint" inputMode="decimal" type="text" value={entry.amount} onChange={(event) => setEntry((current) => ({ ...current, amount: event.target.value }))} placeholder={entryCurrency==='USD'?'e.g. 30.00':'e.g. 30000'} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" required />
            <p id="manual-money-hint" role="status" className="mt-2 text-xs text-[var(--theme-text-muted)]">
              {entryCurrency==='NGN'? manualMoneyHint : rate && !rate.stale
                ? `Saved as ${sourceAmountToNgn(entry.amount, 'USD', rate.usdNgn)?.ngn ?? '—'} NGN at $1 = ₦${rate.usdNgn.toLocaleString('en-NG')}; original USD and quote are noted on the transaction.`
                : 'USD entries require a current exchange rate. Refresh when it becomes available.'}
            </p>
          </div>
          <div>
            <label className="block text-xs font-semibold text-white/85 mb-1.5">Source / description</label>
            <input
              value={entry.source}
              onChange={(event) => setEntry((current) => ({ ...current, source: event.target.value }))}
              onBlur={() => {
                if (!entry.category && categorySuggestion) setEntry((current) => ({ ...current, category: categorySuggestion }));
              }}
              placeholder="e.g. Salary, Fuel, Groceries"
              className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white"
            />
            {categorySuggestion && !entry.category && <button type="button" onClick={() => setEntry((current) => ({ ...current, category: categorySuggestion }))} className="text-xs text-[var(--theme-primary)] mt-1.5">Use learned category: {categorySuggestion}</button>}
          </div>
          <div>
            <label className="block text-xs font-semibold text-white/85 mb-1.5">Category</label>
            <select value={entry.category} onChange={(event) => setEntry((current) => ({ ...current, category: event.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white">
              <option value="" className="bg-[#0B2A3D]">Select category</option>
              {categories.map((category) => <option key={category} value={category} className="bg-[#0B2A3D]">{category}</option>)}
            </select>
          </div>
          {(entry.flowKind === 'saving' || entry.flowKind === 'savings_release') && data.targets.length > 0 && (
            <div>
              <label className="block text-xs font-semibold text-white/85 mb-1.5">Savings goal (optional)</label>
              <select value={entry.targetId} onChange={(event) => setEntry((current) => ({ ...current, targetId: event.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white">
                <option value="" className="bg-[#0B2A3D]">General savings</option>
                {data.targets.map((item: any) => <option key={item.id} value={item.id} className="bg-[#0B2A3D]">{item.title}</option>)}
              </select>
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-white/85 mb-1.5">Date</label>
            <input type="date" value={entry.date} onChange={(event) => setEntry((current) => ({ ...current, date: event.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" />
          </div>
        </div>
      </CreateModal>

      <CreateModal isOpen={showTarget} onClose={() => setShowTarget(false)} title="Create savings goal" onSubmit={saveTarget}>
        <div className="space-y-4">
          <p className="text-xs text-[var(--theme-text-muted)]">{manualMoneyHint}</p>
          <input value={target.title} onChange={(event) => setTarget((current) => ({ ...current, title: event.target.value }))} placeholder="Goal name" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" required />
          <input type="number" step="0.01" inputMode="decimal" value={target.targetAmount} onChange={(event) => setTarget((current) => ({ ...current, targetAmount: event.target.value }))} placeholder="Target amount in NGN" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" required />
          <input type="date" value={target.deadline} onChange={(event) => setTarget((current) => ({ ...current, deadline: event.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" />
          <textarea value={target.description} onChange={(event) => setTarget((current) => ({ ...current, description: event.target.value }))} placeholder="What is this savings goal for?" className="w-full h-20 resize-none bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" />
        </div>
      </CreateModal>

      <CreateModal isOpen={showDebt} onClose={() => setShowDebt(false)} title="Record money owed" onSubmit={saveDebt}>
        <div className="space-y-4">
          <p className="text-xs text-[var(--theme-text-muted)]">{manualMoneyHint}</p>
          <select value={debt.kind} onChange={(event) => setDebt((current) => ({ ...current, kind: event.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white">
            <option value="receivable" className="bg-[#0B2A3D]">Someone owes me</option>
            <option value="liability" className="bg-[#0B2A3D]">I owe someone</option>
          </select>
          <input value={debt.counterparty} onChange={(event) => setDebt((current) => ({ ...current, counterparty: event.target.value }))} placeholder="Name" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" required />
          <input type="number" step="0.01" inputMode="decimal" value={debt.amount} onChange={(event) => setDebt((current) => ({ ...current, amount: event.target.value }))} placeholder="Amount in NGN" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" required />
          <input type="date" value={debt.dueDate} onChange={(event) => setDebt((current) => ({ ...current, dueDate: event.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" />
          <textarea value={debt.note} onChange={(event) => setDebt((current) => ({ ...current, note: event.target.value }))} placeholder="Optional note" className="w-full h-20 resize-none bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" />
        </div>
      </CreateModal>

      <CreateModal isOpen={Boolean(repayingDebt)} onClose={() => setRepayingDebt(null)} title={repayingDebt?.kind === 'receivable' ? 'Record repayment received' : 'Record debt repayment'} onSubmit={repayDebt}>
        <div className="space-y-3">
          <p className="text-xs text-[var(--theme-text-muted)]">Outstanding: {repayingDebt ? money(repayingDebt.outstanding_amount) : '—'}</p>
          <input type="number" step="0.01" inputMode="decimal" value={repaymentAmount} onChange={(event) => setRepaymentAmount(event.target.value)} placeholder="Actual repayment amount" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" required />
        </div>
      </CreateModal>

      <CreateModal isOpen={showExpected} onClose={() => setShowExpected(false)} title="Add expected money" onSubmit={saveExpected}>
        <div className="space-y-4">
          <p className="text-xs text-[var(--theme-text-muted)]">{manualMoneyHint}</p>
          <select value={expected.direction} onChange={(event) => setExpected((current) => ({ ...current, direction: event.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white">
            <option value="income" className="bg-[#0B2A3D]">Expected income</option>
            <option value="expense" className="bg-[#0B2A3D]">Expected expense</option>
          </select>
          <input value={expected.title} onChange={(event) => setExpected((current) => ({ ...current, title: event.target.value }))} placeholder="e.g. Salary, Rent, Freelance payment" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" required />
          <div className="grid grid-cols-2 gap-3">
            <input type="number" step="0.01" inputMode="decimal" value={expected.amountMin} onChange={(event) => setExpected((current) => ({ ...current, amountMin: event.target.value }))} placeholder="Minimum NGN" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" required />
            <input type="number" step="0.01" inputMode="decimal" value={expected.amountMax} onChange={(event) => setExpected((current) => ({ ...current, amountMax: event.target.value }))} placeholder="Maximum NGN (optional)" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" />
          </div>
          <select value={expected.frequency} onChange={(event) => setExpected((current) => ({ ...current, frequency: event.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white">
            <option value="one_off" className="bg-[#0B2A3D]">One off</option>
            <option value="weekly" className="bg-[#0B2A3D]">Weekly</option>
            <option value="monthly" className="bg-[#0B2A3D]">Monthly</option>
            <option value="quarterly" className="bg-[#0B2A3D]">Quarterly</option>
            <option value="yearly" className="bg-[#0B2A3D]">Yearly</option>
            <option value="irregular" className="bg-[#0B2A3D]">Irregular / no fixed schedule</option>
          </select>
          <input type="date" value={expected.expectedOn} onChange={(event) => setExpected((current) => ({ ...current, expectedOn: event.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" />
          <input value={expected.timingHint} onChange={(event) => setExpected((current) => ({ ...current, timingHint: event.target.value }))} placeholder="Timing hint, e.g. last week of the month" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" />
          <select value={expected.category} onChange={(event) => setExpected((current) => ({ ...current, category: event.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white">
            <option value="" className="bg-[#0B2A3D]">Category (optional)</option>
            {categories.map((category) => <option key={category} value={category} className="bg-[#0B2A3D]">{category}</option>)}
          </select>
        </div>
      </CreateModal>

      <CreateModal isOpen={Boolean(confirmingFlow)} onClose={() => setConfirmingFlow(null)} title={confirmingFlow?.direction === 'income' ? 'Confirm income received' : 'Confirm expense paid'} onSubmit={confirmFlow}>
        <div className="space-y-3">
          <p className="text-xs text-[var(--theme-text-muted)]">
            Forecast: {confirmingFlow ? money(confirmingFlow.amount_min) : '—'}
            {confirmingFlow?.amount_max && Number(confirmingFlow.amount_max) !== Number(confirmingFlow.amount_min) ? ` – ${money(confirmingFlow.amount_max)}` : ''}
          </p>
          <p className="text-xs text-white/70">The actual amount can be below or above the forecast range. CrysTrack records what really happened.</p>
          <input type="number" step="0.01" inputMode="decimal" value={actualAmount} onChange={(event) => setActualAmount(event.target.value)} placeholder="Actual amount received / paid" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" required />
        </div>
      </CreateModal>
      <AnimatePresence>
        {selectedTarget && (() => {
          const current = Number(selectedTarget.current_amount || 0);
          const targetAmount = Number(selectedTarget.target_amount || 0);
          const percent = targetAmount > 0 ? Math.max(0, Math.min(100, Math.round((current / targetAmount) * 100))) : 0;
          return (
            <motion.div className="proto-sheet-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              onClick={() => setSelectedTarget(null)} role="dialog" aria-modal="true" aria-label={`${selectedTarget.title} savings goal`}>
              <motion.div layoutId={`target-${selectedTarget.id}`} className="proto-sheet"
                transition={{ type: 'spring', stiffness: 300, damping: 32 }} onClick={(event) => event.stopPropagation()}>
                <div className="proto-hero__stream" aria-hidden="true" />
                <div className="relative">
                  <div className="flex items-start justify-between gap-3">
                    <span className="proto-pin is-live">Savings goal</span>
                    <button type="button" onClick={() => setSelectedTarget(null)} aria-label="Close savings goal"
                      className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-white/15 bg-white/5 text-white"><X className="h-4 w-4" /></button>
                  </div>
                  <p className="proto-hero-title mt-4 break-words" style={{ fontSize: 'clamp(2.2rem,8vw,3.4rem)' }}>{selectedTarget.title}</p>
                  <p className="mt-1 text-sm text-[var(--theme-text-muted)]">{selectedTarget.deadline ? `Target ${formatDate(selectedTarget.deadline, data.reporting.timezone)}` : 'No fixed deadline'}</p>
                  <div className="mt-6"><Gauge percent={percent} label="Saved" sub={`${money(current)} of ${money(targetAmount)}`} /></div>
                  <button type="button" className="glass-button-primary mt-6 flex min-h-12 w-full items-center justify-center gap-2"
                    onClick={() => { setSelectedTarget(null); openEntry('saving'); }}>
                    <PiggyBank className="h-4 w-4" /> Save towards this
                  </button>
                </div>
              </motion.div>
            </motion.div>
          );
        })()}
      </AnimatePresence>

    </div>
  );
}
