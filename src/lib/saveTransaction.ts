// Shared transaction-entry save flow.
//
// QuickAddSheet, the AddTransaction page, and the Transactions add/edit sheet
// each re-implemented the same validate → payload → cash-change → toast
// sequence. This module is the single implementation they all call, so
// validation, cash routing, and edit cleanup can never drift apart again.

import { parseNumberInput } from '@/lib/numberInput'
import {
  validateSplitAmounts, validateWalletSplits,
  planCashChange, buildChangeTransferPayloads,
} from '@/lib/cashSave'
import { hapticSuccess } from '@/lib/haptics'
import { toast } from 'sonner'
import { allocateBase, idrToTwd } from './exchange'
import { getCashPair, getFiftyCoinRouting, planMixedCash, type CashDraft } from './cashChange'
import type { RecurringRule, Transaction, Wallet } from '@/types'

export type TransactionEntryInput = Omit<Transaction, 'id' | 'created_at'>
export type EntryType = 'income' | 'expense' | 'transfer'

export const LAST_CATEGORY_KEY = 'finpath_last_category'
export const LAST_WALLET_KEY = 'finpath_last_wallet'

export const INCOME_CATEGORIES = ['Wage', 'Gift', 'Refund', 'Allowance', 'Other income']

export interface SaveEntryOptions {
  type: EntryType
  amount: string
  inputCurrency: string
  date: string
  description: string
  category: string
  walletId: string
  transferWalletId: string
  cannotSaveTransfer: boolean
  cashEnabled: boolean
  cashTendered: string
  /** Cash UI is visible (cash wallet) — a stale cashEnabled on a non-cash wallet must not block save */
  showCashAssistant: boolean
  changeBillsWalletId: string
  changeCoinsWalletId: string
  splitEnabled?: boolean
  splitPortions?: { category: string; amount: string }[]
  multiWalletEnabled?: boolean
  walletSplits?: { wallet_id: string; amount: string }[]
  toBase: (amount: number, currency: string) => number
  addTransaction: (payload: TransactionEntryInput) => Promise<Transaction | undefined>
  updateTransaction: (patch: { id: string } & Partial<Transaction>) => Promise<unknown>
  deleteTransaction: (id: string) => Promise<unknown>
  /** Called after a successful save (reset + close, or navigate back) */
  onDone: (id: string) => void
  owner?: string
  wallets?: Wallet[]
  rate?: string
  baseCurrency?: string
  previous?: Transaction[]
  originalTender?: string
  tender?: CashDraft
  saveGroup?: (group: { parent: Transaction; children: Transaction[]; previous?: Transaction[] }) => Promise<Transaction>
  /** Edit mode: update this transaction instead of inserting a new one. */
  editId?: string
  /** Fields preserved through an edit (recurring linkage). */
  editPreserve?: { recurring_rule_id: string | null; recurring_due_date: string | null }
  /** System-generated rows linked to the edited transaction, deleted before the update. */
  editCleanup?: { prevLinkedId: string | null; linkedTxIds: string[]; feeTxIds: string[] }
  /** Transfer fee to (re)create on edit when type is 'transfer'. */
  transferFeeEnabled?: boolean
  transferFeeAmount?: string
  /** When editing a payment that belongs to a recurring rule: also update the
   *  rule so future due payments match. Both must be set together. */
  editRuleId?: string
  updateRule?: (patch: { id: string } & Partial<RecurringRule>) => Promise<unknown>
}

