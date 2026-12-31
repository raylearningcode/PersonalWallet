import { getGuestDataForMigration, installGuestSnapshot } from './localStore'
import { getQueue } from './offlineCache'

export const preferences = ['finpath_trip','finpath_theme','finpath_transaction_tags','finpath_tx_tags'] as const

export function backupMetadata(owner: string) {
  return {
    app: 'FinPath', version: 2, exported_at: new Date().toISOString(), owner,
    preferences: Object.fromEntries(preferences.map(k => [k, localStorage.getItem(owner + ':' + k)])),
    rate: localStorage.getItem('finpath_rate_idr:' + owner),
    pending: getQueue(owner),
  }
}

export function guestBackup() {
  const { categories, investment, plans, rules, ...rest } = getGuestDataForMigration()
  return { ...backupMetadata('guest'), ...rest, budget_categories: categories, investment_config: investment,
    estimation_plans: plans, recurring_rules: rules }
}

type Row = { id:string; user_id?: string | null }

function merge<T extends Row>(local:T[], incoming:T[] = []) {
  if (!Array.isArray(incoming)) throw Error('Expected a list')
  const records = new Map(local.map(t => [t.id, t]))
  for (const row of incoming) {
    if (!row || typeof row.id !== 'string' || !row.id || row.user_id) throw Error('Invalid guest identity')
    if (records.has(row.id) && JSON.stringify(records.get(row.id)) !== JSON.stringify(row))
      throw Error('Conflicting record. Review both copies before importing.')
    records.set(row.id, row)
  }
  return Array.from(records.values())
}

export function restoreGuest(input: unknown) {
  const data = input as ReturnType<typeof guestBackup>
  if (data?.app !== 'FinPath' || ![1,2].includes(data.version) || (data.version === 2 && data.owner !== 'guest')
      || data.pending?.length || data.settings?.user_id || data.investment_config?.user_id
      || !Array.isArray(data.transactions) || !Array.isArray(data.wallets)) throw Error('Expected a guest backup')
  const old = getGuestDataForMigration()
  if ((old.transactions.length || old.wallets.length) && data.settings?.base_currency !== old.settings.base_currency)
    throw Error('Different reporting currency')
  const snapshot = {
    wallets:merge(old.wallets, data.wallets), categories:merge(old.categories, data.budget_categories),
    rules:merge(old.rules, data.recurring_rules), transactions:merge(old.transactions, data.transactions),
    goals:merge(old.goals, data.goals), holdings:merge(old.holdings, data.holdings), dividends:merge(old.dividends, data.dividends),
    plans:merge(old.plans, data.estimation_plans), settings:data.settings ?? old.settings, investment:data.investment_config ?? old.investment,
  }
  const ids = new Set(snapshot.wallets.map(w => w.id))
  const events = new Set(snapshot.transactions.map(t => t.id))
  const rules = new Set(snapshot.rules.map(r => r.id))
  for (const w of snapshot.wallets)
    if (!w.currency || !Number.isFinite(w.balance) || (w.default_change_wallet_id && !ids.has(w.default_change_wallet_id)))
      throw Error('Invalid wallet or pair')
  for (const t of snapshot.transactions) {
    if (!Number.isFinite(t.amount) || t.amount <= 0 || !Number.isFinite(t.original_amount) || t.original_amount <= 0
      || !/^\d{4}-\d{2}-\d{2}$/.test(t.date) || !['income','expense','recurring','transfer'].includes(t.type)
      || [t.wallet_id,t.transfer_wallet_id,...(t.wallet_splits ?? []).map(p => p.wallet_id)].some(id => id && !ids.has(id))
      || (t.linked_transaction_id && !events.has(t.linked_transaction_id)) || (t.recurring_rule_id && !rules.has(t.recurring_rule_id)))
      throw Error('Invalid transaction or missing link')
  }
  const extras: Record<string, string> = {}
  for (const key of preferences) {
    const value = data.preferences?.[key]
    if (typeof value === 'string') extras['guest:' + key] = value
  }
  if (data.rate && /^\d+(\.\d+)?$/.test(data.rate)) extras['finpath_rate_idr:guest'] = data.rate
  installGuestSnapshot(snapshot, extras)
}
