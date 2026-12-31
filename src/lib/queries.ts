import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from './supabase'
import {
  fetchWithCache, cacheSet, cacheGet, cacheAddItem, cacheUpdateItem, cacheDeleteItem,
  enqueue, getQueue, isOffline, isNetworkError,
} from './offlineCache'
import type {
  AppSettings,
  BudgetCategory,
  DividendLog,
  EstimationPlan,
  Goal,
  Holding,
  InvestmentConfig,
  RecurringRule,
  Transaction,
  Wallet,
} from '../types'
import { getDueRecurringOccurrences, getNextRecurringState } from './recurring'
import { todayLocal } from './utils'
import {
  commitGuestGroup, type GroupEdit, localGetTransactions, localAddTransaction, localUpdateTransaction, localDeleteTransaction, localMarkReviewed,
  localGetWallets, localAddWallet, localDeleteWallet, localUpdateWallet,
  localGetCategories, localAddCategory, localUpdateCategory, localDeleteCategory,
  localGetRules, localAddRule, localUpdateRule, localDeleteRule, localRunDueRules,
  localGetSettings, localSaveSettings,
  localGetInvestment, localSaveInvestment,
  localGetPlans, localUpsertPlan,
  localGetGoals, localAddGoal, localUpdateGoal, localDeleteGoal,
  localGetHoldings, localAddHolding, localUpdateHolding, localDeleteHolding,
  localGetDividends, localAddDividend, localDeleteDividend,
  clearGuestData, getGuestDataForMigration,
} from './localStore'

const accountQueryKeys = [
  ['transactions'],
  ['recurring_rules'],
  ['wallets'],
  ['budget_categories'],
  ['investment_config'],
  ['estimation_plans'],
  ['app_settings'],
  ['goals'],
  ['holdings'],
  ['dividends'],
]

async function getCurrentUserId() {
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  return data.session?.user.id ?? null
}

function clearSignedOutFlag() {
  if (typeof window !== 'undefined') localStorage.removeItem('finpath_signed_out')
}

function markSignedOut() {
  if (typeof window !== 'undefined') localStorage.setItem('finpath_signed_out', '1')
}

function invalidateAccountQueries(qc: ReturnType<typeof useQueryClient>) {
  accountQueryKeys.forEach(queryKey => qc.invalidateQueries({ queryKey }))
}

export async function migrateGuestDataToAccount(userId: string): Promise<number> {
  const guestData = getGuestDataForMigration()
  const { transactions, wallets, categories, rules, plans, goals, investment, holdings, dividends } = guestData
  const strip = <T extends { user_id?: string | null; created_at?: string }>(
    items: T[]
  ): (Omit<T, 'user_id'> & { user_id: string })[] =>
    items.map(({ user_id: _uid, ...rest }) => ({ ...rest, user_id: userId } as Omit<T, 'user_id'> & { user_id: string }))

  // Backup guest data before migration so it can be recovered if something goes wrong
  localStorage.setItem('finpath_guest_backup_before_migration', JSON.stringify(guestData))

  // Check every insert for errors — only clear guest data after all succeed
  if (wallets.length) {
    const { error } = await supabase.from('wallets').insert(strip(wallets))
    if (error) throw error
  }
  if (categories.length) {
    const { error } = await supabase.from('budget_categories').insert(strip(categories))
    if (error) throw error
  }
  if (rules.length) {
    const { error } = await supabase.from('recurring_rules').insert(strip(rules))
    if (error) throw error
  }
  if (transactions.length) {
    const { error } = await supabase.from('transactions').insert(strip(transactions))
    if (error) throw error
  }
  if (plans.length) {
    const { error } = await supabase.from('estimation_plans').insert(strip(plans))
    if (error) throw error
  }
  if (goals.length) {
    const { error } = await supabase.from('goals').insert(strip(goals))
    if (error) throw error
  }
  if (investment) {
    const { user_id: _uid, id: _id, created_at: _ca, ...inv } = investment
    const { error } = await supabase.from('investment_config').insert({ ...inv, user_id: userId })
    if (error) throw error
  }
  if (holdings.length) {
    const { error } = await supabase.from('holdings').insert(strip(holdings))
    if (error) throw error
  }
  if (dividends.length) {
    const { error } = await supabase.from('dividend_logs').insert(strip(dividends))
    if (error) throw error
  }

  clearGuestData()
  return wallets.length + categories.length + rules.length + transactions.length + plans.length + goals.length + (investment ? 1 : 0) + holdings.length + dividends.length
}

