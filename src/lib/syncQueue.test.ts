import { beforeEach, describe, expect, it, vi } from 'vitest'
import { enqueue, getQueue, isNetworkError, removeFromQueue, SYNC_QUEUE_CHANGE_EVENT } from './offlineCache'
import { processSyncQueue } from './syncQueue'

const QUEUE_KEY = 'finpath_sync_queue'

const mockSupabase = vi.hoisted(() => ({ from: vi.fn(), session: vi.fn() }))

vi.mock('./supabase', () => ({
  supabase: {
    from: mockSupabase.from,
    auth: { getSession: mockSupabase.session },
  },
}))

/**
 * Chainable table builder: every method returns the builder, and awaiting the
 * builder resolves to the next queued query result (mirrors supabase-js).
 */
function makeTable(results: Array<Record<string, unknown>>): Record<string, unknown> {
  const builder: Record<string, unknown> = {
    insert: vi.fn(() => builder),
    update: vi.fn(() => builder),
    delete: vi.fn(() => builder),
    upsert: vi.fn(() => builder),
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
  }
  builder.then = (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
    Promise.resolve(results.shift() ?? { error: null }).then(onFulfilled, onRejected)
  return builder
}

beforeEach(() => {
  localStorage.clear()
  mockSupabase.from.mockReset()
  mockSupabase.session.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } })
})

describe('isNetworkError', () => {
  it('only classifies fetch-signature TypeErrors as network errors', () => {
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(true)
    expect(isNetworkError(new TypeError('NetworkError when attempting to fetch resource.'))).toBe(true)
    expect(isNetworkError(new TypeError('Load failed'))).toBe(true)
    expect(isNetworkError(new TypeError('Something broke'))).toBe(false)
    // Non-TypeError errors with network-ish messages are no longer treated as network errors
    expect(isNetworkError(new Error('Network error'))).toBe(false)
    expect(isNetworkError({ code: '23505', message: 'duplicate' })).toBe(false)
    expect(isNetworkError(null)).toBe(false)
  })
})

describe('getQueue', () => {
  it('filters malformed entries but keeps valid ones', () => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify([
      { id: 'a', table: 'transactions', op: 'insert', userId: 'u', timestamp: 1 },
      null,
      'junk',
      42,
      { op: 'insert' },            // missing table
      { table: 'transactions' },   // missing op
      { id: 'b', table: 'wallets', op: 'update', userId: 'u', timestamp: 2 },
    ]))
    const queue = getQueue()
    expect(queue.map(i => i.id)).toEqual(['a', 'b'])
  })

  it('returns [] for non-array or unparseable storage', () => {
    localStorage.setItem(QUEUE_KEY, '{not json')
    expect(getQueue()).toEqual([])
    localStorage.setItem(QUEUE_KEY, '"just a string"')
    expect(getQueue()).toEqual([])
  })
})

describe('queue change notifications', () => {
  it('notifies listeners when queued offline changes are added or removed', () => {
    const handler = vi.fn()
    window.addEventListener(SYNC_QUEUE_CHANGE_EVENT, handler)

    enqueue({ table: 'transactions', op: 'insert', data: { id: 'new', amount: 100 }, userId: 'u1' })
    const [queued] = getQueue()
    removeFromQueue(queued.id)

    expect(handler).toHaveBeenCalledTimes(2)
    expect(handler.mock.calls[0][0]).toMatchObject({ detail: { count: 1 } })
    expect(handler.mock.calls[1][0]).toMatchObject({ detail: { count: 0 } })

    window.removeEventListener(SYNC_QUEUE_CHANGE_EVENT, handler)
  })
})

describe('processSyncQueue', () => {
  it('re-enqueues transient non-network failures with an incremented attempts counter', async () => {
    mockSupabase.from.mockReturnValue(makeTable([
      { error: { code: '500', message: 'Internal Server Error' } },
      { error: null, data: [{id: "new"}] },
    ]))
    enqueue({ table: 'transactions', op: 'insert', data: { id: 'new', amount: 100 }, userId: 'u1' })

    const count = await processSyncQueue()
    expect(count).toBe(0)
    const queue = getQueue()
    expect(queue).toHaveLength(1)
    expect(queue[0].attempts).toBe(1)

    const count2 = await processSyncQueue()
    expect(count2).toBe(1)
    expect(getQueue()).toHaveLength(0)
  })

  it.each([401, 403, 404, 429, 500, 23505, 0])('keeps refused or unconfirmed writes (%i) ahead of edits', async status => {
    const result = status ? { error: { status, code: String(status) } } : { data: [], error: null }
    mockSupabase.from.mockReturnValue(makeTable(Array(5).fill(result)))
    enqueue({ table: 'transactions', op: 'insert', data: { id: 'x' }, userId: 'u1' })
    enqueue({ table: 'transactions', op: 'update', data: { amount: 5 }, matchId: 'x', userId: 'u1' })
    const [first] = getQueue()
    for (let i = 0; i < 5; i++) expect(await processSyncQueue()).toBe(0)
    expect(getQueue()[0].id).toBe(first.id)
    expect(getQueue()[1].attempts).toBeUndefined()
    expect(getQueue()).toHaveLength(2)
  })

  it('isolates pending work and propagates failed writes', async () => {
    enqueue({ table: 'transactions', op: 'delete', matchId: 'x', userId: 'u2' })
    expect(await processSyncQueue()).toBe(0)
    expect(mockSupabase.from).not.toHaveBeenCalled()
    expect(getQueue('u2')).toHaveLength(1)
    expect(getQueue('u1')).toHaveLength(0)
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(() => enqueue({ table: 'transactions', op: 'delete', matchId: 'z', userId: 'u1' })).toThrow('quota')
    spy.mockRestore()
  })

  it('breaks on network errors and leaves the queue untouched', async () => {
    mockSupabase.from.mockReturnValue(makeTable([]))
    mockSupabase.from.mockImplementationOnce(() => {
      throw new TypeError('Failed to fetch')
    })
    enqueue({ table: 'transactions', op: 'insert', data: { id: 'new', amount: 100 }, userId: 'u1' })

    const count = await processSyncQueue()
    expect(count).toBe(0)
    expect(getQueue()).toHaveLength(1)
    expect(getQueue()[0].attempts).toBeUndefined()
  })
})
