import { useEffect, useMemo, useRef, useState, type SetStateAction } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SheetHeader, SheetTitle } from '@/components/ui/sheet'
import {
  useAddTransaction,
  useUpdateTransaction,
  useDeleteTransaction,
  useSaveGroup,
  useAuthSession,
  useBudgetCategories,
  useTransactions,
  useWallets,
  useUpdateRecurringRule,
} from '@/lib/queries'
import { useMoney } from '@/lib/currency'
import { parseNumberInput } from '@/lib/numberInput'
import { getMerchantSuggestion, getWalletBalances } from '@/lib/financeOs'
import { pickQuickAddWallet } from '@/lib/quickAdd'
import { scanReceipt, isAiConfigured } from '@/lib/ai'
import { takePhotoWithCamera, isNativeCameraAvailable } from '@/lib/camera'
import { saveTransactionEntry, INCOME_CATEGORIES, LAST_WALLET_KEY } from '@/lib/saveTransaction'
import { todayLocal } from '@/lib/utils'
import { ArrowLeft, ScanLine, Loader2, ChevronDown, Camera as CameraIcon } from 'lucide-react'
import { toast } from 'sonner'
import { MoneyField } from '@/components/mobile/MoneyField'
import { CashChangeAssistant } from '@/components/transactions/CashChangeAssistant'
import { getActivityScope } from '@/lib/activityScope'
import { emptyTender } from '@/lib/cashChange'
import { idrToTwd } from '@/lib/exchange'
import { addTagToTransaction, getTags, getTransactionTags, removeTagFromTransaction } from '@/lib/tags'
import type { Wallet, Transaction } from '@/types'

export type EntryType = 'income' | 'expense' | 'transfer'
type PickerKind = 'category' | 'wallet' | 'fromWallet' | 'toWallet'

interface TransactionFormProps {
  /** Type the form opens with. */
  initialType?: EntryType
  /** Open in cash mode (?cash=true) — applies once, only for a cash wallet. */
  initialCash?: boolean
  /** 'sheet' = inside QuickAddSheet (bottom sheet, sticky save bar); 'page' = mobile full page (header + fixed save bar). */
  variant?: 'sheet' | 'page'
  /** Edit mode: prefills from this transaction and updates it on save. */
  editTransaction?: Transaction | null
  repeatTransaction?: Transaction | null
  /** Called after a successful save. */
  onDone: () => void
  /** Page variant: back arrow handler. */
  onBack?: () => void
  /** Called before internal links (Set up now / Add one) navigate — the sheet uses it to close itself. */
  onNavigate?: () => void
}

export function TransactionForm(props: TransactionFormProps) {
  const { data: session, isPending } = useAuthSession()
  const { data: wallets = [], isPending: loading } = useWallets()
  const { data: transactions = [], isPending: loadingTransactions } = useTransactions()
  const owner = session?.user.id ?? 'guest'
  if (isPending || loading || (props.editTransaction && loadingTransactions)) return <p>Loading payment details…</p>
  return <Entry key={owner + (props.editTransaction?.id ?? props.repeatTransaction?.id ?? '')}
    {...props} owner={owner} transactions={transactions}
    wallets={wallets.filter(w => !w.archived && (!w.user_id || w.user_id === owner))} />
}

