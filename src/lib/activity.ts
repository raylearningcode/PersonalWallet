import type { Transaction, Wallet } from '@/types'
import { cents } from './exchange'

export function sumMoney(amounts: number[]) {
  return amounts.reduce((sum, value) => sum + cents(value), 0) / 100
}

export function isInternalChange(t: Transaction) {
  return t.type === 'transfer' && t.adjustment_delta == null && !!t.is_system_generated
}

export function isSpending(t: Transaction) {
  return t.type === 'recurring' || (t.type === 'expense' && (!t.is_system_generated || !!t.linked_transaction_id))
}

export function involvesWallet(t: Transaction, id?: string) {
  return !id || t.wallet_id === id || t.transfer_wallet_id === id || !!t.wallet_splits?.some(p => p.wallet_id === id)
}

// Historical wallet and category allocations are independent margins. Their
// intersection is known only if at least one margin covers the entire event.
export function spendingAllocation(t: Transaction, walletId?: string, categoryId?: string): number | null {
  if (!isSpending(t)) return 0
  const total = cents(t.amount) / 100
  let wallet = total
  let category = total
  if (walletId) {
    wallet = t.wallet_splits?.length
      ? sumMoney(t.wallet_splits.filter(p => p.wallet_id === walletId).map(p => p.amount))
      : t.wallet_id === walletId ? total : 0
  }
  if (categoryId) {
    const key = categoryId.toLowerCase()
    category = t.split_portions?.length
      ? sumMoney(t.split_portions.filter(p => p.category.toLowerCase() === key).map(p => p.amount))
      : t.category.toLowerCase() === key ? total : 0
  }
  if (!wallet || !category) return 0
  if (wallet !== total && category !== total) return null
  return wallet === total ? category : wallet
}

export function spendingAmount(t: Transaction, walletId?: string, categoryId?: string): number {
  return spendingAllocation(t, walletId, categoryId) ?? 0
}

export function spendingTotal(rows: Transaction[], walletId?: string, category?: string) {
  return sumMoney(rows.map(t => spendingAmount(t, walletId, category)))
}

export function incomeTotal(rows: Transaction[], walletId?: string) {
  return sumMoney(rows.filter(t => t.type === 'income' && (!walletId || t.wallet_id === walletId)).map(t => t.amount))
}

type Posting = { id: string; wallet?: Wallet; delta: number | null; base: number | null; role: string }

export function walletPostings(t: Transaction, wallets: Map<string, Wallet>): Posting[] {
  const wallet = wallets.get(t.wallet_id ?? '')
  const amount = wallet?.currency === t.original_currency ? t.original_amount : null
  if (t.adjustment_delta != null) {
    return [{ id: 'adjustment', wallet, delta: amount == null ? null : t.adjustment_delta, base: null, role: 'adjustment' }]
  }
  if (t.type === 'transfer') {
    const destination = wallets.get(t.transfer_wallet_id ?? '')
    const delivered = destination?.currency === wallet?.currency ? amount : t.destination_amount
    const known = !!destination && amount != null && delivered != null
    const role = isInternalChange(t) ? 'change' : t.destination_amount != null ? 'exchange' : 'transfer'
    return [
      { id: 'source', wallet, delta: known ? -amount : null, base: t.amount, role: role + '_out' },
      { id: 'destination', wallet: destination, delta: known ? delivered : null, base: null, role: role + '_in' },
    ]
  }
  if (t.wallet_splits?.length) {
    const legs = t.wallet_splits.map((p, index) => {
      const wallet = wallets.get(p.wallet_id)
      const native = p.original_amount ?? (t.original_amount === t.amount ? p.amount : null)
      const delta = wallet?.currency === t.original_currency && native != null ? -native : null
      return { id: 'split-' + index, wallet, delta, base: p.amount, role: 'purchase' }
    })
    return legs.some(leg => leg.delta === null) ? legs.map(p => ({ ...p, delta: null })) : legs
  }
  const role = t.type === 'income' ? 'income' : t.is_system_generated && t.linked_transaction_id ? 'fee' : 'purchase'
  return [{ id: 'source', wallet, base: t.amount, role,
    delta: amount == null ? null : t.type === 'income' ? amount : -amount }]
}

export function unresolvedPostings(wallets: Wallet[], rows: Transaction[]) {
  const index = new Map(wallets.map(w => [w.id, w]))
  return rows.filter(t => (t.wallet_id || t.wallet_splits?.length || t.transfer_wallet_id)
    && walletPostings(t, index).some(leg => leg.delta == null))
}

function csvField(value: string | number | null | undefined) {
  if (value == null) return ''
  if (typeof value === 'number') return String(value)
  const text = /^\s*[=+@-]/.test(value) ? "'" + value : value
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
}

// One row per posting. Base is allocated to the funding side only.
// A blank native delta means the legacy settlement requires review.
export function transactionsCsv(rows: Transaction[], wallets: Wallet[], baseCurrency: string): string {
  const index = new Map(wallets.map(w => [w.id, w]))
  const header = 'Event ID,Leg ID,Role,Date,Description,Category,Type,Wallet ID,Wallet,Destination ID,Destination,Native delta,Native currency,Original price,Original currency,Saved base,Base currency,IDR per TWD,Rate source,Fee,Category splits'
  const result = [header]
  for (const t of rows) {
    const event = t.count_id || (t.is_system_generated && t.linked_transaction_id) || t.id
    for (const leg of walletPostings(t, index)) {
      result.push([
        event, t.id + ':' + leg.id, leg.role, t.date, t.description, t.category, t.type,
        leg.wallet?.id ?? t.wallet_id, leg.wallet?.name, t.transfer_wallet_id, index.get(t.transfer_wallet_id ?? '')?.name,
        leg.delta, leg.wallet?.currency, t.original_amount, t.original_currency, leg.base, baseCurrency,
        t.rate_idr_per_twd, t.destination_amount != null ? 'actual' : t.rate_idr_per_twd ? 'manual' : 'unspecified',
        leg.role === 'fee' ? t.original_amount : null, t.split_portions?.length ? JSON.stringify(t.split_portions) : null,
      ].map(csvField).join(','))
    }
  }
  return result.join('\r\n')
}