export function useTransactions(filter = 'all') {
  return useQuery({
    queryKey: ['transactions', filter],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      let rows: Transaction[]
      if (!userId) rows = localGetTransactions()
      else {
        rows = await fetchWithCache<Transaction[]>(`${userId}:transactions_all`, async () => {
          const all: Transaction[] = []
          let cursor = ''
          while (true) {
            const query = supabase.from('transactions').select('*').eq('user_id', userId).order('id').limit(500)
            const { data, error } = await (cursor ? query.gt('id', cursor) : query)
            if (error) throw error
            if (!data.length) break
            all.push(...data)
            cursor = data[data.length - 1].id
          }
          return all
        }, [])
        const byId = new Map(rows.map(t => [t.id, t]))
        for (const op of getQueue(userId)) {
          if (op.table !== 'transactions') continue
          const id = op.matchId ?? String(op.data?.id)
          if (op.op === 'delete') byId.delete(id)
          else if (op.op === 'insert' || byId.has(id))
            byId.set(id, { ...byId.get(id), ...op.data, id, user_id: userId } as Transaction)
        }
        rows = Array.from(byId.values())
      }
      if (filter === 'needs_review') rows = rows.filter(t => t.needs_review)
      else if (filter !== 'all') rows = rows.filter(t => t.type === filter)
      return rows.sort((a,b) => b.date.localeCompare(a.date)
        || (b.created_at ?? '').localeCompare(a.created_at ?? '') || b.id.localeCompare(a.id))
    },
  })
}

export function useSaveGroup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (edit: GroupEdit) => {
      const owner = await getCurrentUserId()
      if (!owner) return commitGuestGroup(edit)
      throw Error('Cloud group writes are disabled pending migration')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['transactions'] }),
  })
}

export function useDeleteTransaction() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const userId = await getCurrentUserId()
      if (!userId) { localDeleteTransaction(id); return }
      if (isOffline() || getQueue(userId).some(op => op.table === 'transactions')) {
        enqueue({ table: 'transactions', op: 'delete', matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('transactions').delete().eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          enqueue({ table: 'transactions', op: 'delete', matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['transactions'] }),
  })
}

export function useAddTransaction() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (transaction: Omit<Transaction, 'id' | 'created_at'>) => {
      const userId = await getCurrentUserId()
      if (!userId) return localAddTransaction(transaction)
      const tempId = crypto.randomUUID()
      const tempItem: Transaction = { ...transaction, id: tempId, user_id: userId, created_at: new Date().toISOString() }
      if (isOffline() || getQueue(userId).some(op => op.table === 'transactions')) {
        enqueue({ table: 'transactions', op: 'insert', data: { ...transaction, user_id: userId, id: tempId }, userId })
        return tempItem
      }
      try {
        const { data, error } = await supabase.from('transactions').insert({ ...transaction, user_id: userId, id: tempId }).select().single()
        if (error) throw error
        const result = data as Transaction
        // Drop any leftover optimistic temp item with the same id so it isn't duplicated
        const existing = (cacheGet<Transaction[]>(`${userId}:transactions_all`) ?? []).filter(t => t.id !== tempId)
        cacheSet(`${userId}:transactions_all`, [result, ...existing])
        return result
      } catch (e) {
        if (isNetworkError(e)) {
          enqueue({ table: 'transactions', op: 'insert', data: { ...transaction, user_id: userId, id: tempId }, userId })
          return tempItem
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['transactions'] }),
  })
}

export function useUpdateTransaction() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ...transaction }: Partial<Omit<Transaction, 'created_at'>> & { id: string }) => {
      const userId = await getCurrentUserId()
      if (!userId) return localUpdateTransaction(id, transaction)
      if (isOffline() || getQueue(userId).some(op => op.table === 'transactions')) {
        enqueue({ table: 'transactions', op: 'update', data: transaction as Record<string, unknown>, matchId: id, userId })
        return { id, ...transaction } as Transaction
      }
      try {
        const { data, error } = await supabase.from('transactions').update(transaction).eq('id', id).eq('user_id', userId).select().single()
        if (error) throw error
        return data as Transaction
      } catch (e) {
        if (isNetworkError(e)) {
          enqueue({ table: 'transactions', op: 'update', data: transaction as Record<string, unknown>, matchId: id, userId })
          return { id, ...transaction } as Transaction
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['transactions'] }),
  })
}

export function useMarkReviewed() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const userId = await getCurrentUserId()
      if (!userId) { localMarkReviewed(id); return }
      if (isOffline() || getQueue(userId).some(op => op.table === 'transactions')) {
        enqueue({ table: 'transactions', op: 'update', data: { needs_review: false }, matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('transactions').update({ needs_review: false }).eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          enqueue({ table: 'transactions', op: 'update', data: { needs_review: false }, matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['transactions'] }),
  })
}

export function useRecurringRules() {
  return useQuery({
    queryKey: ['recurring_rules'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      if (!userId) return [...localGetRules()].sort((a, b) => Number(b.active) - Number(a.active) || a.next_due_date.localeCompare(b.next_due_date))
      return fetchWithCache<RecurringRule[]>(`${userId}:recurring_rules`, async () => {
        const { data, error } = await supabase
          .from('recurring_rules').select('*').eq('user_id', userId)
          .order('active', { ascending: false }).order('next_due_date', { ascending: true })
        if (error) throw error
        return data as RecurringRule[]
      }, [])
    },
  })
}

