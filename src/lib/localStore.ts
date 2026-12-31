import { idrToTwd } from './exchange'
import type { AppSettings, BudgetCategory, DividendLog, EstimationPlan, Goal, Holding, InvestmentConfig, RecurringRule, Transaction, Wallet } from '@/types'
import { getDueRecurringOccurrences, getNextRecurringState } from './recurring'
import { todayLocal } from './utils'

const PFX = 'finpath_guest_'

// An interrupted multi-key restore is rolled back before the next guest read.
const journal = PFX + 'restore'
function recoverGuest() {
  const raw = localStorage.getItem(journal)
  if (!raw) return
  const entries = Object.entries(JSON.parse(raw) as Record<string, string | null>)
  if (entries.some(([k]) => !k.startsWith(PFX) && !k.startsWith('guest:finpath_') && k !== 'finpath_rate_idr:guest'))
    throw Error('Invalid recovery journal')
  for (const [key] of entries) localStorage.removeItem(key)
  for (const [key, value] of entries) if (value !== null) localStorage.setItem(key, value)
  localStorage.removeItem(journal)
}

export function installGuestSnapshot(snapshot: ReturnType<typeof getGuestDataForMigration>, extras: Record<string, string>) {
  recoverGuest()
  const next = Object.entries(snapshot).map(([k,v]) => [PFX + k, JSON.stringify(v)] as const)
  const entries = [...next, ...Object.entries(extras)]
  const before = Object.fromEntries(entries.map(([key]) => [key, localStorage.getItem(key)]))
  localStorage.setItem(journal, JSON.stringify(before))
  try {
    for (const [key,value] of entries) localStorage.setItem(key, value)
    localStorage.removeItem(journal)
  } catch (error) {
    recoverGuest()
    throw error
  }
}

function load<T>(key: string, fallback: T): T {
  recoverGuest()
  const raw = localStorage.getItem(PFX + key)
  return raw === null ? fallback : JSON.parse(raw) as T
}

function save<T>(key: string, value: T): void {
  recoverGuest()
  localStorage.setItem(PFX + key, JSON.stringify(value))
}

function newId() {
  return crypto.randomUUID()
}

function nowIso() {
  return new Date().toISOString()
}

// ─── Transactions ───────────────────────────────────────────────────────────

export function localGetTransactions(): Transaction[] {
  return load<Transaction[]>('transactions', [])
}

export function localAddTransaction(data: Omit<Transaction, 'id' | 'user_id' | 'created_at'>): Transaction {
  const tx: Transaction = { ...data, id: newId(), user_id: null, created_at: nowIso() }
  save('transactions', [...localGetTransactions(), tx])
  return tx
}

export function localUpdateTransaction(id: string, patch: Partial<Transaction>): Transaction {
  const all = localGetTransactions().map(t => (t.id === id ? { ...t, ...patch } : t))
  save('transactions', all)
  return all.find(t => t.id === id)!
}

export function localDeleteTransaction(id: string): void {
  save('transactions', localGetTransactions().filter(t => t.id !== id))
}

export function localMarkReviewed(id: string): void {
  localUpdateTransaction(id, { needs_review: false })
}

// ─── Wallets ─────────────────────────────────────────────────────────────────

export function localGetWallets(): Wallet[] {
  return load<Wallet[]>('wallets', [])
}

export function localAddWallet(data: Omit<Wallet, 'id' | 'user_id' | 'created_at'>): Wallet {
  const wallet: Wallet = { ...data, id: newId(), user_id: null, created_at: nowIso() }
  save('wallets', [...localGetWallets(), wallet])
  return wallet
}

export function localDeleteWallet(id: string): void {
  save('wallets', localGetWallets().filter(w => w.id !== id))
}

export function localUpdateWallet(id: string, patch: Partial<Wallet>): Wallet {
  const all = localGetWallets().map(w => (w.id === id ? { ...w, ...patch } : w))
  save('wallets', all)
  return all.find(w => w.id === id)!
}

