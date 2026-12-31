import { Link } from 'react-router-dom'
import { MoneyField } from '@/components/mobile/MoneyField'
import { useMoney } from '@/lib/currency'
import { formatNumberInput, parseNumberInput } from '@/lib/numberInput'
import { getCashPair, getFiftyCoinRouting, planMixedCash, splitTwdChange, type CashDraft } from '@/lib/cashChange'
import { getTwdTenderOptions } from '@/lib/quickAdd'
import type { Wallet } from '@/types'

interface Props {
  cashEnabled: boolean
  cashTendered: string
  walletId: string
  inputCurrency: string
  amount: string
  wallets: Wallet[]
  walletBalances: Map<string, number>
  tender: CashDraft
  setTender: (v: CashDraft) => void
  setCashEnabled: (v: boolean) => void
  setCashTendered: (v: string) => void
  onClose?: () => void
}

export function CashChangeAssistant({
  cashEnabled, cashTendered, walletId, inputCurrency, amount, wallets, walletBalances,
  tender, setTender, setCashEnabled, setCashTendered, onClose,
}: Props) {
  const money = useMoney()
  const wallet = wallets.find(w => w.id === walletId)
  if (!wallet || wallet.type !== 'cash' || wallet.cash_role === 'digital_cash') return null
  const price = parseNumberInput(amount, inputCurrency)
  const twd = inputCurrency === 'TWD' && Number.isInteger(price)
  const pair = twd && getCashPair(wallet, wallets)
  const chips = getTwdTenderOptions(price)
  const plan = pair && planMixedCash(price, tender, getFiftyCoinRouting())
  const bills = parseNumberInput(tender.bills)
  const coins = parseNumberInput(tender.coins)
  const given = pair ? bills + coins : parseNumberInput(cashTendered, inputCurrency)
  const change = given - price
  const balance = (w: Wallet) => walletBalances.get(w.id) ?? w.balance
  const mismatch = pair ? bills > balance(wallet) || coins > balance(pair) : given > balance(wallet)
  const format = (n: number) => inputCurrency === money.baseCurrency ? money.formatBase(n) : money.format(n, inputCurrency)
  const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n)
  const choose = (value: number, exact = false) => {
    if (!pair) return setCashTendered(String(value))
    const split = splitTwdChange(value)
    setTender({ bills: String(split.bills), coins: split.coins || exact ? String(split.coins) : '', billsBack: '' })
  }
  const field = (label: string, value: string, onChange: (s: string) => void) => (
    <div className="min-w-0 text-xs font-bold text-muted-foreground">{label}
      <MoneyField value={value} onChange={onChange} currency={inputCurrency} ariaLabel={label}
        className="mt-1 h-11 w-full bg-secondary text-base font-bold text-foreground" />
    </div>
  )
  const row = (w: Wallet, delta: number) => (
    <div className="flex flex-wrap justify-between gap-1 text-xs">
      <span>{w.name}</span><span>{format(balance(w))} → {format(balance(w) + delta)}</span>
    </div>
  )
  const chipClass = 'min-h-11 rounded-xl border border-border bg-secondary px-3 text-sm font-bold hover:border-primary'
  return (
    <div className="rounded-2xl border border-border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-extrabold">Cash payment</span>
        <button type="button" role="switch" aria-checked={cashEnabled} aria-label="Enable cash change tracking"
          onClick={() => {
            setCashEnabled(!cashEnabled)
            if (!cashEnabled && twd && price && !given) choose(chips[0])
          }}
          className={`inline-flex h-6 w-11 items-center rounded-full ${cashEnabled ? 'bg-primary' : 'bg-muted'}`}>
          <span className={`h-4 w-4 rounded-full bg-white shadow-sm ${cashEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
      </div>
      {wallet.default_change_wallet_id && !pair && (
        <p className="mt-2 text-xs">No eligible TWD cash pair. All change stays in {wallet.name}.</p>
      )}
      {cashEnabled && (
        <div className="mt-3 space-y-3">
          {twd && price > 0 && (
            <div className="flex flex-wrap gap-1">
              {chips.map(n => <button key={n} className={chipClass} onClick={() => choose(n)}>{formatNumberInput(n)}</button>)}
              <button className={chipClass} onClick={() => choose(price, true)}>Exact</button>
              <button className={chipClass} onClick={() => {
                document.querySelector<HTMLInputElement>(pair ? '[aria-label="Bills given"]' : '[aria-label="Cash given"]')?.focus()
              }}>Other</button>
              {pair && <button className={chipClass} onClick={() => document.querySelector<HTMLInputElement>('[aria-label="Coins given"]')?.focus()}>+ Coins</button>}
            </div>
          )}
          {pair ? (
            <div className="grid grid-cols-2 gap-2">
              {field('Bills given', tender.bills, v => setTender({ ...tender, bills: v, billsBack: '' }))}
              {field('Coins given', tender.coins, v => setTender({ ...tender, coins: v, billsBack: '' }))}
              {change > 0 && <>
                {field('Bills back', tender.billsBack || String(splitTwdChange(change).bills), v => setTender({ ...tender, billsBack: v || '0' }))}
                <div className="text-xs font-bold text-muted-foreground">Coins back<p className="mt-3 text-base text-foreground">{plan ? plan.receipt.coinsBack : '—'}</p></div>
              </>}
            </div>
          ) : field('Cash given', cashTendered, setCashTendered)}
          {given > 0 && price > 0 && (
            <div className="space-y-2 text-sm" aria-live="polite">
              {change < 0 ? <p role="alert">Cash given must be at least the expense amount</p> :
                pair && !plan ? <p role="alert">Enter whole coins and bills in hundreds. Returned bills cannot exceed change.</p> :
                <>
                  <p className="font-bold">{format(given)} given · {format(change)} back</p>
                  {plan && pair ? <>
                    <p>Bills {signed(plan.receipt.billsBack - bills)} · Coins {signed(plan.receipt.coinsBack - coins)} · Spent {price}</p>
                    {row(wallet, plan.billsDelta)}
                    {row(pair, plan.coinsDelta)}
                  </> : row(wallet, -price)}
                </>}
              {mismatch && <p role="alert">Cash given exceeds the tracked balance before change. <Link onClick={onClose} className="underline" to="/wallets">Check wallets</Link></p>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