export function useAddRecurringRule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (rule: Omit<RecurringRule, 'id' | 'created_at'>) => {
      const userId = await getCurrentUserId()
      if (!userId) return localAddRule(rule)
      const tempId = crypto.randomUUID()
      const tempItem: RecurringRule = { ...rule, id: tempId, user_id: userId, created_at: new Date().toISOString() }
      if (isOffline()) {
        cacheAddItem(`${userId}:recurring_rules`, tempItem)
        enqueue({ table: 'recurring_rules', op: 'insert', data: { ...rule, user_id: userId, id: tempId }, userId })
        return tempItem
      }
      try {
        const { data, error } = await supabase.from('recurring_rules').insert({ ...rule, user_id: userId, id: tempId }).select().single()
        if (error) throw error
        return data as RecurringRule
      } catch (e) {
        if (isNetworkError(e)) {
          cacheAddItem(`${userId}:recurring_rules`, tempItem)
          enqueue({ table: 'recurring_rules', op: 'insert', data: { ...rule, user_id: userId, id: tempId }, userId })
          return tempItem
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['recurring_rules'] }),
  })
}

export function useUpdateRecurringRule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ...rule }: Partial<Omit<RecurringRule, 'created_at'>> & { id: string }) => {
      const userId = await getCurrentUserId()
      if (!userId) return localUpdateRule(id, rule)
      if (isOffline()) {
        cacheUpdateItem(`${userId}:recurring_rules`, id, rule)
        enqueue({ table: 'recurring_rules', op: 'update', data: rule as Record<string, unknown>, matchId: id, userId })
        return { id, ...rule } as RecurringRule
      }
      try {
        const { data, error } = await supabase.from('recurring_rules').update(rule).eq('id', id).eq('user_id', userId).select().single()
        if (error) throw error
        return data as RecurringRule
      } catch (e) {
        if (isNetworkError(e)) {
          cacheUpdateItem(`${userId}:recurring_rules`, id, rule)
          enqueue({ table: 'recurring_rules', op: 'update', data: rule as Record<string, unknown>, matchId: id, userId })
          return { id, ...rule } as RecurringRule
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['recurring_rules'] }),
  })
}

export function useDeleteRecurringRule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const userId = await getCurrentUserId()
      if (!userId) { localDeleteRule(id); return }
      if (isOffline()) {
        cacheDeleteItem(`${userId}:recurring_rules`, id)
        enqueue({ table: 'recurring_rules', op: 'delete', matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('recurring_rules').delete().eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          cacheDeleteItem(`${userId}:recurring_rules`, id)
          enqueue({ table: 'recurring_rules', op: 'delete', matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['recurring_rules'] }),
  })
}

export function useRunDueRecurringRules() {
  const qc = useQueryClient()
  return useMutation<number, Error, string | undefined>({
    mutationFn: async today => {
      const runDate = today ?? todayLocal()
      const userId = await getCurrentUserId()
      if (!userId) return localRunDueRules(runDate)
      const { data: rules, error } = await supabase
        .from('recurring_rules')
        .select('*')
        .eq('user_id', userId)
        .eq('active', true)
        .lte('next_due_date', runDate)
      if (error) throw error

      const generatedTransactions: Array<Omit<Transaction, 'id' | 'created_at'>> = []
      const ruleUpdates: Array<Partial<RecurringRule> & { id: string }> = []

      for (const rule of (rules ?? []) as RecurringRule[]) {
        const occurrences = getDueRecurringOccurrences(rule, runDate)
        occurrences.forEach(dueDate => {
          generatedTransactions.push({
            user_id: userId,
            description: rule.description,
            amount: rule.amount,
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
        })
        if (occurrences.length > 0) {
          ruleUpdates.push({ id: rule.id, ...getNextRecurringState(rule, occurrences.length) })
        }
      }

      if (generatedTransactions.length > 0) {
        const { error: insertError } = await supabase
          .from('transactions')
          .upsert(generatedTransactions, {
            onConflict: 'user_id,recurring_rule_id,recurring_due_date',
            ignoreDuplicates: true,
          })
        if (insertError) throw insertError
      }

      for (const { id, ...update } of ruleUpdates) {
        const { error: updateError } = await supabase
          .from('recurring_rules')
          .update(update)
          .eq('id', id)
          .eq('user_id', userId)
        if (updateError) throw updateError
      }

      return generatedTransactions.length
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['transactions'] })
      qc.invalidateQueries({ queryKey: ['recurring_rules'] })
    },
  })
}

export function useWallets() {
  return useQuery({
    queryKey: ['wallets'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      if (!userId) return localGetWallets()
      return fetchWithCache<Wallet[]>(`${userId}:wallets`, async () => {
        const { data, error } = await supabase.from('wallets').select('*').eq('user_id', userId).order('created_at')
        if (error) throw error
        return data as Wallet[]
      }, [])
    },
  })
}

