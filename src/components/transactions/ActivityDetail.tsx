import { Button } from '@/components/ui/button'
import { TransactionTagsEditor } from './TransactionTagsEditor'
import { formatDate } from '@/lib/utils'
import { walletPostings, sumMoney } from '@/lib/activity'
import { useMoney } from '@/lib/currency'
import type { ActivityRow } from '@/lib/activityScope'
import type { Wallet } from '@/types'
import { useMarkReviewed } from '@/lib/queries'
import { toast } from 'sonner'

export function ActivityDetail({ row, wallets, owner, locked, onEdit, onRepeat, onDelete, onMerchant, onTags }: {
  onTags: () => void
  row: ActivityRow; wallets: Map<string, Wallet>; owner: string; locked: boolean
  onEdit: () => void; onRepeat: () => void; onDelete: () => void; onMerchant: () => void
}) {
  const money = useMoney()
  const review = useMarkReviewed()
  const { tx, children } = row
  const receipt = tx.cash_receipt
  const fmt = (n: number) => money.format(n, tx.original_currency ?? money.baseCurrency)
  const parts = [tx, ...children]
  const totals = new Map<Wallet, number[]>()
  let unknown = false
  for (const part of parts) {
    for (const { delta, wallet } of walletPostings(part, wallets)) {
      if (!wallet || delta == null) { unknown = true; continue }
      const values = totals.get(wallet) ?? []
      values.push(delta)
      totals.set(wallet, values)
    }
  }
  function pair(label: string, text: string, key = label) {
    return <div key={key} className="flex flex-wrap justify-between gap-2 border-t py-3">
      <dt className="text-muted-foreground">{label}</dt><dd className="font-semibold">{text}</dd>
    </div>
  }
  return <div className="space-y-3">
    <div className="text-3xl font-semibold">{fmt(tx.original_amount ?? tx.amount)}</div>
    <dl>
      {pair('Date', formatDate(tx.date))}
      {pair('Category', tx.category)}
      {row.method && pair('Payment', row.method)}
      {tx.original_currency !== money.baseCurrency && pair('Saved amount', money.formatBase(tx.amount))}
      {tx.rate_idr_per_twd && pair('IDR per TWD', tx.rate_idr_per_twd)}
      {tx.split_portions?.map((p,i) => pair(p.category, p.original_amount != null ? fmt(p.original_amount) : money.formatBase(p.amount), 'split' + i))}
      {receipt ? <>
        {pair('Given', fmt(receipt.bills) + ' bills · ' + fmt(receipt.coins) + ' coins')}
        {pair('Returned', fmt(receipt.billsBack) + ' bills · ' + fmt(receipt.coinsBack) + ' coins')}
      </> : tx.cash_tendered != null && <>
        {pair('Given · saved base', money.formatBase(tx.cash_tendered))}
        {pair('Change · saved base', money.formatBase(tx.cash_tendered - tx.amount))}
      </>}
      {children.map(t => pair(t.type === 'transfer'
        ? 'Change → ' + (wallets.get(t.transfer_wallet_id ?? '')?.name ?? 'Unknown wallet') : t.category,
        money.format(t.original_amount ?? t.amount, t.original_currency), t.id))}
      {tx.destination_amount != null && pair('Received', money.format(tx.destination_amount, wallets.get(tx.transfer_wallet_id ?? '')?.currency))}
      {tx.destination_amount != null && tx.original_currency === 'IDR' && children.some(t => t.category === 'Transfer Fee') &&
        pair('IDR per TWD including fee', String(sumMoney(parts.map(t => t.original_amount)) / tx.destination_amount))}
      {[...totals].map(([wallet,values]) => {
        const delta = sumMoney(values)
        return pair(wallet.name, (delta > 0 ? '+' : '') + money.format(delta, wallet.currency), wallet.id)
      })}
    </dl>
    {unknown && <p>Wallet settlement unavailable. Check the original debit.</p>}
    <TransactionTagsEditor key={tx.id} transactionId={tx.id} owner={owner} onChange={onTags}/>
    {tx.description && <button className="text-primary" onClick={onMerchant}>Search all at this merchant</button>}
    {row.review && <Button variant="secondary" onClick={async () => {
      try { for (const t of parts) if (t.needs_review) await review.mutateAsync(t.id) }
      catch { toast.error('Could not mark as reviewed') }
    }}>Mark reviewed</Button>}
    {locked && <p>This linked payment needs complete group saving before you can change it.</p>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={locked} onClick={onEdit}>Edit</Button>
      <Button variant="secondary" disabled={!!tx.is_system_generated || !!tx.count_id} onClick={onRepeat}>Repeat</Button>
      <Button variant="destructive" disabled={locked} onClick={onDelete}>Delete</Button>
    </div>
  </div>
}