function Entry({ initialType = 'expense', initialCash = false, variant = 'sheet', editTransaction = null,
  repeatTransaction = null, onDone, onBack, onNavigate, owner, wallets, transactions,
}: TransactionFormProps & { owner: string; wallets: Wallet[]; transactions: Transaction[] }) {
  const money = useMoney()
  const { data: categories = [] } = useBudgetCategories()
  const addTransaction = useAddTransaction()
  const updateTransaction = useUpdateTransaction()
  const deleteTransaction = useDeleteTransaction()
  const saveGroup = useSaveGroup()
  const updateRule = useUpdateRecurringRule()
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [scanning, setScanning] = useState(false)
  const [picker, setPicker] = useState<PickerKind | null>(null)
  const [pickerSearch, setPickerSearch] = useState('')
  const [nativeCameraAvailable, setNativeCameraAvailable] = useState(false)
  const receiptInputRef = useRef<HTMLInputElement>(null)

  const template = editTransaction ?? repeatTransaction
  const previous = useMemo(() => editTransaction ? [editTransaction, ...transactions.filter(tx =>
    tx.linked_transaction_id === editTransaction.id && tx.is_system_generated)] : undefined, [editTransaction, transactions])
  const originalTender = editTransaction?.cash_tendered && editTransaction.amount
    ? String(Number((editTransaction.cash_tendered * editTransaction.original_amount / editTransaction.amount).toFixed(editTransaction.original_currency === 'IDR' ? 0 : 2))) : ''
  const defaultType = template?.type === 'recurring' ? 'expense' : template?.type ?? initialType
  const keyFor = (t: EntryType) => `finpath_draft:${owner}:${template ? (editTransaction ? 'edit:' : 'repeat:') + template.id : t}`
  const [recent] = useState(() => {
    const ids = new Set<string>()
    const names = new Set<string>()
    for (const tx of transactions) {
      if (tx.is_system_generated) continue
      if (tx.wallet_id) ids.add(tx.wallet_id)
      if (tx.type === 'expense') names.add(tx.category)
      if (ids.size >= 3 && names.size >= 4) break
    }
    return { ids: [...ids].slice(0, 3), names: [...names].slice(0, 4) }
  })

  function blank(t: EntryType) {
    const last = localStorage.getItem(`${LAST_WALLET_KEY}:${owner}`)
    const scoped = getActivityScope(owner).wallet
    const picked = initialCash ? pickQuickAddWallet(wallets, last, true) :
      wallets.find(w => w.id === scoped) ?? wallets.find(w => w.id === last)
    return {
      type: t, date: todayLocal(), amount: '', description: '', category: '',
      walletId: picked?.id ?? '', transferWalletId: '',
      inputCurrency: picked?.currency ?? (wallets.every(w => w.currency === wallets[0]?.currency) ? wallets[0]?.currency : undefined) ?? money.baseCurrency,
      showAdvanced: false, applyToRule: false,
      cashEnabled: initialCash && picked?.type === 'cash', cashTendered: '', tender: emptyTender,
      splitEnabled: false, splitPortions: [] as { category: string; amount: string }[],
      multiWalletEnabled: false, walletSplits: [] as { wallet_id: string; amount: string }[],
      transferFeeEnabled: false, transferFeeAmount: '',
      rate: localStorage.getItem(`finpath_rate_idr:${owner}`) ?? '', tagIds: [] as string[],
    }
  }
  type Draft = ReturnType<typeof blank>
  function restore(t: EntryType): Draft {
    const initial = blank(t)
    try {
      const saved = sessionStorage.getItem(keyFor(t))
      if (saved) return { ...initial, ...JSON.parse(saved) }
    } catch { /* session storage may be disabled */ }
    if (!template) return initial
    const receipt = editTransaction?.cash_receipt
    const fee = previous?.find(tx => tx.category === 'Transfer Fee')
    const portions = template.split_portions ?? []
    const allocations = receipt ? [] : template.wallet_splits ?? []
    const notes = wallets.find(w => w.cash_role === 'notes' &&
      (w.id === template.wallet_id || w.default_change_wallet_id === template.wallet_id || template.wallet_splits?.some(part => part.wallet_id === w.id)))
    return {
      ...initial, amount: String(template.original_amount ?? template.amount),
      description: template.description, inputCurrency: template.original_currency,
      category: template.category, walletId: (receipt && notes?.id) || template.wallet_id || allocations[0]?.wallet_id || '',
      transferWalletId: template.transfer_wallet_id ?? '', date: editTransaction?.date ?? todayLocal(),
      cashTendered: originalTender, cashEnabled: Boolean(originalTender || receipt),
      tender: receipt ? { bills: String(receipt.bills), coins: String(receipt.coins), billsBack: String(receipt.billsBack) }
        : { ...emptyTender, bills: originalTender },
      splitEnabled: Boolean(portions.length),
      splitPortions: portions.map(p => ({ category: p.category, amount: String(p.original_amount ?? p.amount) })),
      multiWalletEnabled: Boolean(allocations.length),
      walletSplits: allocations.map(w => ({ wallet_id: w.wallet_id, amount: String(w.original_amount ?? w.amount) })),
      transferFeeEnabled: !!fee, transferFeeAmount: fee ? String(fee.original_amount ?? fee.amount) : '',
      showAdvanced: true, rate: editTransaction ? editTransaction.rate_idr_per_twd ?? '' : initial.rate,
      tagIds: getTransactionTags(owner, template.id).map(tag => tag.id),
    }
  }
  const [draft, setDraft] = useState(() => restore(defaultType))
  const { type, amount, date, description, category, walletId, transferWalletId, inputCurrency, showAdvanced,
    cashEnabled, cashTendered, tender, splitEnabled, splitPortions, multiWalletEnabled, walletSplits,
    transferFeeEnabled, transferFeeAmount, applyToRule, rate, tagIds } = draft
  const update = (changes: Partial<Draft>) => setDraft(prev => ({ ...prev, ...changes }))
  const setAmount = (amount: string) => update({ amount })
  const setDescription = (description: string) => update({ description })
  const setCategory = (category: string) => update({ category })
  const setDate = (date: string) => update({ date })
  const setSplitPortions = (next: SetStateAction<Draft['splitPortions']>) =>
    update({ splitPortions: typeof next === 'function' ? next(splitPortions) : next })
  const setWalletSplits = (next: SetStateAction<Draft['walletSplits']>) =>
    update({ walletSplits: typeof next === 'function' ? next(walletSplits) : next })
  const setTransferFeeAmount = (transferFeeAmount: string) => update({ transferFeeAmount })

  const draftKey = keyFor(type)
  const cleared = useRef(false)
  useEffect(() => {
    if (cleared.current) { cleared.current = false; return }
    if (!draft.amount && !draft.description && !draft.category && !draft.transferFeeAmount && !draft.cashTendered && !draft.tender.bills && !draft.walletId) return
    try { sessionStorage.setItem(draftKey, JSON.stringify(draft)) }
    catch { toast.error('Draft storage unavailable. Keep this form open.') }
  }, [draft, draftKey])
  useEffect(() => {
    isNativeCameraAvailable().then(setNativeCameraAvailable).catch(() => setNativeCameraAvailable(false))
  }, [])

  const merchantSuggestion = useMemo(
    () => type === 'transfer' ? null : getMerchantSuggestion(description, transactions),
    [description, transactions, type]
  )
  const liveWalletBalances = useMemo(() => getWalletBalances(wallets, previous
    ? transactions.filter(tx => !previous.some(p => p.id === tx.id)) : transactions), [transactions, wallets, previous])
  const selectedWallet = wallets.find(w => w.id === walletId)
  const selectedTransferWallet = wallets.find(w => w.id === transferWalletId)
  const showCashAssistant = type === 'expense' && !multiWalletEnabled && selectedWallet?.type === 'cash' && selectedWallet.cash_role !== 'digital_cash'
  const showTransferFee = type === 'transfer' && (Boolean(editTransaction) || selectedWallet?.type === 'bank' || selectedTransferWallet?.type === 'bank')
  const cannotSaveTransfer = type === 'transfer' && (wallets.length < 2 || !walletId || !transferWalletId || walletId === transferWalletId)
  const price = parseNumberInput(amount, inputCurrency)
  const reset = () => {
    cleared.current = true
    sessionStorage.removeItem(draftKey)
    setDraft(blank(type))
  }

  const handleReceiptImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (!isAiConfigured()) {
      toast.error('Set up your AI API in Settings > AI Features to use receipt scanning')
      return
    }
    setScanning(true)
    try {
      const reader = new FileReader()
      const base64 = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve((reader.result as string).split(',')[1])
        reader.onerror = reject
        reader.readAsDataURL(file)
      })
      const result = await scanReceipt(base64, file.type)
      if (result.description) setDescription(result.description)
      if (result.amount) setAmount(result.amount)
      if (result.date) setDate(result.date)
      if (result.category) {
        const matched = categories.find(c => c.name.toLowerCase() === result.category.toLowerCase())
        if (matched) setCategory(matched.name)
      }
      toast.success('Receipt scanned - review and confirm')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Receipt scan failed')
    } finally {
      setScanning(false)
      if (receiptInputRef.current) receiptInputRef.current.value = ''
    }
  }

  const handleNativeCamera = async () => {
    if (!isAiConfigured()) {
      toast.error('Set up your AI API in Settings > AI Features to use receipt scanning')
      return
    }
    setScanning(true)
    try {
      const base64 = await takePhotoWithCamera()
      if (!base64) {
        toast.error('Failed to capture photo')
        return
      }
      const result = await scanReceipt(base64, 'image/jpeg')
      if (result.description) setDescription(result.description)
      if (result.amount) setAmount(result.amount)
      if (result.date) setDate(result.date)
      if (result.category) {
        const matched = categories.find(c => c.name.toLowerCase() === result.category.toLowerCase())
        if (matched) setCategory(matched.name)
      }
      toast.success('Receipt scanned - review and confirm')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Receipt scan failed')
    } finally {
      setScanning(false)
    }
  }

  const handleSave = async () => {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      const saved = await saveTransactionEntry({
        ...draft, owner, wallets, previous, originalTender, baseCurrency: money.baseCurrency,
        cannotSaveTransfer, showCashAssistant,
        changeBillsWalletId: '', changeCoinsWalletId: '',
        toBase: money.toBase,
        saveGroup: owner === 'guest' || import.meta.env.VITE_TRAVEL_WRITES === 'true' ? saveGroup.mutateAsync : undefined,
        addTransaction: addTransaction.mutateAsync,
        updateTransaction: updateTransaction.mutateAsync,
        deleteTransaction: deleteTransaction.mutateAsync,
        editId: editTransaction?.id,
        editPreserve: editTransaction ? {
          recurring_rule_id: editTransaction.recurring_rule_id ?? null,
          recurring_due_date: editTransaction.recurring_due_date ?? null,
        } : undefined,
        editRuleId: applyToRule && editTransaction?.recurring_rule_id ? editTransaction.recurring_rule_id : undefined,
        updateRule: applyToRule ? updateRule.mutateAsync : undefined,
        onDone: id => {
          try {
            sessionStorage.removeItem(draftKey)
            const current = getTransactionTags(owner, id)
            const removed = current.filter(tag => !tagIds.includes(tag.id))
            if (removed.some(tag => !removeTagFromTransaction(owner, id, tag.id)) ||
              tagIds.some(tagId => !addTagToTransaction(owner, id, tagId))) toast.error('Payment saved. Check your tags.')
          } catch { toast.error('Payment saved. Check tags and clear the draft.') }
          onDone()
        },
      })
      if (!saved) update({ showAdvanced: true })
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const changeType = (t: EntryType) => {
    if (type === t) return
    if (!template) {
      const next = restore(t)
      setDraft(next)
    } else {
      update({ type: t, category: '', cashEnabled: false, splitEnabled: false, multiWalletEnabled: false, transferFeeEnabled: false })
    }
  }

  const changeWallet = (id: string) => {
    if (id === walletId) return
    const currency = wallets.find(w => w.id === id)?.currency
    if (!currency) return
    const changingUnits = currency !== inputCurrency
    if (changingUnits && amount) toast.info('Currency changed. Enter the amount in ' + currency + '.')
    update({
      walletId: id, inputCurrency: currency, cashEnabled: false, cashTendered: '', tender: emptyTender,
      multiWalletEnabled: false, walletSplits: [],
      ...(changingUnits && { amount: '', splitPortions: [], splitEnabled: false, transferFeeAmount: '', transferFeeEnabled: false }),
    })
  }

  const title = editTransaction
    ? 'Edit transaction'
    : type === 'transfer' ? 'Transfer money'
      : type === 'income' ? 'Add income'
      : cashEnabled ? 'Cash payment'
      : 'Add expense'

  const typeToggle = (compact: boolean) => (
    <div className={compact ? 'inline-flex rounded-full border border-border bg-secondary p-1' : 'mx-auto mb-3 inline-flex rounded-full border border-border bg-secondary p-1'}>
      {(['expense', 'income', 'transfer'] as const).map(t => (
        <button
          key={t}
          type="button"
          aria-label={t[0].toUpperCase() + t.slice(1)}
          aria-pressed={t === type}
          onClick={() => changeType(t)}
          className={`rounded-full ${compact ? 'px-4 py-1.5 text-sm' : 'px-5 py-2 text-sm'} font-extrabold capitalize transition-colors ${
            type === t ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          {t}
        </button>
      ))}
    </div>
  )

  const openPicker = (kind: PickerKind) => {
    setPicker(kind)
    setPickerSearch('')
  }

  const pickerButton = (label: string, value: string) => (
    <button
      type="button"
      aria-label={label}
      onClick={() => openPicker(label.includes('category') ? 'category' : 'wallet')}
      className="flex h-12 w-full items-center justify-between rounded-xl border border-input bg-secondary px-3 text-left text-sm font-bold text-foreground transition-colors hover:border-primary/40"
    >
      <span className={value ? 'text-foreground' : 'text-muted-foreground'}>
        {value || (label.includes('category') ? 'Select category' : 'Select wallet')}
      </span>
      <ChevronDown className="h-4 w-4 text-muted-foreground" />
    </button>
  )

  const walletPickerButton = (label: string, value: string, kind: PickerKind) => (
    <button
      type="button"
      aria-label={label}
      onClick={() => openPicker(kind)}
      className="flex h-12 w-full items-center justify-between rounded-xl border border-input bg-secondary px-3 text-left text-sm font-bold text-foreground transition-colors hover:border-primary/40"
    >
      <span className={value ? 'text-foreground' : 'text-muted-foreground'}>{value || 'Select wallet'}</span>
      <ChevronDown className="h-4 w-4 text-muted-foreground" />
    </button>
  )

  const pickerPanel = () => {
    if (!picker) return null
    const isCategory = picker === 'category'
    const title = isCategory
      ? 'Choose category'
      : picker === 'fromWallet'
      ? 'Choose from wallet'
      : picker === 'toWallet'
      ? 'Choose to wallet'
      : 'Choose wallet'
    const categoryOptions = type === 'income'
      ? INCOME_CATEGORIES.map(c => ({ key: c, label: c, value: c, meta: '' }))
      : categories.map(c => ({ key: c.id, label: `${c.icon ? `${c.icon} ` : ''}${c.name}`, value: c.name, meta: c.yearly_allocated > 0 ? 'Budgeted' : '' }))
    const rank = (id: string) => recent.ids.includes(id) ? recent.ids.indexOf(id) : 3
    const walletOptions = [...wallets].sort((a, b) => rank(a.id) - rank(b.id)).map(w => ({ key: w.id, label: w.name, value: w.id, meta: w.currency + ' · ' + w.type.replace('_', ' ') }))
    const options = (isCategory ? categoryOptions : walletOptions).filter(option =>
      option.label.toLowerCase().includes(pickerSearch.trim().toLowerCase())
    )

    return (
      <div className="fixed inset-0 z-50 flex items-end justify-center bg-background/60 p-0 backdrop-blur-sm lg:items-center lg:p-6" onClick={() => setPicker(null)}>
        <div
          role="dialog"
          aria-label={title}
          className="max-h-[calc(100dvh-7.5rem)] w-full rounded-t-3xl border border-border bg-background px-4 pb-safe-6 pt-4 shadow-2xl lg:max-h-[min(42rem,calc(100dvh-4rem))] lg:max-w-xl lg:rounded-[1.6rem] lg:bg-card lg:p-5"
          onClick={e => e.stopPropagation()}
        >
          <div className="mx-auto mb-3 h-1 w-12 rounded-full bg-muted lg:hidden" />
          <div className="mb-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-base font-extrabold text-foreground">{title}</p>
              <p className="mt-1 text-xs font-medium text-muted-foreground">Search or pick from your saved {isCategory ? 'categories' : 'wallets'}.</p>
            </div>
            <button type="button" className="rounded-full bg-secondary px-4 py-2 text-sm font-bold text-muted-foreground transition-colors hover:text-foreground" onClick={() => setPicker(null)}>Close</button>
          </div>
          <Input
            aria-label={`Search ${isCategory ? 'categories' : 'wallets'}`}
            className="mb-4 h-12 rounded-2xl bg-secondary/80 px-4"
            value={pickerSearch}
            onChange={e => setPickerSearch(e.target.value)}
            placeholder="Search"
          />
          <div className="grid max-h-[52dvh] gap-2 overflow-y-auto pb-2 pr-1 lg:max-h-[26rem]">
            {options.map(option => (
              <button
                key={option.key}
                type="button"
                aria-label={option.label}
                onClick={() => {
                  if (picker === 'category') setCategory(option.value)
                  if (picker === 'wallet') changeWallet(option.value)
                  if (picker === 'fromWallet') changeWallet(option.value)
                  if (picker === 'toWallet') update({ transferWalletId: option.value })
                  setPicker(null)
                }}
                className="flex w-full items-center justify-between gap-3 rounded-2xl border border-border/70 bg-secondary/70 p-4 text-left transition-colors hover:border-primary/30 hover:bg-primary/5"
              >
                <span className="min-w-0 truncate font-bold text-foreground">{option.label}</span>
                {option.meta && <span className="shrink-0 rounded-full bg-background/80 px-2.5 py-1 text-xs font-bold capitalize text-muted-foreground">{option.meta}</span>}
              </button>
            ))}
            {options.length === 0 && (
              <div className="rounded-2xl border border-dashed border-border bg-secondary/50 p-4 text-sm font-bold text-muted-foreground">
                No matches
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }

  const categoryChips = () => {
    if (type === 'transfer') return null
    return (
      <div>
        <p className="mb-2 text-sm font-bold text-foreground">Category</p>
        {type === 'expense' && categories.length === 0 ? (
          <Link
            to="/budget"
            onClick={onNavigate}
            className="flex h-11 items-center justify-between rounded-md border border-primary/30 bg-primary/5 px-3 text-sm font-bold text-primary hover:bg-primary/10"
          >
            <span>No categories yet</span>
            <span>Set up now →</span>
          </Link>
        ) : (
          pickerButton('Choose category', category)
        )}
      </div>
    )
  }

  const walletSection = () => {
    if (type === 'transfer') {
      return wallets.length < 2 ? (
        <Link to="/settings" onClick={onNavigate} className="flex h-11 items-center justify-between rounded-md border border-primary/30 bg-primary/5 px-3 text-sm font-bold text-primary">
          <span>Add at least 2 wallets for transfer</span>
          <span>Settings →</span>
        </Link>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <div>
            <p className="mb-2 text-sm font-bold text-foreground">From</p>
            {walletPickerButton('Choose from wallet', wallets.find(w => w.id === walletId)?.name ?? '', 'fromWallet')}
          </div>
          <div>
            <p className="mb-2 text-sm font-bold text-foreground">To</p>
            {walletPickerButton('Choose to wallet', wallets.find(w => w.id === transferWalletId)?.name ?? '', 'toWallet')}
          </div>
        </div>
      )
    }
    return (
      <div>
        <p className="mb-2 text-sm font-bold text-foreground">Wallet</p>
        {wallets.length === 0 ? (
          <Link
            to="/settings"
            onClick={onNavigate}
            className="flex h-11 items-center justify-between rounded-md border border-primary/30 bg-primary/5 px-3 text-sm font-bold text-primary hover:bg-primary/10"
          >
            <span>No wallets yet</span>
            <span>Add one →</span>
          </Link>
        ) : pickerButton('Choose wallet', wallets.find(w => w.id === walletId)?.name ?? '')}
      </div>
    )
  }

  const saveBar = () => {
    const needsWallet = wallets.length === 0
    const needsCategory = type === 'expense' && categories.length === 0
    return (
      <div
        className={
          variant === 'page'
            ? 'fixed bottom-0 left-0 right-0 z-40 border-t border-border bg-background px-4 pt-3'
            : 'sticky bottom-0 -mx-5 bg-background px-5 pb-safe-4 pt-3'
        }
        style={variant === 'page' ? { paddingBottom: 'env(safe-area-inset-bottom, 12px)' } : undefined}
      >
        {needsWallet ? (
          <Link
            to="/settings"
            onClick={onNavigate}
            className="flex h-14 w-full items-center justify-center rounded-xl bg-primary/10 text-sm font-bold text-primary transition-colors hover:bg-primary/20"
          >
            Add a wallet to get started →
          </Link>
        ) : needsCategory ? (
          <Link
            to="/budget"
            onClick={onNavigate}
            className="flex h-14 w-full items-center justify-center rounded-xl bg-primary/10 text-sm font-bold text-primary transition-colors hover:bg-primary/20"
          >
            Add a budget category first →
          </Link>
        ) : (
          <>

            <Button
              className="h-14 w-full text-base font-extrabold"
              onClick={handleSave}
              disabled={
                addTransaction.isPending ||
                updateTransaction.isPending ||
                saving ||
                price <= 0 ||
                cannotSaveTransfer
              }
            >
              {addTransaction.isPending || updateTransaction.isPending ? 'Saving…' : editTransaction ? `Save ${type}` : variant === 'page' ? 'Save transaction' : `Add ${type}`}
            </Button>
          </>
        )}
      </div>
    )
  }

  const isRupiah = inputCurrency === 'IDR'
  const needsRate = isRupiah && money.baseCurrency === 'TWD'
  const reporting = editTransaction?.original_amount === price ? editTransaction.amount : idrToTwd(price, rate)
  const tags = getTags(owner)
  const sections = (
    <>
      <div className="flex justify-center">{typeToggle(true)}</div>
      <div className="rounded-2xl border border-border bg-card p-3">
        <div className="flex items-center justify-center gap-2">
          <span className="text-sm font-bold text-muted-foreground">{inputCurrency}</span>
          <MoneyField autoFocus={!template} value={amount} onChange={setAmount} currency={inputCurrency} ariaLabel="Amount"
            className="h-14 w-full max-w-56 border-0 bg-transparent text-center text-3xl font-extrabold shadow-none" />
        </div>
        {amount && !price && <p role="alert" className="text-center text-xs text-destructive">Enter a positive {isRupiah ? 'whole rupiah' : inputCurrency} amount</p>}
        {isRupiah && price > 0 && <p className="break-words text-center text-sm font-bold">Rp{price.toLocaleString('id-ID')}</p>}
        {needsRate && (
          <div className="mt-2 text-sm">
            {(!editTransaction || rate) && <label>IDR per NT$1
              <Input inputMode="decimal" value={rate} readOnly={!!editTransaction}
                onChange={e => update({ rate: e.target.value })} />
            </label>}
            <p>{reporting == null ? 'A fixed rate is required' : 'Reporting amount · NT$' + reporting.toFixed(2)}</p>
          </div>
        )}
      </div>
      {categoryChips()}
      {type === 'expense' && !picker && (
        <div className="flex flex-wrap gap-1">
          {recent.names.filter(name => categories.some(c => c.name === name)).map(name =>
            <button key={name} type="button" aria-pressed={category === name}
              className="rounded-full border px-3 py-2 text-xs font-bold aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              onClick={() => setCategory(name)}>{name}</button>)}
        </div>
      )}
      {walletSection()}
      {showCashAssistant && (
        <CashChangeAssistant {...{ cashEnabled, cashTendered, walletId, inputCurrency, amount, wallets, tender }}
          walletBalances={liveWalletBalances} setCashEnabled={v => update({ cashEnabled: v })}
          setCashTendered={v => update({ cashTendered: v })} setTender={v => update({ tender: v })} onClose={onNavigate} />
      )}
      <button type="button" aria-expanded={showAdvanced} onClick={() => update({ showAdvanced: !showAdvanced })}
        className="flex min-h-11 w-full items-center justify-center gap-1 text-sm font-bold">
        Details <ChevronDown className="h-4 w-4" />
      </button>
      {showAdvanced && <>
        <div className="flex items-end gap-2">
          <label className="flex-1 text-sm font-bold">Date
            <Input aria-label="Date" type="date" value={date} onChange={e => setDate(e.target.value)} />
          </label>
          {nativeCameraAvailable ? (
            <button
              type="button"
              aria-label="Capture receipt with camera"
              onClick={handleNativeCamera}
              disabled={scanning}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border bg-secondary text-muted-foreground transition-colors hover:text-primary disabled:opacity-50"
            >
              {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <CameraIcon className="h-4 w-4" />}
            </button>
          ) : (
            <button
              type="button"
              aria-label="Scan receipt"
              onClick={() => receiptInputRef.current?.click()}
              disabled={scanning}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border bg-secondary text-muted-foreground transition-colors hover:text-primary disabled:opacity-50"
            >
              {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanLine className="h-4 w-4" />}
            </button>
          )}
          <input
            ref={receiptInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={handleReceiptImage}
          />
        </div>


      {/* Description */}
      <div>
        <Label className="text-sm font-bold text-foreground">
          {type === 'transfer' ? 'Transfer note' : 'Merchant name'}
        </Label>
        <Input
          aria-label={type === 'transfer' ? 'Transfer note' : 'Description'}
          className="mt-2 bg-secondary"
          value={description}
          onChange={e => setDescription(e.target.value)}
          placeholder={type === 'transfer' ? 'Optional note' : 'Enter a merchant name (optional)'}
        />
        {merchantSuggestion && (
          <button
            type="button"
            className="mt-2 rounded-full border border-border bg-secondary px-3 py-1.5 text-xs font-bold text-primary"
            onClick={() => {
              setCategory(merchantSuggestion.category)
              if (merchantSuggestion.wallet_id) changeWallet(merchantSuggestion.wallet_id)
            }}
          >
            Use suggestion: {merchantSuggestion.category}
          </button>
        )}
      </div>

      {tags.length > 0 && <div className="flex flex-wrap gap-1">
        {tags.map(tag => <button type="button" key={tag.id} className="rounded-full border px-3 py-2 text-xs font-bold aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          aria-pressed={tagIds.includes(tag.id)} onClick={() => update({ tagIds: tagIds.includes(tag.id) ? tagIds.filter(id => id !== tag.id) : [...tagIds, tag.id] })}>{tag.name}</button>)}
      </div>}
      {/* —— Category splitting (expense only, advanced mode) —— */}
      {type === 'expense' && categories.length >= 2 && (
        <div className="rounded-[1.4rem] border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-2">
            <span>
              <span className="block text-sm font-extrabold text-foreground">Split across categories</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">Divide this expense into multiple budget categories</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={splitEnabled}
              aria-label="Split across categories"
              onClick={() => {
                const next = !splitEnabled
                update({ splitEnabled: next })
                if (next) {
                  // Initialize with 2 empty portions
                  setSplitPortions([
                    { category: categories[0]?.name ?? '', amount: '' },
                    { category: categories[1]?.name ?? categories[0]?.name ?? '', amount: '' },
                  ])
                } else { setSplitPortions([]) }
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${splitEnabled ? 'bg-primary' : 'bg-muted'}`}
            >
              <span className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${splitEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
          {splitEnabled && (
            <div className="mt-3 space-y-2">
              {splitPortions.map((p, i) => (
                <div key={i} className="flex items-center gap-2">
                  <select
                    aria-label={`Portion ${i + 1} category`}
                    className="h-10 flex-1 rounded-lg border border-input bg-secondary px-2 text-sm font-bold text-foreground outline-none"
                    value={p.category}
                    onChange={e => {
                      const next = [...splitPortions]
                      next[i] = { ...next[i], category: e.target.value }
                      setSplitPortions(next)
                    }}
                  >
                    {categories.map(c => <option key={c.id} value={c.name}>{c.icon ? `${c.icon} ${c.name}` : c.name}</option>)}
                  </select>
                  <MoneyField
                    value={p.amount}
                    onChange={v => {
                      const next = [...splitPortions]
                      next[i] = { ...next[i], amount: v }
                      setSplitPortions(next)
                    }}
                    currency={inputCurrency}
                    ariaLabel={`Portion ${i + 1} amount`}
                    className="h-10 w-28 rounded-lg bg-secondary text-sm font-extrabold"
                  />
                  <button
                    onClick={() => setSplitPortions(sp => sp.filter((_, j) => j !== i))}
                    disabled={splitPortions.length <= 2}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm text-muted-foreground hover:text-destructive disabled:opacity-30"
                    aria-label={`Remove portion ${i + 1}`}
                  >
                    −
                  </button>
                </div>
              ))}
              {(() => {
                const total = splitPortions.reduce((s, p) => s + parseNumberInput(p.amount, inputCurrency), 0)
                const mainAmount = parseNumberInput(amount, inputCurrency)
                const remaining = mainAmount - total
                return (
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      onClick={() => setSplitPortions(sp => [...sp, { category: categories[0]?.name ?? '', amount: '' }])}
                      className="text-xs font-bold text-primary hover:underline"
                    >
                      + Add portion
                    </button>
                    <span className={`text-xs font-bold ${remaining === 0 ? 'text-primary' : remaining > 0 ? 'text-muted-foreground' : 'text-destructive'}`}>
                      {remaining === 0 ? '✓ Fully allocated' : remaining > 0 ? `${money.format(remaining, inputCurrency)} remaining` : `${money.format(Math.abs(remaining), inputCurrency)} over`}
                    </span>
                  </div>
                )
              })()}
            </div>
          )}
        </div>
      )}

      {/* —— Multi-wallet payment (expense only, advanced mode, 2+ wallets) —— */}
      {type === 'expense' && wallets.length >= 2 && (
        <div className="rounded-[1.4rem] border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-2">
            <span>
              <span className="block text-sm font-extrabold text-foreground">Pay from multiple wallets</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">E.g. $100 from notes + $2 from coins for a $102 expense</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={multiWalletEnabled}
              aria-label="Pay from multiple wallets"
              onClick={() => {
                const next = !multiWalletEnabled
                update({ multiWalletEnabled: next, cashEnabled: false })
                if (next) {
                  const available = wallets.filter(w => w.currency === inputCurrency).sort((a, b) => Number(b.id === walletId) - Number(a.id === walletId))
                  setWalletSplits(available.slice(0, 2).map(w => ({ wallet_id: w.id, amount: '' })))
                } else { setWalletSplits([]) }
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${multiWalletEnabled ? 'bg-primary' : 'bg-muted'}`}
            >
              <span className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${multiWalletEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
          {multiWalletEnabled && (
            <div className="mt-3 space-y-2">
              {walletSplits.map((ws, i) => (
                <div key={i} className="flex items-center gap-2">
                  <select
                    aria-label={`Wallet ${i + 1}`}
                    className="h-10 flex-1 rounded-lg border border-input bg-secondary px-2 text-sm font-bold text-foreground outline-none"
                    value={ws.wallet_id}
                    onChange={e => {
                      const next = [...walletSplits]
                      next[i] = { ...next[i], wallet_id: e.target.value }
                      setWalletSplits(next)
                    }}
                  >
                    {wallets.filter(w => w.currency === inputCurrency).map(w => <option key={w.id} value={w.id}>{w.name}{w.cash_role === 'coins' ? ' → coins' : w.cash_role === 'notes' ? ' → notes' : ''}</option>)}
                  </select>
                  <MoneyField
                    value={ws.amount}
                    onChange={v => {
                      const next = [...walletSplits]
                      next[i] = { ...next[i], amount: v }
                      setWalletSplits(next)
                    }}
                    currency={inputCurrency}
                    ariaLabel={`Wallet ${i + 1} amount`}
                    className="h-10 w-28 rounded-lg bg-secondary text-sm font-extrabold"
                  />
                  <button
                    onClick={() => setWalletSplits(ws2 => ws2.filter((_, j) => j !== i))}
                    disabled={walletSplits.length <= 2}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm text-muted-foreground hover:text-destructive disabled:opacity-30"
                    aria-label={`Remove wallet ${i + 1}`}
                  >
                    −
                  </button>
                </div>
              ))}
              {(() => {
                const total = walletSplits.reduce((s, ws) => s + parseNumberInput(ws.amount, inputCurrency), 0)
                const mainAmount = parseNumberInput(amount, inputCurrency)
                const remaining = mainAmount - total
                return (
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      onClick={() => {
                        const unused = wallets.find(w => w.currency === inputCurrency && !walletSplits.find(ws => ws.wallet_id === w.id))
                        setWalletSplits(ws2 => [...ws2, { wallet_id: unused?.id ?? wallets[0].id, amount: '' }])
                      }}
                      className="text-xs font-bold text-primary hover:underline"
                    >
                      + Add wallet
                    </button>
                    <span className={`text-xs font-bold ${remaining === 0 ? 'text-primary' : remaining > 0 ? 'text-muted-foreground' : 'text-destructive'}`}>
                      {remaining === 0 ? '✓ Fully allocated' : remaining > 0 ? `${money.format(remaining, inputCurrency)} remaining` : `${money.format(Math.abs(remaining), inputCurrency)} over`}
                    </span>
                  </div>
                )
              })()}
            </div>
          )}
        </div>
      )}

      {/* —— Apply to recurring rule (edits of rule-generated payments) —— */}
      {editTransaction?.recurring_rule_id && (
        <div className="rounded-[1.4rem] border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-2">
            <span>
              <span className="block text-sm font-extrabold text-foreground">Apply to recurring rule</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">Update the rule so future due payments match this edit</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={applyToRule}
              aria-label="Apply to recurring rule"
              onClick={() => update({ applyToRule: !applyToRule })}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${applyToRule ? 'bg-primary' : 'bg-muted'}`}
            >
              <span className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${applyToRule ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
        </div>
      )}

      {/* —— Transfer fee —— */}
      {showTransferFee && (
        <div className="rounded-[1.4rem] border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-2">
            <span>
              <span className="block text-sm font-extrabold text-foreground">Transfer fee</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">Add the fee this transfer cost, tracked as its own expense</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={transferFeeEnabled}
              aria-label="Add transfer fee"
              onClick={() => {
                update({ transferFeeEnabled: !transferFeeEnabled })
                if (transferFeeEnabled) setTransferFeeAmount('')
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${transferFeeEnabled ? 'bg-primary' : 'bg-muted'}`}
            >
              <span className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${transferFeeEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
          {transferFeeEnabled && (
            <div className="mt-3">
              <MoneyField
                value={transferFeeAmount}
                onChange={setTransferFeeAmount}
                currency={inputCurrency}
                ariaLabel="Transfer fee amount"
                className="h-11 w-full rounded-lg bg-secondary text-sm font-extrabold"
              />
            </div>
          )}
        </div>
      )}

      </>}
    </>
  )
  return (
    <>
      <div className="mb-2 flex items-center justify-between gap-2 pr-6">
        {variant === 'page'
          ? <button type="button" aria-label="Go back" className="p-2" onClick={onBack}><ArrowLeft className="h-5 w-5" /></button>
          : <SheetHeader><SheetTitle>{title}</SheetTitle></SheetHeader>}
        {!template && <button type="button" onClick={reset} className="p-2 text-xs font-bold text-muted-foreground">Clear all</button>}
      </div>
      <div className={variant === 'page' ? 'space-y-2 pb-28' : 'space-y-2'}>
        {sections}
        {saveBar()}
        {pickerPanel()}
      </div>
    </>
  )
}