export function useAddWallet() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (wallet: Omit<Wallet, 'id' | 'created_at'>) => {
      const userId = await getCurrentUserId()
      if (!userId) return localAddWallet(wallet)
      const tempId = crypto.randomUUID()
      const tempItem: Wallet = { ...wallet, id: tempId, user_id: userId, created_at: new Date().toISOString() }
      if (isOffline()) {
        cacheAddItem(`${userId}:wallets`, tempItem)
        enqueue({ table: 'wallets', op: 'insert', data: { ...wallet, user_id: userId, id: tempId }, userId })
        return tempItem
      }
      try {
        const { data, error } = await supabase.from('wallets').insert({ ...wallet, user_id: userId, id: tempId }).select().single()
        if (error) throw error
        return data as Wallet
      } catch (e) {
        if (isNetworkError(e)) {
          cacheAddItem(`${userId}:wallets`, tempItem)
          enqueue({ table: 'wallets', op: 'insert', data: { ...wallet, user_id: userId, id: tempId }, userId })
          return tempItem
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wallets'] }),
  })
}

export function useDeleteWallet() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const userId = await getCurrentUserId()
      if (!userId) { localDeleteWallet(id); return }
      if (isOffline()) {
        cacheDeleteItem(`${userId}:wallets`, id)
        enqueue({ table: 'wallets', op: 'delete', matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('wallets').delete().eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          cacheDeleteItem(`${userId}:wallets`, id)
          enqueue({ table: 'wallets', op: 'delete', matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wallets'] }),
  })
}

export function useRenameWallet() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, name, monthly_limit }: { id: string; name: string; monthly_limit?: number }) => {
      const userId = await getCurrentUserId()
      if (!userId) { localUpdateWallet(id, { name, monthly_limit }); return }
      const patch = { name, ...(monthly_limit !== undefined ? { monthly_limit } : {}) }
      if (isOffline()) {
        cacheUpdateItem(`${userId}:wallets`, id, patch)
        enqueue({ table: 'wallets', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('wallets').update(patch).eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          cacheUpdateItem(`${userId}:wallets`, id, patch)
          enqueue({ table: 'wallets', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wallets'] }),
  })
}

export function useUpdateWallet() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ...patch }: Partial<Omit<Wallet, 'created_at'>> & { id: string }) => {
      const userId = await getCurrentUserId()
      if (!userId) { localUpdateWallet(id, patch); return }
      if (isOffline()) {
        cacheUpdateItem(`${userId}:wallets`, id, patch)
        enqueue({ table: 'wallets', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('wallets').update(patch).eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          cacheUpdateItem(`${userId}:wallets`, id, patch)
          enqueue({ table: 'wallets', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wallets'] }),
  })
}

export function useBudgetCategories() {
  return useQuery({
    queryKey: ['budget_categories'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      if (!userId) return [...localGetCategories()].sort((a, b) => a.name.localeCompare(b.name))
      return fetchWithCache<BudgetCategory[]>(`${userId}:budget_categories`, async () => {
        const { data, error } = await supabase.from('budget_categories').select('*').eq('user_id', userId).order('name')
        if (error) throw error
        return data as BudgetCategory[]
      }, [])
    },
  })
}

export function useAddBudgetCategory() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (cat: Omit<BudgetCategory, 'id' | 'created_at' | 'budget_period'> & Partial<Pick<BudgetCategory, 'budget_period'>>) => {
      const userId = await getCurrentUserId()
      if (!userId) return localAddCategory(cat)
      const budgetPeriod = cat.budget_period ?? 'monthly'
      const payload: Omit<BudgetCategory, 'id' | 'created_at'> = {
        ...cat,
        budget_period: budgetPeriod,
        reset_frequency: cat.reset_frequency ?? cat.budget_period ?? 'monthly',
        reset_start_day: cat.reset_start_day ?? 1,
        rollover_enabled: cat.rollover_enabled ?? false,
        rollover_mode: cat.rollover_mode ?? 'all_unused',
        rollover_cap: cat.rollover_cap ?? null,
      }
      const tempId = crypto.randomUUID()
      const tempItem: BudgetCategory = { ...payload, id: tempId, user_id: userId, created_at: new Date().toISOString() }
      if (isOffline()) {
        cacheAddItem(`${userId}:budget_categories`, tempItem)
        enqueue({ table: 'budget_categories', op: 'insert', data: { ...payload, user_id: userId, id: tempId }, userId })
        return tempItem
      }
      try {
        const { data, error } = await supabase.from('budget_categories').insert({ ...payload, user_id: userId, id: tempId }).select().single()
        if (error) throw error
        return data as BudgetCategory
      } catch (e) {
        if (isNetworkError(e)) {
          cacheAddItem(`${userId}:budget_categories`, tempItem)
          enqueue({ table: 'budget_categories', op: 'insert', data: { ...payload, user_id: userId, id: tempId }, userId })
          return tempItem
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['budget_categories'] }),
  })
}

export function useDeleteBudgetCategory() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const userId = await getCurrentUserId()
      if (!userId) { localDeleteCategory(id); return }
      if (isOffline()) {
        cacheDeleteItem(`${userId}:budget_categories`, id)
        enqueue({ table: 'budget_categories', op: 'delete', matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('budget_categories').delete().eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          cacheDeleteItem(`${userId}:budget_categories`, id)
          enqueue({ table: 'budget_categories', op: 'delete', matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['budget_categories'] }),
  })
}

export function useRenameBudgetCategory() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, name, icon }: Pick<BudgetCategory, 'id' | 'name'> & { icon?: string | null }) => {
      const userId = await getCurrentUserId()
      if (!userId) { localUpdateCategory(id, { name, icon }); return }
      const patch = { name, ...(icon !== undefined ? { icon } : {}) }
      if (isOffline()) {
        cacheUpdateItem(`${userId}:budget_categories`, id, patch)
        enqueue({ table: 'budget_categories', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('budget_categories').update(patch).eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          cacheUpdateItem(`${userId}:budget_categories`, id, patch)
          enqueue({ table: 'budget_categories', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['budget_categories'] }),
  })
}

export function useUpdateBudgetCategory() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ...patch }: Partial<Pick<BudgetCategory,
      'yearly_allocated' |
      'budget_period' |
      'reset_frequency' |
      'reset_start_day' |
      'rollover_enabled' |
      'rollover_mode' |
      'rollover_cap' |
      'color' |
      'icon' |
      'name'
    >> & { id: string }) => {
      const userId = await getCurrentUserId()
      if (!userId) { localUpdateCategory(id, patch); return }
      if (isOffline()) {
        cacheUpdateItem(`${userId}:budget_categories`, id, patch)
        enqueue({ table: 'budget_categories', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('budget_categories').update(patch).eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          cacheUpdateItem(`${userId}:budget_categories`, id, patch)
          enqueue({ table: 'budget_categories', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['budget_categories'] }),
  })
}


export function useInvestmentConfig() {
  return useQuery({
    queryKey: ['investment_config'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      if (!userId) return localGetInvestment()
      return fetchWithCache<InvestmentConfig | null>(`${userId}:investment_config`, async () => {
        const { data, error } = await supabase.from('investment_config').select('*').eq('user_id', userId).limit(1).maybeSingle()
        if (error) throw error
        return data as InvestmentConfig | null
      }, null)
    },
  })
}

export function useSaveInvestmentConfig() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (config: Partial<Omit<InvestmentConfig, 'created_at'>>) => {
      const userId = await getCurrentUserId()
      if (!userId) return localSaveInvestment(config)
      const { id, ...payload } = config
      if (isOffline()) {
        const cached = cacheGet<InvestmentConfig>(`${userId}:investment_config`)
        const merged = { ...cached, ...payload, id: id ?? cached?.id ?? crypto.randomUUID(), user_id: userId, created_at: cached?.created_at ?? new Date().toISOString() } as InvestmentConfig
        cacheSet(`${userId}:investment_config`, merged)
        const op = id ? 'update' : 'upsert'
        enqueue({ table: 'investment_config', op, data: { ...payload, user_id: userId, id: merged.id }, matchId: id, upsertConflict: 'user_id', userId })
        return merged
      }
      try {
        const { data, error } = id
          ? await supabase.from('investment_config').update(payload).eq('id', id).eq('user_id', userId).select().single()
          : await supabase.from('investment_config').insert({ ...payload, user_id: userId }).select().single()
        if (error) throw error
        cacheSet(`${userId}:investment_config`, data)
        return data as InvestmentConfig
      } catch (e) {
        if (isNetworkError(e)) {
          const cached = cacheGet<InvestmentConfig>(`${userId}:investment_config`)
          const merged = { ...cached, ...payload, id: id ?? cached?.id ?? crypto.randomUUID(), user_id: userId, created_at: cached?.created_at ?? new Date().toISOString() } as InvestmentConfig
          cacheSet(`${userId}:investment_config`, merged)
          enqueue({ table: 'investment_config', op: id ? 'update' : 'upsert', data: { ...payload, user_id: userId, id: merged.id }, matchId: id, upsertConflict: 'user_id', userId })
          return merged
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['investment_config'] }),
  })
}

