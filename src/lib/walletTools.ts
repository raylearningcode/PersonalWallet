import type { Transaction, Wallet } from '@/types'
import { exchangeQuote, idrToTwd } from './exchange'

export function exchangeGroup(source:Wallet, destination:Wallet, paid:number, received:number, fee:number,
  fixedRate:string, provider:string, date:string) {
  const quote = exchangeQuote(source.currency, paid, received, fee)
  if (!quote || !date || source.archived || destination.archived || source.id === destination.id ||
    (source.user_id ?? null) !== (destination.user_id ?? null) ||
    destination.currency !== (source.currency === 'TWD' ? 'IDR' : 'TWD')) throw Error('Check the exchange amounts and wallets')
  const parent:Transaction = {
    id:crypto.randomUUID(), type:'transfer', category:'Exchange', description:provider.trim() || 'Exchange',
    amount:source.currency === 'TWD' ? paid : received, original_currency:source.currency, original_amount:paid,
    wallet_id:source.id, transfer_wallet_id:destination.id, destination_amount:received,
    rate_idr_per_twd:quote.rate, date, needs_review:false,
  }
  const children:Transaction[] = []
  if (fee) {
    const amount = source.currency === 'IDR' ? idrToTwd(fee,fixedRate) : fee
    if (!amount) throw Error('Set a fixed rate before paying an IDR fee')
    children.push({ ...parent, id:crypto.randomUUID(), type:'expense', category:'Transfer Fee', description:'Transfer fee',
      amount, original_amount:fee, destination_amount:null, transfer_wallet_id:null, linked_transaction_id:parent.id,
      is_system_generated:true, rate_idr_per_twd:source.currency === 'IDR' ? fixedRate : null })
  }
  return { parent, children }
}

export function countMovements(beforeBills:number,beforeCoins:number,bills:number,coins:number) {
  const a = bills - beforeBills
  const b = coins - beforeCoins
  const moved = a * b < 0 ? Math.sign(b) * Math.min(Math.abs(a),Math.abs(b)) : 0
  return { moved, bills:a + moved, coins:b - moved }
}
