import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowRightLeft, Banknote, ChevronDown, Coffee, Eye, EyeOff, Moon, Pencil, Plus, ReceiptText, Search, SlidersHorizontal, Sun, Train, Trash2, Utensils, Wallet as WalletIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent } from '@/components/ui/sheet'
import { TransactionForm } from './TransactionForm'
import { useAuthSession, useBudgetCategories, useTransactions, useWallets } from '@/lib/queries'
import { useMoney } from '@/lib/currency'
import { formatDate, safeGet, todayLocal } from '@/lib/utils'
import { getQueue, SYNC_QUEUE_CHANGE_EVENT } from '@/lib/offlineCache'
import { indexTransactionTags } from '@/lib/tags'
import { unresolvedPostings } from '@/lib/activity'
import { useActivityTheme } from '@/hooks/useActivityTheme'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { buildActivityIndex, dateRange, getActivityScope, projectActivity, setActivityScope, type ActivityFilters, type ActivityRow, type Period } from '@/lib/activityScope'
import { ActivityPanel, PeriodNav, PeriodPicker, WalletSelector } from './ActivityControls'
import { ActivityDetail } from './ActivityDetail'
import { ActivityActions, groupLocked } from './ActivityActions'
import type { Transaction } from '@/types'
import './activity.css'

const allDates = { from: '', to: '' }
const defaults = { filter: 'all', q: '', category: '', review: false }
const pageSize = 60

function iconFor(tx: Transaction) {
  if (tx.type === 'income') return Banknote
  if (tx.type === 'transfer') return ArrowRightLeft
  if (/food|meal/i.test(tx.category)) return Utensils
  if (/drink|coffee/i.test(tx.category)) return Coffee
  if (/transport/i.test(tx.category)) return Train
  return ReceiptText
}

export function Activity({ home = false }: { home?: boolean }) {
  const { data, isPending } = useAuthSession()
  const location = useLocation()
  if (isPending) return <p>Opening activity…</p>
  const owner = data?.user.id ?? 'guest'
  return <ActivityFeed key={owner + location.search} owner={owner} home={home}/>
}

