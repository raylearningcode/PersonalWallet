import { describe, expect, it } from 'vitest'
import type { Transaction, Wallet } from '@/types'
import { getWalletBalances, getCategoryInsights } from './financeOs'
import { getMonthlyRollover, inCategoryPeriod } from './budget'
import { spendingAllocation, spendingAmount, sumMoney, transactionsCsv, unresolvedPostings } from './activity'

const wallets: Wallet[] = [
  { id: 'id', name: 'Bank', currency: 'IDR', type: 'bank', balance: 1000000 },
  { id: 'tw', name: 'Cash', currency: 'TWD', type: 'cash', balance: 10000 },
]
const lunch: Transaction = {
  id: 'a', description: 'Lunch', amount: 100, original_amount: 50000, original_currency: 'IDR',
  type: 'expense', category: 'Food', date: '2026-12-31', needs_review: false, wallet_id: 'id',
  rate_idr_per_twd: '500',
}
const split: Transaction = { ...lunch, original_currency: 'TWD', amount: 150, original_amount: 150,
  wallet_id: null, wallet_splits: [{ wallet_id: 'tw', amount: 90 }, { wallet_id: 'card', amount: 60 }],
  category: 'Split', split_portions: [{ category: 'Food', amount: 100 }, { category: 'Household', amount: 50 }],
}
const exchange: Transaction = { ...lunch, id: 'x', type: 'transfer', amount: 1000, original_amount: 500000,
  transfer_wallet_id: 'tw', destination_amount: 1000 }
const fee: Transaction = { ...lunch, id: 'f', category: 'Transfer Fee', amount: 10, original_amount: 5000,
  linked_transaction_id: exchange.id, is_system_generated: true }

describe('posted activity', () => {
  it('includes the last local date of a reset cycle exactly once across years', () => {
    const category = { id: '1', name: 'Food', color: '', yearly_allocated: 500, budget_period: 'monthly' as const, reset_start_day: 25 }
    const december = new Date(2026, 11, 1)
    expect(inCategoryPeriod('2026-12-25', category, december)).toBe(true)
    expect(inCategoryPeriod('2027-01-24', category, december)).toBe(true)
    expect(inCategoryPeriod('2027-01-25', category, december)).toBe(false)
  })
  it('counts a signed adjustment only in the native balance and exports its count ID', () => {
    const correction = { ...exchange, transfer_wallet_id: null, destination_amount: null, count_id: 'count-1', adjustment_delta: -50 }
    expect(getWalletBalances(wallets, [correction]).get('id')).toBe(999950)
    expect(spendingAmount(correction)).toBe(0)
    expect(transactionsCsv([correction], wallets, 'TWD')).toContain('count-1')
  })
  it('uses the saved independent portions and discloses an unknown intersection', () => {
    expect(spendingAmount(split)).toBe(150)
    expect(spendingAmount(split, 'card')).toBe(60)
    expect(spendingAmount(split, undefined, 'food')).toBe(100)
    expect(spendingAllocation(split, 'tw', 'Food')).toBeNull()
    expect(spendingAllocation(split, 'other', 'Food')).toBe(0)
  })

  it('sums saved cents, fees and recurring expenses without principal or routed change', () => {
    const change = { ...exchange, is_system_generated: true }
    const recurring = { ...lunch, type: 'recurring' as const, amount: 85 }
    expect(sumMoney([recurring, exchange, change, { ...fee, amount: 15 }].map(t => spendingAmount(t)))).toBe(100)
    expect(sumMoney([0.1, 0.2])).toBe(0.3)
  })

  it('exports original values for every posting, with stable IDs and escaped text', () => {
    const csv = transactionsCsv([lunch, { ...lunch, id: 'b', description: 'Tea, "ice"' }, exchange, fee], wallets, 'TWD')
    expect(csv.split('\n')).toHaveLength(6)
    expect(csv).toContain('-50000,IDR,50000,IDR,100,TWD,500')
    expect(csv).toContain('"Tea, ""ice"""')
    expect(csv).toContain('2026-12-31')
    expect(csv).toContain('fee')
    expect(csv).toContain('b:source')
  })
  it('applies native receipt and both actual exchange legs, including the separate debit', () => {
    expect(getWalletBalances(wallets, [lunch]).get('id')).toBe(950000)
    expect(getWalletBalances(wallets, [exchange, fee])).toEqual(new Map([['id', 495000], ['tw', 11000]]))
  })

  it('does not fabricate a settlement on a legacy foreign card receipt', () => {
    expect(getWalletBalances(wallets, [{ ...lunch, wallet_id: 'tw' }]).get('tw')).toBe(10000)
    expect(unresolvedPostings(wallets, [{ ...lunch, wallet_id: 'tw' }])).toHaveLength(1)
  })

  it('counts split categories and fees in period insights and rollover', () => {
    const categories = [{ id: '1', name: 'Food', color: '', yearly_allocated: 500, budget_period: 'monthly' as const }]
    expect(getCategoryInsights([split], categories, new Date(2026, 11, 31))[0].spent).toBe(100)
    expect(getMonthlyRollover([exchange, fee], 'Transfer Fee', 50, new Date(2027, 0, 1))).toBe(40)
  })
})