// ─── Budget Categories ────────────────────────────────────────────────────────

export function localGetCategories(): BudgetCategory[] {
  return load<BudgetCategory[]>('categories', [])
}

export function localAddCategory(data: Omit<BudgetCategory, 'id' | 'user_id' | 'created_at' | 'budget_period'> & Partial<Pick<BudgetCategory, 'budget_period'>>): BudgetCategory {
  const budgetPeriod = data.budget_period ?? 'monthly'
  const cat: BudgetCategory = {
    ...data,
    budget_period: budgetPeriod,
    reset_frequency: data.reset_frequency ?? data.budget_period ?? 'monthly',
    reset_start_day: data.reset_start_day ?? 1,
    rollover_enabled: data.rollover_enabled ?? false,
    rollover_mode: data.rollover_mode ?? 'all_unused',
    rollover_cap: data.rollover_cap ?? null,
    id: newId(),
    user_id: null,
    created_at: nowIso(),
  }
  save('categories', [...localGetCategories(), cat])
  return cat
}

export function localUpdateCategory(id: string, patch: Partial<BudgetCategory>): BudgetCategory {
  const all = localGetCategories().map(c => (c.id === id ? { ...c, ...patch } : c))
  save('categories', all)
  return all.find(c => c.id === id)!
}

export function localDeleteCategory(id: string): void {
  save('categories', localGetCategories().filter(c => c.id !== id))
}

// ─── Recurring Rules ──────────────────────────────────────────────────────────

export function localGetRules(): RecurringRule[] {
  return load<RecurringRule[]>('rules', [])
}

export function localAddRule(data: Omit<RecurringRule, 'id' | 'user_id' | 'created_at'>): RecurringRule {
  const rule: RecurringRule = { ...data, id: newId(), user_id: null, created_at: nowIso() }
  save('rules', [...localGetRules(), rule])
  return rule
}

export function localUpdateRule(id: string, patch: Partial<RecurringRule>): RecurringRule {
  const all = localGetRules().map(r => (r.id === id ? { ...r, ...patch } : r))
  save('rules', all)
  return all.find(r => r.id === id)!
}

export function localDeleteRule(id: string): void {
  save('rules', localGetRules().filter(r => r.id !== id))
}

export function localRunDueRules(today = todayLocal()): number {
  const rules = localGetRules()
  const existingTxs = localGetTransactions()
  const activeRate = localStorage.getItem('finpath_rate_idr:guest')
  const base = localGetSettings().base_currency
  const nextRules = [...rules]
  let count = 0
  for (const rule of rules) {
    if (!rule.active || rule.next_due_date > today) continue
    const needsRate = base === 'TWD' && rule.original_currency === 'IDR'
    const amount = needsRate ? idrToTwd(rule.original_amount, activeRate ?? '') : rule.amount
    if (!amount) continue
    const occurrences = getDueRecurringOccurrences(rule, today)
    for (const dueDate of occurrences) {
      const alreadyExists = existingTxs.some(
        t => t.recurring_rule_id === rule.id && t.recurring_due_date === dueDate
      )
      if (!alreadyExists) {
        existingTxs.push({
          id:newId(), user_id:null, created_at:nowIso(), rate_idr_per_twd:needsRate ? activeRate : null,
          description: rule.description,
          amount,
          original_amount: rule.original_amount,
          original_currency: rule.original_currency,
          type: rule.type,
          category: rule.category,
          wallet_id: rule.wallet_id ?? null,
          transfer_wallet_id: rule.transfer_wallet_id ?? null,
          recurring_rule_id: rule.id,
          recurring_due_date: dueDate,
          date: dueDate,
          needs_review: false,
        })
        count++
      }
    }
    if (occurrences.length > 0) {
      nextRules[rules.indexOf(rule)] = { ...rule, ...getNextRecurringState(rule, occurrences.length) }
    }
  }
  if (nextRules.some((rule,index) => rule !== rules[index])) {
    installGuestSnapshot({ ...getGuestDataForMigration(), transactions:existingTxs, rules:nextRules }, {})
  }
  return count
}

