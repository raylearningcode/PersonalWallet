import { describe, expect, it, vi } from 'vitest'
import { getCashPair, planMixedCash } from './cashChange'
import { saveTransactionEntry, type SaveEntryOptions } from './saveTransaction'
import type { Transaction, Wallet } from '@/types'

const notes: Wallet = { id: 'n', name: 'Notes', type: 'cash', cash_role: 'notes', currency: 'TWD', balance: 3000, default_change_wallet_id: 'c' }
const coins: Wallet = { ...notes, id: 'c', cash_role: 'coins' }
const wallets = [notes, coins]

describe('cash receipts', () => {
  it.each([
    [85, 100, 0, 0, 15, -100, 15], [135, 100, 35, 0, 0, -100, -35],
    [135, 200, 5, 0, 70, -200, 65], [135, 500, 0, 300, 65, -200, 65],
    [135, 500, 0, 200, 165, -300, 165], [35, 0, 50, 0, 15, 0, -35],
    [150, 200, 0, 0, 50, -200, 50], [305, 300, 5, 0, 0, -300, -5],
  ])('price %i with %i bills and %i coins', (price, bills, coins, billsBack, coinsBack, billsDelta, coinsDelta) => {
    const plan = planMixedCash(price, { bills: String(bills), coins: String(coins), billsBack: String(billsBack) })
    expect(plan).toMatchObject({ billsDelta, coinsDelta, receipt: { bills, coins, billsBack, coinsBack } })
    expect(billsDelta + coinsDelta).toBe(-price)
  })
  it('rejects invalid pair destinations and underpayment', () => {
    for (const override of [{ archived: true }, { user_id: 'other' }, { type: 'card' as const }, { currency: 'IDR' }, { id: 'unknown' }, { cash_role: 'digital_cash' as const }]) {
      expect(getCashPair(notes, [{ ...coins, ...override }])).toBeNull()
    }
    expect(planMixedCash(135, { bills: '100', coins: '34', billsBack: '' })).toBeNull()
    expect(planMixedCash(150, { bills: '200', coins: '', billsBack: '' }, 'notes'))
      .toMatchObject({ billsDelta: -150, coinsDelta: 0, receipt: { coinsBack: 50 } })
  })
})

const options: SaveEntryOptions = {
  type: 'expense', amount: '135', date: '2026-12-02', category: 'Food', description: 'Lunch', walletId: 'n',
  wallets, owner: 'guest', inputCurrency: 'TWD', baseCurrency: 'TWD', transferWalletId: '', cannotSaveTransfer: false,
  cashEnabled: true, cashTendered: '', showCashAssistant: true, changeBillsWalletId: '', changeCoinsWalletId: '',
  toBase: () => { throw new Error('unexpected live rate') },
  addTransaction: vi.fn(), updateTransaction: vi.fn(), deleteTransaction: vi.fn(), onDone: vi.fn(),
}

it('posts only the net gain and retains the gross tender in one group', async () => {
  const saveGroup = vi.fn(async ({ parent }: { parent: Transaction; children: Transaction[] }) => parent)
  await saveTransactionEntry({ ...options, saveGroup, tender: { bills: '200', coins: '5', billsBack: '' } })
  const { parent, children } = saveGroup.mock.calls[0][0]
  expect(parent).toMatchObject({ amount: 135, cash_tendered: 205, wallet_id: 'n',
    cash_receipt: { bills: 200, coins: 5, billsBack: 0, coinsBack: 70 } })
  expect(children).toMatchObject([{ type: 'transfer', amount: 65, transfer_wallet_id: 'c', linked_transaction_id: parent.id }])
  await saveTransactionEntry({ ...options, saveGroup, tender: { bills: '100', coins: '35', billsBack: '' } })
  expect(saveGroup.mock.calls[1][0]).toMatchObject({ parent: { wallet_splits: [{ amount: 100 }, { amount: 35 }] }, children: [] })
})

it('preserves a locked IDR receipt on title edits and converts new amounts at the saved rate', async () => {
  const saveGroup = vi.fn(async ({ parent }: { parent: Transaction; children: Transaction[] }) => parent)
  const tx: Transaction = { id: 'x', wallet_id: 'n', type: 'expense', date: options.date, category: 'Food', description: 'Old',
    needs_review: false, original_amount: 50000, amount: 100, original_currency: 'IDR', rate_idr_per_twd: '500', cash_tendered: 200 }
  const edit = { ...options, saveGroup, rate: '520', editId: tx.id, previous: [tx], wallets: [{ ...notes, currency: 'IDR' }],
    cashTendered: '100000', originalTender: '100000', inputCurrency: 'IDR' }
  await saveTransactionEntry({ ...edit, amount: 'Rp50.000' })
  await saveTransactionEntry({ ...edit, amount: '60,000' })
  expect(saveGroup.mock.calls[0][0].parent).toMatchObject({ amount: 100, original_amount: 50000, cash_tendered: 200 })
  expect(saveGroup.mock.calls[1][0].parent).toMatchObject({ amount: 120, original_amount: 60000, cash_tendered: 200 })
})