/** Validate once and build the complete purchase before touching storage. */
export async function saveTransactionEntry(o: SaveEntryOptions): Promise<boolean> {
  const fail = (message: string) => { toast.error(message); return false }
  const parse = (text: string) => parseNumberInput(text, o.inputCurrency)
  const price = parse(o.amount)
  const old = o.previous?.[0]
  const samePrice = old && old.original_currency === o.inputCurrency && old.original_amount === price
  const source = o.wallets?.find(w => w.id === o.walletId)
  const pair = source && o.wallets ? getCashPair(source, o.wallets) : null
  const cash = o.showCashAssistant && o.cashEnabled && o.type === 'expense' && !o.multiWalletEnabled
  const mixed = cash && pair && o.inputCurrency === 'TWD'
  const plan = mixed && o.tender ? planMixedCash(price, o.tender, getFiftyCoinRouting()) : null
  const given = cash ? plan?.given ?? parse(o.cashTendered) : 0
  const fee = o.type === 'transfer' && o.transferFeeEnabled ? parse(o.transferFeeAmount ?? '') : 0
  const funding = o.multiWalletEnabled ? (o.walletSplits ?? []).map(w => w.wallet_id) : [o.walletId]
  const category = o.type === 'transfer' ? 'Transfer' : o.splitEnabled ? 'Split' : o.category
  if (!price) return fail('Please enter a valid amount')
  if (!o.date) return fail('Please enter a date')
  if (o.cannotSaveTransfer || (o.type === 'transfer' && (!o.transferWalletId || o.walletId === o.transferWalletId))) return fail('Select two different wallets for a transfer')
  if (o.editId && o.type !== 'transfer' && !o.description.trim()) return fail('Please enter a merchant name')
  if (!category || (o.splitEnabled && o.splitPortions?.some(p => !p.category))) return fail('Please select a category')
  if (funding.some(id => !id)) return fail('Please select a wallet')
  if (new Set(funding).size !== funding.length) return fail('Use each wallet only once')
  if (o.type === 'transfer') funding.push(o.transferWalletId)
  if (o.wallets && funding.some(id => !o.wallets?.some(w => w.id === id && !w.archived &&
    (!w.user_id || w.user_id === o.owner) && w.currency === o.inputCurrency))) {
    return fail('Choose active wallets in the same currency as the amount')
  }
  if (source?.type === 'cash' && o.inputCurrency === 'TWD' && !Number.isInteger(price) && !samePrice) return fail('Enter whole TWD for cash')
  if (mixed && !plan) return fail('Check bills, coins and change. Cash given must cover the price.')
  if (cash && !given) return fail('Enter the cash amount given')
  if (cash && given < price) return fail('Cash given must be at least the expense amount')
  if (cash && o.inputCurrency === 'TWD' && !Number.isInteger(given)) return fail('Enter whole TWD for cash')
  if (o.type === 'transfer' && o.transferFeeEnabled && !fee) return fail('Enter a valid transfer fee')
  const splitError = o.splitEnabled && validateSplitAmounts(price, o.splitPortions ?? [], o.inputCurrency)
  const walletError = o.multiWalletEnabled && validateWalletSplits(price, o.walletSplits ?? [], o.inputCurrency)
  if (splitError || walletError) return fail(splitError || walletError || 'Check split amounts')

  const idr = o.inputCurrency === 'IDR' && o.baseCurrency === 'TWD'
  const rate = old ? old.rate_idr_per_twd : o.rate
  if (idr && !samePrice && !rate) return fail('Enter a fixed IDR rate before saving')
  const convert = (n: number) => {
    if (o.inputCurrency === o.baseCurrency) return n
    if (idr) return rate ? idrToTwd(n, rate) ?? NaN : NaN
    if (old && old.original_currency === o.inputCurrency) return Math.round(n * old.amount * 100 / old.original_amount) / 100
    return o.toBase(n, o.inputCurrency)
  }
  const base = samePrice ? old.amount : convert(price)
  if (!Number.isFinite(base) || base < 0) return fail('Check the reporting rate')
  const travel = o.owner === 'guest' || import.meta.env.VITE_TRAVEL_WRITES === 'true'
  const description = o.description.trim() || (o.type === 'transfer' ? 'Transfer' : `${category} ${o.type}`)
  const parts = o.splitPortions ?? []
  const splits = o.walletSplits ?? []
  const allocate = (rows: { id: string; amount: string }[]) => {
    const native = rows.map(r => ({ id: r.id, amount: parse(r.amount) }))
    const amounts = o.baseCurrency === o.inputCurrency ? native.map(r => r.amount) : allocateBase(base, native)
    return amounts.map((amount, i) => ({ amount, ...(travel && { original_amount: native[i].amount }) }))
  }
  const portions = o.splitEnabled ? allocate(parts.map(p => ({ id: p.category, amount: p.amount }))).map((p, i) => ({ ...p, category: parts[i].category })) : null
  let allocations = o.multiWalletEnabled ? allocate(splits.map(s => ({ id: s.wallet_id, amount: s.amount }))).map((s, i) => ({ ...s, wallet_id: splits[i].wallet_id })) : null
  let payer = o.walletId
  let routed = 0
  let destination = ''
  if (plan && pair) {
    if (plan.billsDelta < 0 && plan.coinsDelta < 0) {
      const cashSplits = [{ id: payer, amount: String(-plan.billsDelta) }, { id: pair.id, amount: String(-plan.coinsDelta) }]
      allocations = allocate(cashSplits).map((s, i) => ({ ...s, wallet_id: cashSplits[i].id }))
    } else {
      if (plan.coinsDelta < 0) payer = pair.id
      destination = payer === pair.id ? o.walletId : pair.id
      routed = Math.max(0, plan.coinsDelta, plan.billsDelta)
    }
  }
  const previousFee = o.previous?.find(t => t.is_system_generated && t.category === 'Transfer Fee')
  const sameTender = samePrice && o.originalTender === o.cashTendered && !plan && cash
  const tendered = sameTender ? old.cash_tendered : cash ? convert(given) : null
  if (tendered != null && !Number.isFinite(tendered)) return fail('Check the cash conversion')
  const payload: TransactionEntryInput = {
    description, amount: base, original_amount: price, original_currency: o.inputCurrency,
    type: o.type, category, wallet_id: allocations ? null : payer,
    transfer_wallet_id: o.type === 'transfer' ? o.transferWalletId : null,
    recurring_rule_id: o.editPreserve?.recurring_rule_id ?? null,
    recurring_due_date: o.editPreserve?.recurring_due_date ?? null,
    date: o.date, needs_review: false, cash_tendered: tendered ?? null,
    split_portions: portions, wallet_splits: allocations,
    ...(travel && { rate_idr_per_twd: idr ? rate ?? null : null, cash_receipt: plan?.receipt ?? null }),
  }

  const parentId = o.editId ?? crypto.randomUUID()
  const children: TransactionEntryInput[] = []
  if (routed || (!o.wallets && cash && given > price)) {
    children.push(...buildChangeTransferPayloads({
      savedTxId: parentId, safeDescription: description, walletId: payer,
      changeBillsWalletId: plan ? '' : o.changeBillsWalletId,
      changeCoinsWalletId: plan ? destination : o.changeCoinsWalletId,
      plan: plan ? { isTWD: true, bills: 0, coins: routed, change: routed } : planCashChange(price, given, o.inputCurrency),
      date: o.date, inputCurrency: o.inputCurrency, toBase: convert,
    }) as TransactionEntryInput[])
  }
  if (fee) {
    const feeBase = previousFee?.original_amount === fee && previousFee.original_currency === o.inputCurrency ? previousFee.amount : convert(fee)
    if (!Number.isFinite(feeBase)) return fail('Check the fee conversion')
    children.push({
      ...payload, description: `Transfer fee${description !== 'Transfer' ? ' — ' + description : ''}`,
      amount: feeBase, original_amount: fee, type: 'expense', category: 'Transfer Fee',
      transfer_wallet_id: null, recurring_rule_id: null, recurring_due_date: null,
      is_system_generated: true, linked_transaction_id: parentId,
    })
  }
  if (old?.is_system_generated) return fail('Edit the original transaction instead')
  if (old?.linked_transaction_id && !o.previous?.some(t => t.id === old.linked_transaction_id)) return fail('Review missing linked transactions before editing')
  if (!o.saveGroup && o.owner && (children.length || (o.previous?.length ?? 0) > 1)) return fail('Linked payments require group saving. Your draft is still here.')
  try {
    let savedId = parentId
    if (o.saveGroup) {
      const linked = children.map(c => ({ ...c, id: o.previous?.find(t => t.is_system_generated && t.type === c.type)?.id ?? crypto.randomUUID() }))
      const parent = { ...old, ...payload, id: parentId, linked_transaction_id: linked.find(t => t.type === 'transfer')?.id ?? null }
      await o.saveGroup({ parent, children: linked, previous: o.previous })
    } else {
      if (o.editId) {
        await o.updateTransaction({ id: o.editId, ...payload })
        const cleanup = o.editCleanup
        if (cleanup) {
          const ids = new Set([cleanup.prevLinkedId, ...cleanup.linkedTxIds, ...cleanup.feeTxIds])
          for (const id of ids) if (id && id !== o.editId) await o.deleteTransaction(id)
        }
      } else {
        const saved = await o.addTransaction(payload)
        if (!saved?.id) return fail('Payment was not confirmed. Check your history before retrying.')
        savedId = saved.id
      }
      for (const child of children) {
        const saved = await o.addTransaction({ ...child, linked_transaction_id: savedId })
        if (child.type === 'transfer' && saved?.id) await o.updateTransaction({ id: savedId, linked_transaction_id: saved.id })
      }
    }
    if (o.editRuleId && o.updateRule) {
      try {
        await o.updateRule({ id: o.editRuleId, description, category, amount: base, original_amount: price, original_currency: o.inputCurrency })
      } catch { toast.error('Payment saved. The recurring rule could not be updated.') }
    }
    try {
      if (o.walletId) localStorage.setItem(`${LAST_WALLET_KEY}:${o.owner ?? 'guest'}`, o.walletId)
      if (idr && !old && rate) localStorage.setItem(`finpath_rate_idr:${o.owner ?? 'guest'}`, rate)
    } catch { toast.error('Payment saved. Preferences could not be stored.') }
    hapticSuccess()
    toast.success(o.editId ? 'Transaction updated' : routed ? 'Cash payment saved · change routed' : 'Transaction added')
    o.onDone(savedId)
    return true
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'Could not save. Check storage and try again.')
  }
}
