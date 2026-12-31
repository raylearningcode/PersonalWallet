const CACHE_PFX = 'finpath_cache_'
const QUEUE_KEY = 'finpath_sync_queue'
export const SYNC_QUEUE_CHANGE_EVENT = 'finpath-sync-queue-change'

// ─── Read cache (mirrors last-known Supabase data) ────────────────────────────

export function cacheSet(key: string, data: unknown) {
  try {
    localStorage.setItem(CACHE_PFX + key, JSON.stringify(data))
  } catch (err) {
    console.warn(`Failed to cache ${key}:`, err instanceof Error ? err.message : 'Unknown error')
  }
}

export function cacheGet<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(CACHE_PFX + key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch { return null }
}

// Optimistic updates to the read cache while offline
export function cacheAddItem<T extends { id: string }>(key: string, item: T) {
  const list = cacheGet<T[]>(key) ?? []
  cacheSet(key, [item, ...list])
}

export function cacheUpdateItem(key: string, id: string, patch: Record<string, unknown>) {
  const list = cacheGet<Array<Record<string, unknown>>>(key) ?? []
  cacheSet(key, list.map(item => item['id'] === id ? { ...item, ...patch } : item))
}

export function cacheDeleteItem(key: string, id: string) {
  const list = cacheGet<Array<{ id: string }>>(key) ?? []
  cacheSet(key, list.filter(item => item.id !== id))
}

// ─── Sync queue (offline mutations to replay when reconnected) ─────────────────

export type QueuedMutation = {
  id: string
  table: string
  op: 'insert' | 'update' | 'delete' | 'upsert'
  data?: Record<string, unknown>
  matchId?: string
  upsertConflict?: string
  userId: string
  timestamp: number
  /** Number of times this item has failed with a transient (non-network) error. Defaults to 0. */
  attempts?: number
  status?: 'review' | 'retry' | 'auth'
}

const OP_PREFIX = 'finpath_operation:'

function valid(item: unknown): item is QueuedMutation {
  if (!item || typeof item !== 'object') return false
  const op = item as QueuedMutation
  return !!op.id && !!op.userId && !!op.table && ['insert','update','upsert','delete'].includes(op.op)
}

// Keep the old queue intact. A per-operation record overrides a legacy entry,
// so another tab appending an operation cannot overwrite the whole queue.
export function getQueue(owner?: string): QueuedMutation[] {
  const items = new Map<string, QueuedMutation>()
  const legacy = localStorage.getItem(QUEUE_KEY)
  if (legacy) {
    try {
      const rows: unknown = JSON.parse(legacy)
      if (Array.isArray(rows)) for (const row of rows) if (valid(row)) items.set(row.id, row)
    } catch { /* preserve invalid originals for recovery */ }
  }
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(OP_PREFIX)) continue
    const value = localStorage.getItem(key)
    if (!value) continue
    const op: unknown = JSON.parse(value)
    if (value === 'null') items.delete(key.slice(OP_PREFIX.length))
    else if (valid(op)) items.set(op.id, op)
  }
  return Array.from(items.values()).filter(i => !owner || i.userId === owner).sort((a,b) => a.timestamp - b.timestamp)
}

function notifyQueueChange(owner: string) {
  window.dispatchEvent(new CustomEvent(SYNC_QUEUE_CHANGE_EVENT, { detail: { count: getQueue(owner).length } }))
}

export function storeOperation(item: QueuedMutation) {
  localStorage.setItem(OP_PREFIX + item.id, JSON.stringify(item))
  notifyQueueChange(item.userId)
}

export function enqueue(mutation: Omit<QueuedMutation, 'id' | 'timestamp'>) {
  const timestamp = Math.max(Date.now(), (getQueue(mutation.userId).slice(-1)[0]?.timestamp ?? 0) + 1)
  storeOperation({ ...mutation, id: crypto.randomUUID(), timestamp })
}

export function removeFromQueue(id: string) {
  const op = getQueue().find(i => i.id === id)
  if (!op) return
  if (localStorage.getItem(QUEUE_KEY)?.includes(id)) localStorage.setItem(OP_PREFIX + id, 'null')
  else localStorage.removeItem(OP_PREFIX + id)
  notifyQueueChange(op.userId)
}

// ─── Network detection ────────────────────────────────────────────────────────

export function isOffline() {
  return typeof navigator !== 'undefined' && !navigator.onLine
}

export function isNetworkError(err: unknown): boolean {
  if (err instanceof TypeError) {
    const msg = err.message.toLowerCase()
    return msg.includes('fetch') || msg.includes('network') || msg.includes('failed to fetch') || msg.includes('load failed')
  }
  return false
}

// ─── Generic fetch helper ──────────────────────────────────────────────────────

export async function fetchWithCache<T>(
  cacheKey: string,
  fetchFn: () => Promise<T>,
  fallback: T
): Promise<T> {
  if (isOffline()) {
    return cacheGet<T>(cacheKey) ?? fallback
  }
  try {
    const result = await fetchFn()
    cacheSet(cacheKey, result)
    return result
  } catch (e) {
    if (isNetworkError(e)) {
      return cacheGet<T>(cacheKey) ?? fallback
    }
    throw e
  }
}
