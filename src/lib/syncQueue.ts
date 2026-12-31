import { syncGroups } from './groupSync'
import { supabase } from './supabase'
import { getQueue, isNetworkError, removeFromQueue, storeOperation, type QueuedMutation } from './offlineCache'

async function owner() {
  const { data, error } = await supabase.auth.getSession()
  return error ? null : data.session?.user.id
}

async function send(item: QueuedMutation) {
  const { table, op, userId, matchId, upsertConflict } = item
  const payload = { ...item.data, user_id: userId }
  if (item.data?.user_id && item.data.user_id !== userId) throw { status: 403 }
  const query = supabase.from(table)
  const result = op === 'insert' ? query.insert(payload)
    : op === 'upsert' ? query.upsert(payload, upsertConflict ? { onConflict: upsertConflict } : undefined)
    : (op === 'update' ? query.update(payload) : query.delete()).eq('id', matchId!).eq('user_id', userId)
  const { error, data, status } = await result.select('id')
  if (error) throw { ...error, status: status || ('status' in error ? error.status : undefined) }
  const expected = matchId ?? item.data?.id
  if (data?.length !== 1 || (expected && expected !== data[0].id)) throw { status: 409 }
}

async function replay(userId: string, manual: boolean) {
  await syncGroups(userId, manual)
  const blocked = new Set<string>()
  let confirmed = 0
  for (const item of getQueue(userId)) {
    const key = item.table + ':' + (item.matchId ?? item.data?.id ?? item.upsertConflict ?? '')
    if (blocked.has(key)) continue
    if (await owner() !== userId) break
    try {
      await send(item)
    } catch (err) {
      if (isNetworkError(err) || await owner() !== userId) break
      const { status, code } = err as { status?: number; code?: string }
      const attempts = (item.attempts ?? 0) + 1
      const permanent = code === '23505' || (status && status >= 400 && status < 500 && status !== 429)
      storeOperation({ ...item, attempts, status: status === 401 ? 'auth' : permanent || attempts >= 5 ? 'review' : 'retry' })
      if (status === 401) break
      blocked.add(key)
      continue
    }
    if (await owner() !== userId) break
    removeFromQueue(item.id)
    confirmed++
  }
  return confirmed
}

const running = new Map<string, Promise<number>>()

export async function processSyncQueue(manual = false): Promise<number> {
  const id = await owner()
  if (!id) return 0
  const current = running.get(id)
  if (current) return current
  const job = navigator.locks
    ? navigator.locks.request('finpath-sync:' + id, () => replay(id, manual))
    : replay(id, manual)
  running.set(id, job)
  try { return await job } finally { running.delete(id) }
}