export function useEstimationPlans() {
  return useQuery({
    queryKey: ['estimation_plans'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      if (!userId) return [...localGetPlans()].sort((a, b) => b.year - a.year || b.month - a.month)
      return fetchWithCache<EstimationPlan[]>(`${userId}:estimation_plans`, async () => {
        const { data, error } = await supabase
          .from('estimation_plans').select('*').eq('user_id', userId)
          .order('year', { ascending: false }).order('month', { ascending: false })
        if (error) throw error
        return data as EstimationPlan[]
      }, [])
    },
  })
}

export function useUpsertEstimationPlan() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (plan: Omit<EstimationPlan, 'id' | 'created_at'>) => {
      const userId = await getCurrentUserId()
      if (!userId) return localUpsertPlan(plan)
      if (isOffline()) {
        const existing = (cacheGet<EstimationPlan[]>(`${userId}:estimation_plans`) ?? [])
          .find(p => p.month === plan.month && p.year === plan.year)
        const item: EstimationPlan = { ...plan, id: existing?.id ?? crypto.randomUUID(), user_id: userId, created_at: existing?.created_at ?? new Date().toISOString() }
        const list = (cacheGet<EstimationPlan[]>(`${userId}:estimation_plans`) ?? []).filter(p => p.id !== item.id)
        cacheSet(`${userId}:estimation_plans`, [item, ...list])
        enqueue({ table: 'estimation_plans', op: 'upsert', data: { ...plan, user_id: userId, id: item.id }, upsertConflict: 'user_id,month,year', userId })
        return item
      }
      try {
        const { data, error } = await supabase.from('estimation_plans')
          .upsert({ ...plan, user_id: userId }, { onConflict: 'user_id,month,year' }).select().single()
        if (error) throw error
        return data as EstimationPlan
      } catch (e) {
        if (isNetworkError(e)) {
          const existing = (cacheGet<EstimationPlan[]>(`${userId}:estimation_plans`) ?? [])
            .find(p => p.month === plan.month && p.year === plan.year)
          const item: EstimationPlan = { ...plan, id: existing?.id ?? crypto.randomUUID(), user_id: userId, created_at: existing?.created_at ?? new Date().toISOString() }
          const list = (cacheGet<EstimationPlan[]>(`${userId}:estimation_plans`) ?? []).filter(p => p.id !== item.id)
          cacheSet(`${userId}:estimation_plans`, [item, ...list])
          enqueue({ table: 'estimation_plans', op: 'upsert', data: { ...plan, user_id: userId, id: item.id }, upsertConflict: 'user_id,month,year', userId })
          return item
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['estimation_plans'] }),
  })
}

