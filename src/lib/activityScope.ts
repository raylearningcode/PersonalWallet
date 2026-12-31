import type { Transaction, Wallet } from '@/types'
import { spendingAllocation, sumMoney } from './activity'
import type { Tag } from './tags'
import { toLocalDateStr } from './utils'

export type Scope = { wallet: string; group: string }
export type Period = { from: string; to: string }
export type ActivityFilters = Scope & Period & { filter: string; q: string; category: string; review: boolean }

// In-memory only. A new launch starts in All wallets.
const scopes = new Map<string, Scope>()
export function getActivityScope(owner: string) {
  return scopes.get(owner) ?? { wallet: '', group: '' }
}
export function setActivityScope(owner: string, { wallet, group }: Scope) {
  scopes.set(owner, { wallet, group })
}

export function dateRange(month: string, count = 1, offset = 0): Period {
  const [year, m] = month.split('-').map(Number)
  return {
    from: toLocalDateStr(new Date(year, m + offset - count, 1)),
    to: toLocalDateStr(new Date(year, m + offset, 0)),
  }
}

export function buildActivityIndex(txs: Transaction[], wallets: Wallet[], tags: Map<string, Tag[]>) {
  const walletMap = new Map(wallets.map(w => [w.id, w]))
  const related = new Map<string, Transaction[]>()
  const roots = new Set(txs.filter(t => !t.is_system_generated).map(t => t.id))
  for (const t of txs) {
    if (!t.is_system_generated || !t.linked_transaction_id || !roots.has(t.linked_transaction_id)) continue
    const list = related.get(t.linked_transaction_id) ?? []
    list.push(t)
    related.set(t.linked_transaction_id, list)
  }
  const events = txs
    .filter(t => !t.is_system_generated || !roots.has(t.linked_transaction_id ?? ''))
    .sort((a,b) => b.date.localeCompare(a.date) || (b.created_at ?? '').localeCompare(a.created_at ?? '') || b.id.localeCompare(a.id))
    .map(tx => {
      const children = related.get(tx.id) ?? []
      const parts = [tx, ...children]
      const walletIds = (t: Transaction) => t.wallet_splits?.length
        ? t.wallet_splits.map(w => w.wallet_id) : [t.wallet_id, t.transfer_wallet_id].filter((id): id is string => !!id)
      const sources = walletIds(tx).map(id => walletMap.get(id)?.name ?? 'Unknown wallet')
      const method = sources.join(tx.type === 'transfer' ? ' → ' : ' + ')
      const search = parts.flatMap(t => [
        t.description, t.category, t.date, ...walletIds(t).map(id => walletMap.get(id)?.name),
        ...t.split_portions?.map(s => s.category) ?? [], ...tags.get(t.id)?.map(tag => tag.name) ?? [],
      ]).join(' ').toLowerCase()
      const amounts = parts.flatMap(t => [t.original_amount, t.amount, t.destination_amount]).filter(v => v != null).map(String)
      const entries = parts.map(t => ({ t, ids: walletIds(t) }))
      return { tx, children, method, search, amounts, entries, review: parts.some(t => t.needs_review) }
    })
  return { walletMap, events }
}

export function projectActivity(index: ReturnType<typeof buildActivityIndex>, f: ActivityFilters) {
  const q = f.q.trim().toLowerCase()
  const numeric = q.replace(/^(rp|nt\$)\s*/, '').replace(/[.,](?=\d{3}(?:[.,]|$))/g, '')
  const exact = /^\d+(\.\d+)?$/.test(numeric)
  const rows: { tx: Transaction; children: Transaction[]; method: string; movement?: Transaction; spent: number; exact: boolean; review: boolean }[] = []
  const spend: number[] = [], income: number[] = [], native: number[] = []
  const currencies = new Set<string>()
  let incomplete = false
  for (const event of index.events) {
    const { tx, children, method, entries, review } = event
    if ((f.from && tx.date < f.from) || (f.to && tx.date > f.to)) continue
    const matchedQuery = !q || event.search.includes(q) || (exact && event.amounts.some(a => a.includes(numeric)))
    let show = false, spent = 0
    let movement: Transaction | undefined
    for (const { t, ids } of entries) {
      if (t.is_system_generated && t.type === 'transfer' && !t.count_id) {
        if (f.wallet && t.transfer_wallet_id === f.wallet && matchedQuery && !f.category &&
          (!f.review || review) && (f.filter === 'all' || f.filter === 'transfer')) movement = t
        continue
      }
      const scoped = f.wallet || f.group
      const matching = scoped ? ids.filter(id => f.wallet ? id === f.wallet : index.walletMap.get(id)?.group_name === f.group) : ids
      if (scoped && !matching.length) continue
      const partial = matching.length < ids.length && !!t.wallet_splits?.length
      function allocation(category?: string) {
        if (!partial) return spendingAllocation(t, undefined, category)
        const shares = matching.map(id => spendingAllocation(t, id, category))
        if (shares.includes(null)) { incomplete = true; return 0 }
        return sumMoney(shares as number[])
      }
      const value = allocation() ?? 0
      spend.push(value)
      if (t.type === 'income') income.push(t.amount)
      if (value) {
        currencies.add(partial ? '' : t.original_currency)
        native.push(t.original_amount ?? t.amount)
      }
      if (t.type !== 'transfer' && t.amount === 0 && t.original_amount > 0) incomplete = true
      if (!matchedQuery || (f.review && !review)) continue
      if (f.filter !== 'all' && (t.type === 'recurring' ? 'expense' : t.type) !== f.filter) continue
      if (f.category && !(t.split_portions?.length
        ? t.split_portions.some(p => p.category === f.category) : t.category === f.category)) continue
      show = true
      spent += f.category ? allocation(f.category) ?? 0 : value
    }
    if (show || movement) rows.push({ tx, children, method, movement: show ? undefined : movement, spent, exact: exact && event.amounts.includes(numeric), review })
  }
  if (exact) rows.sort((a,b) => Number(b.exact) - Number(a.exact))
  const days = new Map<string, number[]>()
  for (const r of rows) {
    const amounts = days.get(r.tx.date) ?? []
    amounts.push(r.spent)
    days.set(r.tx.date, amounts)
  }
  return {
    rows, spent: sumMoney(spend), income: sumMoney(income), matched: sumMoney(rows.map(r => r.spent)), incomplete,
    days: new Map([...days].map(([date, amounts]) => [date, sumMoney(amounts)])),
    nativeCurrency: currencies.size === 1 ? [...currencies][0] : '', nativeSpent: sumMoney(native),
  }
}

export type ActivityRow = ReturnType<typeof projectActivity>['rows'][number]
