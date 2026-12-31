import { describe, expect, it } from 'vitest'
import { buildActivityIndex, dateRange, projectActivity } from './activityScope'
import type { Transaction, Wallet } from '@/types'

const wallets: Wallet[] = [
  { id: 'a', group_name: 'Taiwan', name: 'Bank', balance: 0, currency: 'TWD', type: 'bank' },
  { id: 'b', group_name: 'Indonesia', name: 'Cash', balance: 0, currency: 'IDR', type: 'cash' },
]
const tx = (id: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
  id, amount, description: 'Tea', type: 'expense', category: 'Food', date: '2028-01-20',
  wallet_id: 'a', needs_review: false, original_amount: amount, original_currency: 'TWD', ...extra,
})
const scope = { from: '2028-01-01', to: '2028-01-31', group: '', wallet: '', q: '', category: '', filter: 'all', review: false }
function view(rows: Transaction[], filters: Partial<typeof scope> = {}) {
  return projectActivity(buildActivityIndex(rows, wallets, new Map()), { ...scope, ...filters })
}

describe('activity scopes', () => {
  it('uses local calendar months including leap day and December rollover', () => {
    expect(dateRange('2028-02', 3)).toEqual({ from: '2027-12-01', to: '2028-02-29' })
    expect(dateRange('2027-12', 3)).toEqual({ from: '2027-10-01', to: '2027-12-31' })
  })

  it('includes inclusive trip dates, separates matched totals and keeps original money', () => {
    const rows = [
      tx('1', 140, {date: '2028-01-01'}), tx('2', 4200, { category: 'Rent' }),
      tx('3', 500, { wallet_id: 'b', date: '2028-01-18', original_currency: 'IDR', original_amount: 250000 }),
      tx('4', 260, { wallet_id: 'b', date: '2028-02-15', original_currency: 'IDR', original_amount: 130000 }),
    ]
    const trip = { from: '2028-01-18', to: '2028-02-15' }
    expect(view(rows).spent).toBe(4840)
    expect(view(rows, {group: 'Indonesia'})).toMatchObject({spent: 500, nativeSpent: 250000})
    expect(view(rows, trip).spent).toBe(4960)
    expect(view(rows, { ...trip, group: 'Indonesia' })).toMatchObject({spent: 760, nativeSpent: 380000})
    expect(view(rows, { ...trip, category: 'Food' })).toMatchObject({spent: 4960, matched: 760})
  })

  it('keeps change and fees attached through type filters', () => {
    const rows = [
      tx('1', 85), tx('2', 15, {linked_transaction_id:'1',type:'transfer',category:'Transfer',is_system_generated:true}),
      tx('3', 1000, {type:'transfer', category:'Transfer'}),
      tx('4', 15, {linked_transaction_id:'3',category:'Transfer Fee',is_system_generated:true}),
    ]
    const result = view(rows, { filter: 'expense' })
    expect(result.rows).toHaveLength(2)
    expect(result.rows.every(row => row.children.length === 1)).toBe(true)
    expect(result.matched).toBe(100)
    expect(view(rows,{filter:'transfer'}).matched).toBe(0)
  })

  it('shows incoming change as movement with zero spend in the receiving wallet', () => {
    const rows = [tx('1',85), tx('2',15,{wallet_id:'a',transfer_wallet_id:'b',
      linked_transaction_id:'1',type:'transfer',category:'Transfer',is_system_generated:true})]
    const result = view(rows,{wallet:'b'})
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].movement?.id).toBe('2')
    expect(result.spent).toBe(0)
    expect(view(rows,{wallet:'b',filter:'expense'}).rows).toHaveLength(0)
  })

  it('ranks exact amounts first without deduplicating equal transactions or dropping the last page', () => {
    const rows = Array.from({length:10000}, (_,i) => tx(String(i), i < 2 ? 40 : 140))
    const result = view(rows,{q:'40'})
    expect(result.rows.slice(0,2).map(r => r.tx.id)).toEqual(['1','0'])
    expect(new Set(result.rows.map(r => r.tx.id)).size).toBe(10000)
    expect(result.matched).toBe(1399800)
  })
})