export function useGoals() {
  return useQuery({
    queryKey: ['goals'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      if (!userId) return [...localGetGoals()].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))
      return fetchWithCache<Goal[]>(`${userId}:goals`, async () => {
        const { data, error } = await supabase.from('goals').select('*').eq('user_id', userId).order('created_at', { ascending: true })
        if (error) throw error
        return (data ?? []) as Goal[]
      }, [])
    },
  })
}

export function useAddGoal() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (goalData: Omit<Goal, 'id' | 'user_id' | 'created_at'>) => {
      const userId = await getCurrentUserId()
      if (!userId) return localAddGoal(goalData)
      const tempId = crypto.randomUUID()
      const tempItem: Goal = { ...goalData, id: tempId, user_id: userId, created_at: new Date().toISOString() }
      if (isOffline()) {
        cacheAddItem(`${userId}:goals`, tempItem)
        enqueue({ table: 'goals', op: 'insert', data: { ...goalData, user_id: userId, id: tempId }, userId })
        return tempItem
      }
      try {
        const { data: created, error } = await supabase.from('goals').insert({ ...goalData, user_id: userId, id: tempId }).select().single()
        if (error) throw error
        return created as Goal
      } catch (e) {
        if (isNetworkError(e)) {
          cacheAddItem(`${userId}:goals`, tempItem)
          enqueue({ table: 'goals', op: 'insert', data: { ...goalData, user_id: userId, id: tempId }, userId })
          return tempItem
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['goals'] }),
  })
}

export function useUpdateGoal() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ...patch }: Partial<Omit<Goal, 'created_at'>> & { id: string }) => {
      const userId = await getCurrentUserId()
      if (!userId) return localUpdateGoal(id, patch)
      if (isOffline()) {
        cacheUpdateItem(`${userId}:goals`, id, patch)
        enqueue({ table: 'goals', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
        return { id, ...patch } as Goal
      }
      try {
        const { data, error } = await supabase.from('goals').update(patch).eq('id', id).eq('user_id', userId).select().single()
        if (error) throw error
        return data as Goal
      } catch (e) {
        if (isNetworkError(e)) {
          cacheUpdateItem(`${userId}:goals`, id, patch)
          enqueue({ table: 'goals', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
          return { id, ...patch } as Goal
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['goals'] }),
  })
}

export function useDeleteGoal() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const userId = await getCurrentUserId()
      if (!userId) { localDeleteGoal(id); return }
      if (isOffline()) {
        cacheDeleteItem(`${userId}:goals`, id)
        enqueue({ table: 'goals', op: 'delete', matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('goals').delete().eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          cacheDeleteItem(`${userId}:goals`, id)
          enqueue({ table: 'goals', op: 'delete', matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['goals'] }),
  })
}

export function useNetWorthSnapshots() {
  return useQuery({
    queryKey: ['net_worth_snapshots'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      if (!userId) return []
      const { data, error } = await supabase
        .from('net_worth_snapshots').select('*').eq('user_id', userId).order('month', { ascending: true })
      if (error) throw error
      return data as { id: string; month: string; value: number }[]
    },
  })
}

export function useSaveNetWorthSnapshot() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ month, value }: { month: string; value: number }) => {
      const userId = await getCurrentUserId()
      if (!userId) return null
      const { data, error } = await supabase
        .from('net_worth_snapshots')
        .upsert({ user_id: userId, month, value }, { onConflict: 'user_id,month' })
        .select().single()
      if (error) throw error
      return data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['net_worth_snapshots'] }),
  })
}

