import { useState } from 'react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { useSaveGroup } from '@/lib/queries'
import { useMoney, formatCurrency } from '@/lib/currency'
import { exchangeQuote, exchangeReceived, idrToTwd } from '@/lib/exchange'
import { parseCurrencyAmount } from '@/lib/numberInput'
import { getCashPair } from '@/lib/cashChange'
import { localGetTransactions } from '@/lib/localStore'
import { todayLocal } from '@/lib/utils'
import { countMovements, exchangeGroup } from '@/lib/walletTools'
import type { Transaction, Wallet } from '@/types'

type Props = { owner:string; wallets:Wallet[]; balances:Map<string,number>; rows:Transaction[]; enabled:boolean }
const field = 'w-full min-h-11 rounded-xl border border-border bg-background px-3'
const action = 'min-h-11 rounded-xl bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-50'

export function WalletTools({ owner, wallets, balances, rows, enabled }: Props) {
  const money = useMoney()
  const save = useSaveGroup()
  const qc = useQueryClient()
  const key = 'finpath_rate_idr:' + owner
  const [fixed,setFixed] = useState(() => localStorage.getItem(key) ?? '')
  const [from,setFrom] = useState('')
  const [to,setTo] = useState('')
  const [principal,setPrincipal] = useState('')
  const [received,setReceived] = useState('')
  const [rate,setRate] = useState('')
  const [fee,setFee] = useState('')
  const [provider,setProvider] = useState('')
  const [date,setDate] = useState(todayLocal)
  const [adopt,setAdopt] = useState(false)
  const [byRate,setByRate] = useState(false)
  const [cash,setCash] = useState('')
  const [count,setCount] = useState('')
  const [coins,setCoins] = useState('')
  const [reason,setReason] = useState('')
  const [baseline,setBaseline] = useState('')
  const available = wallets.filter(w => !w.archived && ['IDR','TWD'].includes(w.currency))
  const src = available.find(w => w.id === from)
  const dst = available.find(w => w.id === to)
  const wallet = available.find(w => w.id === cash)
  const pair = wallet && getCashPair(wallet,available)
  const paid = parseCurrencyAmount(principal,src?.currency ?? '') ?? 0
  const extra = fee ? parseCurrencyAmount(fee,src?.currency ?? '') : 0
  const suggested = src && byRate ? exchangeReceived(src.currency,paid,rate) : null
  const actual = received ? parseCurrencyAmount(received,dst?.currency ?? '') : suggested
  const quote = src && dst && extra != null && actual && (!byRate || suggested) ? exchangeQuote(src.currency,paid,actual,extra) : null
  const balance = (id:string) => balances.get(id) ?? 0
  const before = balance(cash)
  const beforeCoins = pair ? balance(pair.id) : 0
  const counted = parseCurrencyAmount(count,wallet?.currency ?? '')
  const countedCoins = pair ? parseCurrencyAmount(coins,pair.currency) : 0
  const diff = counted != null && countedCoins != null && Number.isInteger(counted) && Number.isInteger(countedCoins)
    ? countMovements(before,beforeCoins,counted,countedCoins) : null
  const options = (items:Wallet[]) => items.map(w => <option key={w.id} value={w.id}>{w.name} · {w.currency}</option>)
  const reset = () => { setPrincipal(''); setReceived(''); setFee(''); setRate(''); setAdopt(false) }

  async function exchange() {
    if (!src || !dst || !quote || !actual || extra == null || quote.totalDebit > balance(from)) return
    try {
      const existing = localStorage.getItem(key)
      if (existing !== (fixed || null)) throw Error('Check and save the default rate first')
      const group = exchangeGroup(src,dst,paid,actual,extra,fixed,provider,date)
      await save.mutateAsync(group)
      reset()
      if (adopt) {
        if (localStorage.getItem(key) !== existing) return toast.warning('Exchange saved. Default changed separately.')
        try { localStorage.setItem(key,quote.rate); setFixed(quote.rate) }
        catch { return toast.warning('Exchange saved. Default rate unchanged.') }
      }
      toast.success('Exchange saved on device')
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not save exchange') }
  }

  async function recordCount() {
    if (!diff || !wallet || owner !== 'guest') return
    if (JSON.stringify(localGetTransactions().sort((a,b)=>a.id.localeCompare(b.id))) !== baseline) {
      await qc.invalidateQueries({queryKey:['transactions']})
      setCash('')
      return toast.error('Balance changed. Select your wallet again to review.')
    }
    const id = crypto.randomUUID()
    const adjustments: Transaction[] = []
    const add = (delta:number, source:string, destination?:string) => {
      if (!delta) return
      adjustments.push({ id:adjustments.length ? crypto.randomUUID() : id, count_id:id,
        description:reason.trim() || 'Wallet count', type:'transfer', category:'Wallet count', date:todayLocal(),
        wallet_id:source, transfer_wallet_id:destination, original_amount:Math.abs(delta), original_currency:wallet.currency,
        amount:Math.abs(delta), needs_review:false, adjustment_delta:destination ? null : delta,
        count_snapshot:{ before, beforeCoins, counted:counted!, countedCoins:countedCoins! },
        is_system_generated:adjustments.length>0, linked_transaction_id:adjustments.length ? id : null })
    }
    if (pair) add(diff.moved,diff.moved>0 ? cash : pair.id,diff.moved>0 ? pair.id : cash)
    add(diff.bills,cash)
    if (pair) add(diff.coins,pair.id)
    try {
      if (adjustments.length) await save.mutateAsync({parent:adjustments[0],children:adjustments.slice(1)})
      setCash(''); setCount(''); setCoins(''); setReason('')
      toast.success(adjustments.length ? 'Count recorded' : 'Balances match')
    } catch { toast.error('Could not save the count') }
  }

  return <div className="mb-4 grid gap-3 rounded-2xl border border-border p-4 text-sm">
    <label>Fixed IDR per NT$1 for new entries<input className={field} inputMode="decimal" value={fixed} onChange={e=>setFixed(e.target.value)}/></label>
    <button className={action} disabled={idrToTwd(1,fixed)==null} onClick={()=>{
      try { localStorage.setItem(key,fixed); toast.success('Rate saved on this device') } catch { toast.error('Storage unavailable') }
    }}>Save fixed rate</button>
    <button className={field} disabled={money.refreshingRates} onClick={async()=>{
      const result=await money.refetchRates()
      if (result.error) toast.error('Reference unavailable. Saved amounts are unchanged.')
    }}>Get reference quote</button>
    {money.ratesDate && <p>Reference only · currency-api · {money.ratesDate} {money.ratesDate !== todayLocal() && '(older quote)'} · {money.rates.idr / money.rates.twd} IDR per NT$1</p>}
    {!enabled || money.baseCurrency !== 'TWD' ? <p>Exchange requires TWD reports and a verified group writer.</p> :
    <details><summary className="min-h-11 cursor-pointer font-bold">Exchange money</summary>
      <div className="grid gap-2">
        <select aria-label="Source wallet" className={field} value={from} onChange={e=>{setFrom(e.target.value);setTo('');reset()}}><option value="">Pay from</option>{options(available)}</select>
        <select aria-label="Destination wallet" className={field} value={to} onChange={e=>{setTo(e.target.value);reset()}}><option value="">Receive into</option>{options(available.filter(w=>src && w.currency!==src.currency))}</select>
        {src && dst && <>
          <label>Pay · {src.currency}<input className={field} inputMode="numeric" value={principal} onChange={e=>setPrincipal(e.target.value)}/></label>
          <select aria-label="Calculation" className={field} value={byRate?'rate':'total'} onChange={e=>{setByRate(e.target.value==='rate');setReceived('')}}><option value="total">I know the total</option><option value="rate">I know the rate</option></select>
          {byRate && <label>IDR per NT$1<input className={field} inputMode="decimal" value={rate} onChange={e=>setRate(e.target.value)}/></label>}
          <label>Actual receipt · {dst.currency}<input className={field} inputMode="numeric" placeholder={String(suggested ?? '')} value={received} onChange={e=>setReceived(e.target.value)}/></label>
          <label>Extra fee paid separately · {src.currency}<input className={field} inputMode="numeric" placeholder="0" value={fee} onChange={e=>setFee(e.target.value)}/></label>
          <input className={field} aria-label="Provider" placeholder="Provider or person" value={provider} onChange={e=>setProvider(e.target.value)}/>
          <input className={field} aria-label="Exchange date" type="date" value={date} onChange={e=>setDate(e.target.value)}/>
          {quote && actual ? <p>Rate {quote.rate} · effective {quote.effectiveRate} IDR per NT$1<br/>
            Debit {formatCurrency(quote.totalDebit,src.currency)} · {balance(from)} → {balance(from)-quote.totalDebit}<br/>
            Receive {formatCurrency(actual,dst.currency)} · {balance(to)} → {balance(to)+actual}
            {balance(from)<quote.totalDebit && ' · Insufficient balance'}</p> : <p>Enter whole positive amounts and a valid fee.</p>}
          <label><input type="checkbox" checked={adopt} onChange={e=>setAdopt(e.target.checked)}/> Use the principal rate for future entries</label>
          <button className={action} disabled={!quote || quote.totalDebit>balance(from) || save.isPending} onClick={exchange}>Save exchange</button>
        </>}
      </div>
    </details>}
    {owner==='guest' && <details><summary className="min-h-11 cursor-pointer font-bold">Count wallet</summary>
      <div className="grid gap-2">
        <select aria-label="Cash wallet" className={field} value={cash} onChange={e=>{
          setCash(e.target.value); setCount(''); setCoins(''); setBaseline(JSON.stringify([...rows].sort((a,b)=>a.id.localeCompare(b.id))))
        }}><option value="">Select cash wallet</option>{options(available.filter(w=>w.type==='cash' && w.cash_role!=='digital_cash'))}</select>
        {wallet && <>
          <p>Tracked {wallet.currency} {before}{pair && ' + '+beforeCoins+' coins'}</p>
          <label>{pair?'Bills':'Counted total'}<input className={field} inputMode="numeric" value={count} onChange={e=>setCount(e.target.value)}/></label>
          {pair && <label>Coins<input className={field} inputMode="numeric" value={coins} onChange={e=>setCoins(e.target.value)}/></label>}
          {diff && <p>Move {Math.abs(diff.moved)} {diff.moved<0?'to bills':'to coins'} · Difference {diff.bills+diff.coins}</p>}
          <input className={field} placeholder="Reason (optional)" value={reason} onChange={e=>setReason(e.target.value)}/>
          <a href={'/transactions?wallet='+cash}>Review recent cash</a><a href="/add-transaction?type=expense">Add missed purchase</a>
          <button className={action} disabled={!diff || save.isPending} onClick={recordCount}>{diff && !diff.moved && !diff.bills && !diff.coins?'Finish':'Record difference'}</button>
        </>}
      </div>
    </details>}
  </div>
}
