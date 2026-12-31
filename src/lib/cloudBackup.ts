import { supabase } from './supabase'
import { deviceSnapshot, travelReads } from './deviceLedger'
import { backupMetadata, preferences } from './recovery'

const tables = ['wallets','transactions','recurring_rules','budget_categories','budget_rules',
  'investment_config','estimation_plans','app_settings','goals','holdings','dividend_logs','net_worth_snapshots'] as const

export async function exportAccount(owner: string) {
  const result: Record<string,unknown> = {}
  const counts: Record<string,number> = {}
  for (const table of tables) {
    const rows = []
    let cursor = ''
    for (;;) {
      const query = supabase.from(table).select('*').eq('user_id',owner).order('id').limit(500)
      const { data, error } = await (cursor ? query.gt('id',cursor) : query)
      if (error) throw error
      if (!data.length) break
      if (data.some(t=>t.user_id!==owner)) throw Error('Wrong owner')
      rows.push(...data)
      cursor = data[data.length-1].id
    }
    counts[table] = rows.length
    result[table] = rows
  }
  const ledger = travelReads ? await deviceSnapshot(owner) : undefined
  const { data, error } = await supabase.auth.getSession()
  if (error || data.session?.user.id !== owner) throw Error('Account changed')
  return { ...backupMetadata(owner), ...result, counts, ledger }
}

export async function restoreAccount(owner:string, input:unknown) {
  const data = input as ReturnType<typeof backupMetadata> & {
    ledger?: Awaited<ReturnType<typeof deviceSnapshot>>
  }
  if (import.meta.env.VITE_TRAVEL_WRITES !== 'true') throw Error('Account restore needs a verified cloud migration.')
  if (data?.version !== 2 || data.app !== 'FinPath' || ![owner,'guest'].includes(data.owner))
    throw Error('Select a backup for this profile or a guest export.')
  if (data.pending?.length || data.ledger?.pending?.length || Object.keys(data.ledger?.events ?? {}).length)
    throw Error('Backup includes pending or versioned events. Keep the original file for review.')
  const { data: auth, error: sessionError } = await supabase.auth.getSession()
  if (sessionError || auth.session?.user.id !== owner) throw Error('Sign in to the original profile')
  const { error } = await supabase.rpc('restore_wallet_profile', { p_owner:owner, p_backup:data })
  if (error) throw Error('Restore not confirmed. Keep the file and review conflicting records before retrying.')
  try {
    for (const key of preferences) {
      const value = data.preferences?.[key]
      if (typeof value === 'string' && !localStorage.getItem(owner+':'+key)) localStorage.setItem(owner+':'+key,value)
    }
    if (data.rate && !localStorage.getItem('finpath_rate_idr:'+owner)) localStorage.setItem('finpath_rate_idr:'+owner,data.rate)
  } catch {
    throw Error('Account rows restored. Retry to restore device preferences.')
  }
}
