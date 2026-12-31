import type { Transaction } from '@/types'
import { replaceGroup, type GroupEdit } from './localStore'

export type Operation = {
  id: string; owner: string; event: string; base: number; records: Transaction[]
  conflict?: Transaction[]; attempts?: number; retryAfter?: number
}
type Snapshot = { records: Transaction[]; revision: number }
export type Change = { cursor_id: number; operation_id: string; event_id: string; records: Transaction[]; revision: number }
type State = { events: Record<string, Snapshot>; pending: Operation[]; cursor: number }
export const travelWrites = import.meta.env.VITE_TRAVEL_WRITES === 'true'
export const travelReads = travelWrites || import.meta.env.VITE_TRAVEL_READS === 'true'

// The stores are partitioned by account. The unit of commit includes the pending
// operation and the entire event, including its child postings and receipt.
function transaction<T>(owner: string, write: boolean, run: (state: State) => T) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open('finpath-ledger', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('profiles')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('profiles', write ? 'readwrite' : 'readonly')
      const store = tx.objectStore('profiles')
      const req = store.get(owner)
      let result: T
      tx.oncomplete = () => {
        db.close()
        if (write && typeof window !== 'undefined') window.dispatchEvent(new Event('finpath-ledger-change'))
        resolve(result)
      }
      tx.onabort = () => { db.close(); reject(tx.error ?? Error('Storage commit failed')) }
      req.onsuccess = () => {
        const state: State = req.result ?? { events: {}, pending: [], cursor: 0 }
        try {
          result = run(state)
          if (write) store.put(state, owner)
        } catch (error) { tx.abort(); reject(error) }
      }
    }
  })
}

export function deviceSnapshot(owner: string) {
  return transaction(owner, false, state => state)
}

export function overlay(rows: Transaction[], state: State) {
  const groups = new Map(Object.entries(state.events))
  for (const op of state.pending) groups.set(op.event, { records: op.records, revision: op.base + 1 })
  const result = rows.filter(t => !groups.has(t.is_system_generated && t.linked_transaction_id ? t.linked_transaction_id : t.id))
  for (const group of groups.values()) result.push(...group.records)
  return result
}

export function commitDeviceGroup(owner: string, edit: GroupEdit, baseline: Transaction[]) {
  return transaction(owner, true, state => {
    const event = edit.parent.id
    if (state.pending.some(op => op.event === event && op.conflict)) throw Error('Resolve this conflict first')
    const rows = overlay(baseline, state)
    const base = state.pending.filter(op => op.event === event).slice(-1)[0]?.base
    const revision = base == null ? state.events[event]?.revision ?? 0 : base + 1
    const records = replaceGroup(rows, edit, owner)
      .filter(t => t.id === event || (t.is_system_generated && t.linked_transaction_id === event))
      .map(t => ({ ...t, revision: revision + 1 }))
    state.pending.push({ id: crypto.randomUUID(), owner, event, base: revision, records })
    return records[0] ?? edit.parent
  })
}

export function applyChanges(owner: string, page: Change[]) {
  return transaction(owner, true, state => {
    for (const change of page) {
      if (change.cursor_id <= state.cursor) continue
      if (change.records.some(t => t.user_id !== owner)) throw Error('Wrong account in change feed')
      const op = state.pending.find(item => item.event === change.event_id)
      if (op?.id === change.operation_id) state.pending = state.pending.filter(item => item !== op)
      else if (op && op.base < change.revision) op.conflict = change.records
      state.events[change.event_id] = { records: change.records, revision: change.revision }
      state.cursor = change.cursor_id
    }
  })
}

export function deferOperation(owner: string, id: string) {
  return transaction(owner, true, state => {
    const op = state.pending.find(item => item.id === id)
    if (!op) return
    op.attempts = (op.attempts ?? 0) + 1
    op.retryAfter = Date.now() + Math.min(300000, 1000 * 2 ** op.attempts) * (0.8 + Math.random() * 0.4)
  })
}

export function resolveConflict(owner: string, id: string, keepLocal: boolean) {
  return transaction(owner, true, state => {
    const op = state.pending.find(item => item.id === id)
    if (!op?.conflict) throw Error('Conflict already resolved')
    const latest = state.pending.filter(item => item.event === op.event).slice(-1)[0]
    state.pending = state.pending.filter(item => item.event !== op.event)
    if (keepLocal) {
      const base = state.events[op.event].revision
      state.pending.push({ id: crypto.randomUUID(), owner, event: op.event, base,
        records: latest.records.map(t => ({ ...t, revision: base + 1 })) })
    }
  })
}