function ActivityFeed({ home, owner }: { home: boolean; owner: string }) {
  const money = useMoney()
  const desktop = useIsDesktop()
  const { navy, toggle } = useActivityTheme(owner)
  const { data: txs = [], isPending, isError, refetch } = useTransactions()
  const { data: wallets = [] } = useWallets()
  const { data: categories = [] } = useBudgetCategories()
  const [params] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const detail = location.state?.activityId
  const closeDetail = () => navigate(-1)
  const month = dateRange(todayLocal())
  const date = params.get('date')
  const explicit = date || params.has('from') || params.has('to')
  const [filters, setFilters] = useState<ActivityFilters>(() => ({
    ...defaults,
    ...(!params.size ? getActivityScope(owner) : { wallet: params.get('wallet') ?? '', group: params.get('group') ?? '' }),
    ...(explicit ? { from: date ?? params.get('from') ?? '', to: date ?? params.get('to') ?? '' } : month),
    filter: params.get('filter') === 'needs_review' ? 'all' : params.get('filter') || 'all',
    q: params.get('q') ?? '', category: params.get('category') ?? '',
    review: params.has('review') || params.get('filter') === 'needs_review',
  }))
  const [datesChosen, setDatesChosen] = useState(!!explicit)
  const [search, setSearch] = useState(!home || !!filters.q)
  const beforeSearch = useRef<ActivityFilters | null>(null)
  const [limit, setLimit] = useState(pageSize)
  const [chart, setChart] = useState(false)
  const [panel, setPanel] = useState('')
  const [selected, setSelected] = useState<string[] | null>(null)
  const [deleteRow, setDeleteRow] = useState<ActivityRow | null>(null)
  const [form, setForm] = useState<{ edit?: Transaction; repeat?: Transaction } | null>(params.has('action') ? {} : null)
  const [pending, setPending] = useState(() => getQueue(owner))
  const activeProfile = useRef(true)
  const maskKey = owner + ':finpath_hidden'
  const [hidden, setHidden] = useState(() => safeGet(maskKey) === '1')
  const format = (n: number, currency = money.baseCurrency) => hidden ? '••••' : money.format(n, currency)

  useEffect(() => {
    activeProfile.current = true
    const refresh = () => setPending(getQueue(owner))
    window.addEventListener(SYNC_QUEUE_CHANGE_EVENT, refresh)
    return () => {
      activeProfile.current = false
      window.removeEventListener(SYNC_QUEUE_CHANGE_EVENT, refresh)
    }
  }, [owner])

  const [tags, setTags] = useState(() => indexTransactionTags(owner))
  const index = useMemo(() => buildActivityIndex(txs, wallets, tags), [txs, wallets, tags])
  const unresolved = useMemo(() => unresolvedPostings(wallets, txs), [wallets, txs])
  const scope = filters.wallet ? index.walletMap.get(filters.wallet)?.name ?? 'Unknown wallet' : filters.group || 'All wallets'
  const period = filters.q && !home && !datesChosen ? allDates : filters
  const result = useMemo(() => projectActivity(index, { ...filters, from: period.from, to: period.to }), [index, filters, period.from, period.to])
  const { rows, spent, matched, income, days, nativeCurrency, nativeSpent } = result
  const current = detail ? rows.find(r => r.tx.id === detail) : undefined
  const count = [filters.filter !== 'all', filters.category, filters.review, filters.q].filter(Boolean).length
  const options = useMemo(() => [...new Set([...categories.map(c => c.name),
    ...txs.flatMap(t => t.split_portions?.length ? t.split_portions.map(p => p.category) : [t.category]),
  ])].filter(Boolean).sort(), [txs, categories])

  function change(values: Partial<ActivityFilters>) {
    const updated = { ...filters, ...values }
    setFilters(updated)
    if ('group' in values || 'wallet' in values) setActivityScope(owner, updated)
    setLimit(pageSize)
    setSelected(null)
  }
  function dates(p: Period) { setDatesChosen(true); change(p); setPanel('') }
  function cancelSearch() {
    change(beforeSearch.current ?? { q: '' })
    beforeSearch.current = null
    setSearch(!home)
  }
  const filtered = count > 0
  const max = Math.max(1, ...days.values())
  const reviewCount = index.events.filter(e => e.review).length
  const foreign = nativeCurrency && nativeCurrency !== money.baseCurrency && (filters.wallet || filters.group)
  const showSearch = search || !!filters.q
  return <section className="activity mx-auto max-w-4xl tabular-nums">
    <header data-testid="transactions-desktop-controls" className="bg-background lg:sticky lg:top-3 lg:z-40">
      <div data-testid="page-header-full" className="flex items-center gap-1 lg:pointer-events-auto lg:translate-y-0">
        {!home && <h1 className="mr-3 hidden text-xl font-bold lg:block">Transaction history</h1>}
        <button className="mr-auto flex min-w-0 items-center gap-2 text-left text-[18px] font-bold tracking-tight" onClick={() => setPanel('wallet')}>
          <WalletIcon className="shrink-0 rounded-lg bg-foreground p-1 text-background" size={29}/>{scope}<ChevronDown size={18}/>
        </button>
        <button aria-label={navy ? 'Light theme' : 'Navy theme'} onClick={toggle}>{navy ? <Sun/> : <Moon/>}</button>
        {home && <button aria-label="Search transactions" onClick={() => showSearch ? cancelSearch() : setSearch(true)}><Search/></button>}
        <Button data-testid="transactions-header-add" className="hidden lg:inline-flex" onClick={() => setForm({})}><Plus size={16}/>New transaction</Button>
      </div>
      <div aria-label="Period summary" className={home ? 'activity-summary' : ''}>
        <div className="flex items-center justify-between">
          <PeriodNav period={period} apply={dates} open={() => setPanel('period')}/>
          <button aria-label={hidden ? 'Show amounts' : 'Hide amounts'} onClick={() => {
            setHidden(!hidden)
            try { localStorage.setItem(maskKey, hidden ? '0' : '1') } catch { /* this session only */ }
          }}>{hidden ? <EyeOff/> : <Eye/>}</button>
        </div>
        {home ? <>
          <p className="text-[14px] text-blue-100">{period.from && period.from.slice(0,7) === period.to.slice(0,7) ? 'Monthly spending' : 'Period spending'}</p>
          <p className="my-1 text-[clamp(30px,8vw,40px)] font-semibold leading-tight tracking-tight">{format(spent)}</p>
          <p className="text-[14px] text-blue-100">{foreign && !hidden && <>{format(nativeSpent, nativeCurrency)} · </>}Income <strong className="text-emerald-200">{!hidden && '+'}{format(income)}</strong></p>
        </> : <div className="flex flex-wrap justify-between gap-2 text-sm text-muted-foreground">
          <span>Money in {format(income)}</span><span>Money out {format(spent)}</span><span>Net flow {format(income - spent)}</span>
        </div>}
      </div>
      {showSearch && <div className="mt-2 flex items-center gap-2">
        <input autoFocus={home} type="search" aria-label="Search activity" placeholder="Search activity" value={filters.q} onChange={e => {
          if (!e.target.value) { cancelSearch(); return }
          beforeSearch.current ??= filters
          change({ q: e.target.value })
        }}/>
        {filters.q && <button onClick={cancelSearch}>Clear</button>}
        {(period.from || period.to) && <button className="shrink-0" onClick={() => dates(allDates)}>All dates</button>}
      </div>}
      <div className="flex items-center gap-3 border-b text-[14px] font-semibold sm:gap-6">
        {Object.entries({ all: 'All', expense: 'Expenses', income: 'Income' }).map(([value,label]) =>
          <button key={value} className="border-b-2 border-transparent text-muted-foreground aria-pressed:border-primary aria-pressed:text-foreground"
            aria-pressed={filters.filter === value} onClick={() => change({ filter: value })}>{label}</button>)}
        <button className="ml-auto" aria-label={'Filters (' + count + ')'} onClick={() => setPanel('filters')}><SlidersHorizontal/>{count || ''}</button>
      </div>
    </header>

    {!!pending.length && <Link className="block py-2 text-primary" to="/settings?section=backup">{pending.length} awaiting sync · Review in Settings</Link>}
    {!!reviewCount && !filters.review && <button className="text-primary" onClick={() => change({ ...defaults, ...allDates, wallet: '', group: '', review: true })}>{reviewCount} need review</button>}
    {!!unresolved.length && <p className="pt-2 text-sm">{unresolved.length} unknown wallet settlements excluded from balances.</p>}
    {result.incomplete && <p role="status">Incomplete totals · missing conversion or unknown joint allocation.</p>}
    {(!home || filtered) && <div className="flex flex-wrap items-center justify-between gap-1 py-1 text-sm">
      <strong>Matched spending {format(matched)}</strong>
      <span>{rows.length} transactions</span>
      {filtered && <button aria-label="Show all transactions" onClick={() => { beforeSearch.current = null; change(defaults) }}>
        {[filters.category, filters.filter === 'transfer' && 'Transfers', filters.review && 'Review'].filter(Boolean).join(' · ')} × Reset
      </button>}
    </div>}
    {chart && !hidden && !!days.size && <details open><summary>Daily spending</summary>
      {[...days].map(([date,value]) => <button key={date} className="flex w-full items-center gap-2 text-sm" onClick={() => dates({ from: date, to: date })}>
        {formatDate(date)}<span className="flex-1"><span className="block h-2 rounded bg-primary" style={{width: value / max * 100 + '%'}}/></span>{format(value)}
      </button>)}
    </details>}
    {selected && <ActivityActions activeProfile={activeProfile} rows={rows.filter(r => selected.includes(r.tx.id))} owner={owner} wallets={wallets}
      selectAll={() => setSelected(rows.map(r => r.tx.id))} close={() => setSelected(null)} categories={categories.map(c => c.name)}/>}
    {deleteRow && <ActivityActions activeProfile={activeProfile} owner={owner} wallets={wallets} rows={[deleteRow]} close={() => setDeleteRow(null)}/>}

    {isError ? <button onClick={() => refetch()}>Activity unavailable · Retry</button> : isPending ? <p>Loading activity…</p> :
      !rows.length ? <div className="py-8 text-center">
        <p>{filtered ? 'No matching transactions' : period.from || period.to ? 'No transactions in this period' : 'No transactions yet'}</p>
        {(period.from || period.to) && <button className="text-primary" onClick={() => dates(allDates)}>Show all dates</button>}
      </div> : rows.slice(0,limit).map((row,i) => {
        const { tx, children, method } = row
        const Icon = iconFor(tx)
        const transfer = tx.type === 'transfer' && tx.adjustment_delta == null
        const gain = !!row.movement || tx.type === 'income' || (tx.adjustment_delta ?? 0) > 0
        const sign = transfer ? '' : gain ? '+' : '−'
        const fee = children.find(t => t.category === 'Transfer Fee')
        const checked = selected?.includes(tx.id)
        return <div key={tx.id}>
          {tx.date !== rows[i-1]?.tx.date && <div className="flex flex-wrap items-center justify-between gap-1 pb-1 pt-4 text-sm">
            <h2 className="text-[15px] font-bold">{formatDate(tx.date)}</h2>
            <span className="text-muted-foreground">{format(days.get(tx.date) ?? 0)} spent</span>
          </div>}
          <div className="flex items-center">
            <button className="activity-row" aria-pressed={checked} onClick={() => {
              if (selected) setSelected(checked ? selected.filter(id => id !== tx.id) : [...selected, tx.id])
              else navigate(location.pathname + location.search, {state: { activityId: tx.id }, preventScrollReset: true})
            }}>
              <span className="activity-icon">{selected ? (checked ? '✓' : '○') : <Icon size={20}/>}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{tx.description || tx.category}</span>
                <span className="block text-[14px] text-muted-foreground">{row.movement ? 'Change received · ' + (index.walletMap.get(filters.wallet)?.name ?? 'Cash') : (tx.adjustment_delta != null ? 'Adjustment · Excluded from spending' : tx.category) + (method ? ' · ' + method : '')}{row.review && ' · Needs review'}</span>
              </span>
              <span className="max-w-[48%] text-right text-[17px] font-semibold leading-tight" style={{ color: gain ? 'var(--income)' : undefined }}>
                {!hidden && sign}{row.movement ? format(row.movement.original_amount,row.movement.original_currency) : format(tx.adjustment_delta != null ? Math.abs(tx.adjustment_delta) : tx.original_amount ?? tx.amount, tx.original_currency)}
                {transfer && (tx.destination_amount != null ? <small>→ {format(tx.destination_amount, index.walletMap.get(tx.transfer_wallet_id ?? '')?.currency)}</small> : ' moved')}
                {fee && <small>Fee {format(fee.original_amount, fee.original_currency)}</small>}
                {!hidden && tx.original_currency !== money.baseCurrency && !transfer && <small>{format(tx.amount)}</small>}
              </span>
            </button>
            {!home && !selected && !groupLocked(owner,row) && <div className="hidden lg:flex">
              <button aria-label={'Edit ' + tx.description} onClick={() => setForm({edit: tx})}><Pencil size={17}/></button>
              <button aria-label={'Delete ' + tx.description} onClick={() => setDeleteRow(row)}><Trash2 size={17}/></button>
            </div>}
          </div>
        </div>
      })}
    {limit < rows.length && <Button variant="secondary" className="my-3 w-full" onClick={() => setLimit(limit + pageSize)}>Load more ({rows.length - limit})</Button>}
    {panel === 'wallet' && <ActivityPanel title="Choose wallets" close={() => setPanel('')}>
      <WalletSelector scope={filters} wallets={wallets} apply={s => { change(s); setPanel('') }}/>
    </ActivityPanel>}
    {panel === 'period' && <ActivityPanel title="Choose dates" close={() => setPanel('')}>
      <PeriodPicker owner={owner} period={period} apply={dates}/>
    </ActivityPanel>}
    {panel === 'filters' && <ActivityPanel title="Filters" close={() => setPanel('')}>
      <div className="grid gap-3">
        <label>Type<select value={filters.filter} onChange={e => change({ filter: e.target.value })}>
          <option value="all">All types</option><option value="expense">Expenses</option><option value="income">Income</option><option value="transfer">Transfers</option>
        </select></label>
        <label>Category<select value={filters.category} onChange={e => change({ category: e.target.value })}>
          <option value="">All categories</option>{options.map(name => <option key={name}>{name}</option>)}
        </select></label>
        <Button variant="secondary" onClick={() => { setSelected([]); setPanel('') }}>Select transactions</Button>
        {!home && <Button variant="secondary" onClick={() => { setChart(!chart); setPanel('') }}>{chart ? 'Hide' : 'Show'} daily spending</Button>}
        <Button onClick={() => setPanel('')}>Show results</Button>
      </div>
    </ActivityPanel>}
    {current && <ActivityPanel title={current.tx.description || current.tx.category} close={closeDetail}>
      <ActivityDetail row={current} wallets={index.walletMap} owner={owner} locked={groupLocked(owner, current)}
        onTags={() => setTags(indexTransactionTags(owner))}
        onMerchant={() => {
          closeDetail()
          beforeSearch.current = filters
          change({ ...defaults, ...allDates, wallet: '', group: '', q: current.tx.description })
        }}
        onEdit={() => { closeDetail(); setForm({ edit: current.tx }) }}
        onRepeat={() => { closeDetail(); setForm({ repeat: current.tx }) }}
        onDelete={() => { closeDetail(); setDeleteRow(current) }}/>
    </ActivityPanel>}
    {form && <Sheet open onOpenChange={v => { if (!v) setForm(null) }}>
      <SheetContent side={desktop ? 'right' : 'bottom'} aria-describedby={undefined} className="max-h-[94dvh] overflow-y-auto border-border bg-background px-5 pb-safe-10 lg:inset-auto lg:left-1/2 lg:top-1/2 lg:h-auto lg:w-full lg:max-w-2xl lg:-translate-x-1/2 lg:-translate-y-1/2 lg:rounded-[1.6rem]">
        <TransactionForm initialType={params.get('action') === 'income' ? 'income' : 'expense'}
          editTransaction={form.edit} repeatTransaction={form.repeat} onDone={() => { setTags(indexTransactionTags(owner)); setForm(null) }} onNavigate={() => setForm(null)}/>
      </SheetContent>
    </Sheet>}
  </section>
}