// ─── App Settings ─────────────────────────────────────────────────────────────

const DEFAULT_SETTINGS: AppSettings = {
  id: 'guest',
  user_id: null,
  user_name: '',
  email: '',
  theme: 'dark',
  currency: 'IDR',
  base_currency: 'IDR',
  year_start: '01-01',
  default_view: 'dashboard',
  notifications: 'off',
  annual_goal_label: '',
  annual_goal_pct: 0,
}

export function localGetSettings(): AppSettings {
  return load<AppSettings>('settings', DEFAULT_SETTINGS)
}

export function localSaveSettings(patch: Partial<AppSettings>): AppSettings {
  const updated = { ...localGetSettings(), ...patch }
  save('settings', updated)
  return updated
}

// ─── Investment Config ────────────────────────────────────────────────────────

export function localGetInvestment(): InvestmentConfig | null {
  return load<InvestmentConfig | null>('investment', null)
}

export function localSaveInvestment(data: Partial<Omit<InvestmentConfig, 'created_at'>>): InvestmentConfig {
  const current = localGetInvestment()
  const updated: InvestmentConfig = {
    id: current?.id ?? newId(),
    user_id: null,
    monthly_contribution: 0,
    return_rate: 7,
    duration_years: 10,
    current_value: 0,
    allocations: [],
    ...current,
    ...data,
    created_at: current?.created_at ?? nowIso(),
  }
  save('investment', updated)
  return updated
}

// ─── Estimation Plans ─────────────────────────────────────────────────────────

export function localGetPlans(): EstimationPlan[] {
  return load<EstimationPlan[]>('plans', [])
}

export function localUpsertPlan(data: Omit<EstimationPlan, 'id' | 'user_id' | 'created_at'>): EstimationPlan {
  const plans = localGetPlans()
  const existing = plans.find(p => p.month === data.month && p.year === data.year)
  if (existing) {
    const updated = plans.map(p => (p.id === existing.id ? { ...p, ...data } : p))
    save('plans', updated)
    return updated.find(p => p.id === existing.id)!
  }
  const plan: EstimationPlan = { ...data, id: newId(), user_id: null, created_at: nowIso() }
  save('plans', [...plans, plan])
  return plan
}

// ─── Goals ────────────────────────────────────────────────────────────────────

export function localGetGoals(): Goal[] {
  return load<Goal[]>('goals', [])
}

export function localAddGoal(data: Omit<Goal, 'id' | 'user_id' | 'created_at'>): Goal {
  const goal: Goal = { ...data, id: newId(), user_id: null, created_at: nowIso() }
  save('goals', [...localGetGoals(), goal])
  return goal
}

export function localUpdateGoal(id: string, patch: Partial<Goal>): Goal {
  const all = localGetGoals().map(g => (g.id === id ? { ...g, ...patch } : g))
  save('goals', all)
  return all.find(g => g.id === id)!
}

export function localDeleteGoal(id: string): void {
  save('goals', localGetGoals().filter(g => g.id !== id))
}

// ─── Guest-mode holdings ──────────────────────────────────────────────────────

export function localGetHoldings(): Holding[] {
  return load<Holding[]>('holdings', [])
}

export function localAddHolding(holding: Omit<Holding, 'id' | 'created_at'>): Holding {
  const holdings = localGetHoldings()
  const item: Holding = { ...holding, id: newId(), created_at: nowIso() }
  holdings.push(item)
  save('holdings', holdings)
  return item
}

