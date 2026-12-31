import { supabase } from './supabase'
import { applyChanges, deferOperation, deviceSnapshot, travelReads, travelWrites, type Change } from './deviceLedger'

async function checkSession(owner: string) {
  const { data, error } = await supabase.auth.getSession()
  if (error || data.session?.user.id !== owner) throw Error('Sign in to sync')
}

async function pull(owner: string) {
  let cursor = (await deviceSnapshot(owner)).cursor
  for (;;) {
    await checkSession(owner)
    const { data, error } = await supabase.from('wallet_operations')
      .select('operation_id,event_id,revision,cursor_id,records').eq('user_id', owner)
      .gt('cursor_id', cursor).order('cursor_id').limit(250)
    if (error) throw error
    if (!data.length) break
    await checkSession(owner)
    await applyChanges(owner, data as Change[])
    cursor = data[data.length - 1].cursor_id
  }
}

// Called inside the same account lock as the legacy queue. The authenticated
// change feed acknowledges committed operations even after a lost RPC response.
export async function syncGroups(owner: string, manual = false) {
  if (!travelReads || !navigator.onLine) return
  await pull(owner)
  if (!travelWrites) return
  const blocked = new Set<string>()
  for (const op of (await deviceSnapshot(owner)).pending) {
    if (blocked.has(op.event)) continue
    if (op.conflict || (!manual && (op.retryAfter ?? 0) > Date.now())) {
      blocked.add(op.event)
      continue
    }
    await checkSession(owner)
    const { error } = await supabase.rpc('commit_wallet_group', {
      p_operation: op.id, p_event: op.event, p_base: op.base, p_records: op.records,
    })
    await checkSession(owner)
    if (error) {
      blocked.add(op.event)
      await deferOperation(owner, op.id)
    }
  }
  await pull(owner)
}
