import { beforeEach, expect, it, vi } from 'vitest'
import { commitGuestGroup, localGetTransactions } from './localStore'
import type { Transaction } from '@/types'

const parent: Transaction = { id:'a', amount:85, original_amount:85, original_currency:'TWD', description:'Lunch', type:'expense', category:'Food', date:'2026-12-01', needs_review:false, linked_transaction_id:'b' }
const change: Transaction = { ...parent, type:'transfer', id:'b', linked_transaction_id:'a', is_system_generated:true, amount:15, original_amount:15 }
const group = { parent, children:[change] }

beforeEach(() => localStorage.clear())

it('preserves both rows on quota errors and rejects incomplete or stale edits', () => {
  commitGuestGroup(group)
  const previous = localGetTransactions()
  expect(previous.map(t => t.id)).toEqual(['a','b'])
  expect(() => commitGuestGroup({ ...group, previous:[previous[0]], remove:true })).toThrow()
  const spy = vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw Error('quota') })
  expect(() => commitGuestGroup({ ...group, previous, remove:true })).toThrow('quota')
  spy.mockRestore()
  expect(localGetTransactions()).toEqual(previous)
  commitGuestGroup({ ...group, previous, remove:true })
  expect(localGetTransactions()).toEqual([])
  expect(() => commitGuestGroup({ ...group, previous })).toThrow()
  commitGuestGroup(group)
  expect(localGetTransactions().map(t => t.id)).toEqual(['a','b'])
})

it('rejects a foreign row or duplicate child without a partial write', () => {
  expect(() => commitGuestGroup({ ...group, children:[{ ...change, user_id:'other' }] })).toThrow()
  expect(() => commitGuestGroup({ ...group, children:[change, change] })).toThrow()
  expect(localGetTransactions()).toEqual([])
})