export function useAppSettings() {
  return useQuery({
    queryKey: ['app_settings'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      if (!userId) return localGetSettings()
      return fetchWithCache<AppSettings | null>(`${userId}:app_settings`, async () => {
        const { data, error } = await supabase
          .from('app_settings').select('*').eq('user_id', userId)
          .order('created_at', { ascending: true }).limit(1).maybeSingle()
        if (error) throw error
        return data as AppSettings | null
      }, null)
    },
  })
}

export function useSaveAppSettings() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (settings: Partial<Omit<AppSettings, 'created_at'>>) => {
      const userId = await getCurrentUserId()
      if (!userId) return localSaveSettings(settings)
      const { id, ...payload } = settings
      if (isOffline()) {
        const cached = cacheGet<AppSettings>(`${userId}:app_settings`)
        const merged = { ...cached, ...payload, id: id ?? cached?.id ?? crypto.randomUUID(), user_id: userId, created_at: cached?.created_at ?? new Date().toISOString() } as AppSettings
        cacheSet(`${userId}:app_settings`, merged)
        enqueue({ table: 'app_settings', op: 'upsert', data: { ...payload, user_id: userId, id: merged.id }, upsertConflict: 'user_id', userId })
        return merged
      }
      try {
        let targetId = id
        if (!targetId) {
          const { data: existing } = await supabase.from('app_settings').select('id').eq('user_id', userId).order('created_at').limit(1).maybeSingle()
          targetId = existing?.id
        }
        const query = targetId
          ? supabase.from('app_settings').update(payload).eq('id', targetId).eq('user_id', userId)
          : supabase.from('app_settings').insert({ ...payload, user_id: userId })
        const { data, error } = await query.select('*').single()
        if (error) throw error
        cacheSet(`${userId}:app_settings`, data)
        return data as AppSettings
      } catch (e) {
        if (isNetworkError(e)) {
          const cached = cacheGet<AppSettings>(`${userId}:app_settings`)
          const merged = { ...cached, ...payload, id: id ?? cached?.id ?? crypto.randomUUID(), user_id: userId, created_at: cached?.created_at ?? new Date().toISOString() } as AppSettings
          cacheSet(`${userId}:app_settings`, merged)
          enqueue({ table: 'app_settings', op: 'upsert', data: { ...payload, user_id: userId, id: merged.id }, upsertConflict: 'user_id', userId })
          return merged
        }
        throw e
      }
    },
    onSuccess: data => {
      qc.setQueryData(['app_settings'], data)
      qc.invalidateQueries({ queryKey: ['app_settings'] })
    },
  })
}

// ─── Holdings ─────────────────────────────────────────────────────────────────

export function useHoldings() {
  return useQuery({
    queryKey: ['holdings'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      if (!userId) return localGetHoldings()
      return fetchWithCache<Holding[]>(`${userId}:holdings`, async () => {
        const { data, error } = await supabase.from('holdings').select('*').eq('user_id', userId).order('created_at')
        if (error) throw error
        return (data ?? []) as Holding[]
      }, [])
    },
  })
}

export function useAddHolding() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (holding: Omit<Holding, 'id' | 'created_at'>) => {
      const userId = await getCurrentUserId()
      if (!userId) return localAddHolding(holding)
      const tempId = crypto.randomUUID()
      const tempItem: Holding = { ...holding, id: tempId, user_id: userId, created_at: new Date().toISOString() }
      if (isOffline()) {
        cacheAddItem(`${userId}:holdings`, tempItem)
        enqueue({ table: 'holdings', op: 'insert', data: { ...holding, user_id: userId, id: tempId }, userId })
        return tempItem
      }
      try {
        const { data, error } = await supabase.from('holdings').insert({ ...holding, user_id: userId, id: tempId }).select().single()
        if (error) throw error
        return data as Holding
      } catch (e) {
        if (isNetworkError(e)) {
          cacheAddItem(`${userId}:holdings`, tempItem)
          enqueue({ table: 'holdings', op: 'insert', data: { ...holding, user_id: userId, id: tempId }, userId })
          return tempItem
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['holdings'] }),
  })
}

