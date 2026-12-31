import { expect, it } from 'vitest'
import { countMovements, exchangeGroup } from './walletTools'
import { getWalletBalances } from './financeOs'
import { spendingTotal } from './activity'
import type { Wallet } from '@/types'

const source: Wallet = { id:'tw', type:'bank', balance:10000, name:'Bank', currency:'TWD' }
const target: Wallet = { ...source, id:'id', currency:'IDR', balance:1000000 }
it.each([[source,target,5000,2450000,30,4970,3450000,30],[target,source,500000,1000,5000,495000,11000,10]] as const)(
  'posts actual exchange legs and only the extra fee', (a,b,paid,received,fee,left,right,spent) => {
    const { parent, children } = exchangeGroup(a,b,paid,received,fee,'500','Desk','2026-12-01')
    const rows = [parent,...children]
    const balances = getWalletBalances([a,b],rows)
    expect(balances.get(a.id)).toBe(left)
    expect(balances.get(b.id)).toBe(right)
    expect(spendingTotal(rows)).toBe(spent)
  })
it.each([[1000,80,0,0],[900,180,100,0],[900,160,80,-20],[1000,100,0,20]])(
  'balances cash count %i / %i', (bills, coins, moved, adjustment) => {
    const result = countMovements(1000,80,bills,coins)
    expect(result).toEqual({ moved, bills:bills-1000+moved, coins:coins-80-moved })
    expect(result.bills+result.coins).toBe(adjustment)
  })
