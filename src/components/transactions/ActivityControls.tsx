import { useState } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { dateRange, type Period, type Scope } from '@/lib/activityScope'
import { formatDate, safeGet, todayLocal, toLocalDateStr } from '@/lib/utils'
import type { Wallet } from '@/types'
import { toast } from 'sonner'

export function ActivityPanel({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  return <Sheet open onOpenChange={v => { if (!v) close() }}>
    <SheetContent side="bottom" aria-describedby={undefined} className="activity mx-auto max-h-[88dvh] max-w-lg overflow-y-auto rounded-t-3xl px-5 pb-safe-10">
      <SheetTitle className="mb-4 pr-10 text-xl">{title}</SheetTitle>
      {children}
    </SheetContent>
  </Sheet>
}

export function WalletSelector({ scope, wallets, apply }: { scope: Scope; wallets: Wallet[]; apply: (s: Scope) => void }) {
  function option(name: string, wallet = '', group = '') {
    const selected = scope.wallet === wallet && scope.group === group
    return <button key={wallet || group} className="flex w-full items-center justify-between border-b py-3 text-left"
      aria-pressed={selected} onClick={() => apply({ wallet, group })}>
      {name}{selected && <Check size={18} />}
    </button>
  }
  return <>
    {option('All wallets')}
    {['Taiwan', 'Indonesia'].map(group => option(group, '', group))}
    {['Taiwan', 'Indonesia', ''].map(group => {
      const list = wallets.filter(w => (w.group_name ?? '') === group)
      if (!list.length) return null
      return <details key={group} open={list.some(w => w.id === scope.wallet)}>
        <summary className="cursor-pointer py-3 text-muted-foreground">{group || 'Ungrouped'} wallets ({list.length})</summary>
        <div className="pl-5">{list.map(w => option(w.name + ' · ' + w.currency + (w.archived ? ' · Archived' : ''), w.id))}</div>
      </details>
    })}
  </>
}

export function PeriodNav({ period, apply, open }: { period: Period; apply: (p: Period) => void; open: () => void }) {
  const { from, to } = period
  const month = (from || to || todayLocal()).slice(0, 7)
  const full = dateRange(month)
  const [year, m] = month.split('-').map(Number)
  const label = !from && !to ? 'All dates' : full.from === from && full.to === to
    ? new Date(year, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
    : from && to === from ? formatDate(from) : [from && formatDate(from), to && formatDate(to)].join(' – ')
  return <div className="-ml-2 flex min-w-0 items-center">
    <button aria-label="Previous month" onClick={() => apply(dateRange(month, 1, -1))}><ChevronLeft size={18}/></button>
    <button className="flex items-center gap-1 text-[15px] font-semibold" onClick={open}>{label}<ChevronDown size={15}/></button>
    <button aria-label="Next month" onClick={() => apply(dateRange(month, 1, 1))}><ChevronRight size={18}/></button>
  </div>
}

export function PeriodPicker({ owner, period, apply }: { owner: string; period: Period; apply: (p: Period) => void }) {
  const today = todayLocal()
  const month = today.slice(0,7)
  const monday = new Date()
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
  const key = owner + ':finpath_trip'
  const saved = safeGet(key)
  const [from, setFrom] = useState(period.from || today)
  const [to, setTo] = useState(period.to || today)
  const valid = !!from && !!to && from <= to
  const presets: Record<string, Period> = {
    'This week': { from: toLocalDateStr(monday), to: today },
    'This month': dateRange(month), 'Last month': dateRange(month,1,-1),
    'Last 3 months': dateRange(month,3), 'This year': dateRange(today.slice(0,4) + '-12',12),
    'All dates': { from: '', to: '' },
  }
  if (saved && /^\d{4}-\d\d-\d\d,\d{4}-\d\d-\d\d$/.test(saved)) {
    const [start,end] = saved.split(',')
    presets['Saved trip · ' + formatDate(start) + ' – ' + formatDate(end)] = { from: start, to: end }
  }
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2">{Object.entries(presets).map(([name,p]) =>
      <Button variant="secondary" key={name} onClick={() => apply(p)}>{name}</Button>)}</div>
    <label>Month<input type="month" value={from.slice(0,7)} onChange={e => e.target.value && apply(dateRange(e.target.value))}/></label>
    <label>From<input type="date" value={from} onChange={e => setFrom(e.target.value)}/></label>
    <label>Through<input type="date" value={to} onChange={e => setTo(e.target.value)}/></label>
    {!valid && <p role="alert">Choose a start date on or before the end date.</p>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={!valid} onClick={() => apply({ from, to })}>Apply dates</Button>
      <Button disabled={!valid} variant="secondary" onClick={() => {
        try { localStorage.setItem(key, from + ',' + to); apply({ from, to }) }
        catch { toast.error('Could not save trip dates on this device') }
      }}>Save as trip</Button>
    </div>
  </div>
}