export function useUpdateHolding() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ...patch }: Partial<Omit<Holding, 'created_at'>> & { id: string }) => {
      const userId = await getCurrentUserId()
      if (!userId) return localUpdateHolding(id, patch)
      if (isOffline()) {
        cacheUpdateItem(`${userId}:holdings`, id, patch)
        enqueue({ table: 'holdings', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
        return { id, ...patch } as Holding
      }
      try {
        const { data, error } = await supabase.from('holdings').update(patch).eq('id', id).eq('user_id', userId).select().single()
        if (error) throw error
        return data as Holding
      } catch (e) {
        if (isNetworkError(e)) {
          cacheUpdateItem(`${userId}:holdings`, id, patch)
          enqueue({ table: 'holdings', op: 'update', data: patch as Record<string, unknown>, matchId: id, userId })
          return { id, ...patch } as Holding
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['holdings'] }),
  })
}

export function useDeleteHolding() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const userId = await getCurrentUserId()
      if (!userId) { localDeleteHolding(id); return }
      if (isOffline()) {
        cacheDeleteItem(`${userId}:holdings`, id)
        enqueue({ table: 'holdings', op: 'delete', matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('holdings').delete().eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          cacheDeleteItem(`${userId}:holdings`, id)
          enqueue({ table: 'holdings', op: 'delete', matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['holdings'] }),
  })
}

// ─── Dividend Logs ────────────────────────────────────────────────────────────

export function useDividends(holdingId?: string) {
  return useQuery({
    queryKey: ['dividends', holdingId ?? 'all'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      if (!userId) return localGetDividends(holdingId)
      const cacheKey = `dividends_${holdingId ?? 'all'}`
      return fetchWithCache<DividendLog[]>(userId + ':' + cacheKey, async () => {
        let q = supabase.from('dividend_logs').select('*').eq('user_id', userId).order('date', { ascending: false })
        if (holdingId) q = q.eq('holding_id', holdingId)
        const { data, error } = await q
        if (error) throw error
        return (data ?? []) as DividendLog[]
      }, [])
    },
  })
}

export function useAddDividend() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (log: Omit<DividendLog, 'id' | 'created_at'>) => {
      const userId = await getCurrentUserId()
      if (!userId) return localAddDividend(log)
      const tempId = crypto.randomUUID()
      const tempItem: DividendLog = { ...log, id: tempId, user_id: userId, created_at: new Date().toISOString() }
      if (isOffline()) {
        cacheAddItem(`${userId}:dividends`, tempItem)
        enqueue({ table: 'dividend_logs', op: 'insert', data: { ...log, user_id: userId, id: tempId }, userId })
        return tempItem
      }
      try {
        const { data, error } = await supabase.from('dividend_logs').insert({ ...log, user_id: userId, id: tempId }).select().single()
        if (error) throw error
        return data as DividendLog
      } catch (e) {
        if (isNetworkError(e)) {
          cacheAddItem(`${userId}:dividends`, tempItem)
          enqueue({ table: 'dividend_logs', op: 'insert', data: { ...log, user_id: userId, id: tempId }, userId })
          return tempItem
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['dividends'] }),
  })
}

export function useDeleteDividend() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const userId = await getCurrentUserId()
      if (!userId) { localDeleteDividend(id); return }
      if (isOffline()) {
        cacheDeleteItem(`${userId}:dividends`, id)
        enqueue({ table: 'dividend_logs', op: 'delete', matchId: id, userId })
        return
      }
      try {
        const { error } = await supabase.from('dividend_logs').delete().eq('id', id).eq('user_id', userId)
        if (error) throw error
      } catch (e) {
        if (isNetworkError(e)) {
          cacheDeleteItem(`${userId}:dividends`, id)
          enqueue({ table: 'dividend_logs', op: 'delete', matchId: id, userId })
          return
        }
        throw e
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['dividends'] }),
  })
}

export function useAuthSession() {
  return useQuery({
    queryKey: ['auth_session'],
    queryFn: async () => {
      const { data, error } = await supabase.auth.getSession()
      if (error) throw error
      return data.session
    },
  })
}

export function useSignIn() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ email, password }: { email: string; password: string }) => {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) throw error
      clearSignedOutFlag()
      return data
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['auth_session'] })
      invalidateAccountQueries(qc)
    },
  })
}

export function useSignUp() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ email, password }: { email: string; password: string }) => {
      const { data, error } = await supabase.auth.signUp({ email, password })
      if (error) throw error
      if (data.user?.id && data.session) {
        clearSignedOutFlag()
      }
      return data
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['auth_session'] })
      invalidateAccountQueries(qc)
    },
  })
}

export function useSignOut() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const { error } = await supabase.auth.signOut()
      if (error) throw error
      markSignedOut()
    },
    onSuccess: () => {
      qc.setQueryData(['auth_session'], null)
      qc.removeQueries({ predicate: query => query.queryKey[0] !== 'auth_session' })
      invalidateAccountQueries(qc)
    },
  })
}