export function localUpdateHolding(id: string, patch: Partial<Omit<Holding, 'id' | 'created_at'>>): Holding {
  const holdings = localGetHoldings()
  const idx = holdings.findIndex(h => h.id === id)
  if (idx === -1) throw new Error('Holding not found')
  holdings[idx] = { ...holdings[idx], ...patch }
  save('holdings', holdings)
  return holdings[idx]
}

export function localDeleteHolding(id: string): void {
  save('holdings', localGetHoldings().filter(h => h.id !== id))
}

// ─── Guest-mode dividend logs ─────────────────────────────────────────────────

export function localGetDividends(holdingId?: string): DividendLog[] {
  const all = load<DividendLog[]>('dividends', [])
  return holdingId ? all.filter(d => d.holding_id === holdingId) : all
}

export function localAddDividend(log: Omit<DividendLog, 'id' | 'created_at'>): DividendLog {
  const all = localGetDividends()
  const item: DividendLog = { ...log, id: newId(), created_at: nowIso() }
  all.push(item)
  save('dividends', all)
  return item
}

export function localDeleteDividend(id: string): void {
  save('dividends', localGetDividends().filter(d => d.id !== id))
}

// ─── Guest mode helpers ───────────────────────────────────────────────────────

export function hasGuestData(): boolean {
  return (
    localGetTransactions().length > 0 ||
    localGetWallets().length > 0 ||
    localGetCategories().length > 0 ||
    localGetRules().length > 0 ||
    localGetPlans().length > 0 ||
    localGetGoals().length > 0 ||
    localGetInvestment() !== null || localGetHoldings().length > 0 || localGetDividends().length > 0
  )
}

export function clearGuestData(): void {
  recoverGuest()
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('guest:finpath_') || key === 'finpath_rate_idr:guest') localStorage.removeItem(key)
  }
  const keys = ['transactions', 'wallets', 'categories', 'rules', 'settings', 'investment', 'plans', 'goals', 'holdings', 'dividends']
  keys.forEach(k => {
    if (typeof window !== 'undefined') localStorage.removeItem(PFX + k)
  })
}

export function getGuestDataForMigration() {
  return {
    settings: localGetSettings(),
    transactions: localGetTransactions(),
    wallets: localGetWallets(),
    categories: localGetCategories(),
    rules: localGetRules(),
    plans: localGetPlans(),
    goals: localGetGoals(),
    investment: localGetInvestment(),
    holdings: localGetHoldings(),
    dividends: localGetDividends(),
  }
}

export type GroupEdit = { parent: Transaction; children: Transaction[]; previous?: Transaction[]; remove?: boolean }

// Postgres jsonb does not preserve the original property order.
function canonical(value: unknown) {
  return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a],[b]) => a.localeCompare(b))) : item)
}

export function replaceGroup(rows: Transaction[], edit: GroupEdit, owner: string | null) {
  const { parent, children, previous = [], remove } = edit
  const current = rows.filter(t => t.id === parent.id || (t.is_system_generated && t.linked_transaction_id === parent.id))
  if (current.length !== previous.length || current.some(t => !previous.some(p => p.id === t.id && canonical(p) === canonical(t))))
    throw Error('This purchase changed. Reload all related rows before saving.')
  const keep = rows.filter(t => !current.includes(t))
  const ids = new Set(keep.map(t => t.id))
  if (parent.is_system_generated || children.some(c => !c.is_system_generated || c.linked_transaction_id !== parent.id))
    throw Error('Invalid purchase links')
  const next = [parent, ...children].map(t => {
    if (!t.id || ids.has(t.id) || (t.user_id && t.user_id !== owner)) throw Error('Invalid transaction identity')
    ids.add(t.id)
    return { ...t, user_id: owner, created_at: t.created_at ?? nowIso() }
  })
  return remove ? keep : keep.concat(next)
}

export function commitGuestGroup(edit: GroupEdit) {
  const rows = replaceGroup(localGetTransactions(), edit, null)
  save('transactions', rows)
  return rows.find(t => t.id === edit.parent.id) ?? edit.parent
}
