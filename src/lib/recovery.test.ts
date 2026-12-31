import { expect, it, beforeEach } from 'vitest'
import { guestBackup, restoreGuest } from './recovery'
import { clearGuestData, localAddTransaction, localGetTransactions } from './localStore'

beforeEach(() => localStorage.clear())
it('restores lookalikes and their IDs twice without duplicating events', () => {
  const row = { type:'expense' as const, description:'Tea', amount:40, original_amount:40, original_currency:'TWD', date:'2026-12-20', category:'Food', needs_review:false }
  const records = [localAddTransaction(row), localAddTransaction(row)]
  const backup = guestBackup()
  clearGuestData()
  restoreGuest(backup)
  restoreGuest(backup)
  expect(localGetTransactions()).toEqual(records)
  expect(() => restoreGuest({ ...backup, owner:'someone' })).toThrow()
  expect(() => restoreGuest({ ...backup, transactions:[{ ...records[0], wallet_id:'missing' }] })).toThrow()
  expect(localGetTransactions()).toEqual(records)
})
