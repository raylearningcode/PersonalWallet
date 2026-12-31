import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { Transactions } from './Transactions'
import type { Transaction } from '@/types'

const d = new Date()
const thisMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const formatGroupHeading = (day: number) =>
  new Date(d.getFullYear(), d.getMonth(), day).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric',
  })

const renderTx = () => render(<MemoryRouter><Transactions /></MemoryRouter>)

const addTransaction = vi.fn()
const updateTransaction = vi.fn()
const deleteTransaction = vi.fn()
const addRecurringRule = vi.fn()
const updateRecurringRule = vi.fn()
const deleteRecurringRule = vi.fn()
const runDueRecurringRules = vi.fn()

const mockWallets = [
  { id: 'cash', name: 'Cash', type: 'cash' as const, balance: 999999, currency: 'TWD' },
  { id: 'card', name: 'Debit card', type: 'card' as const, balance: 999999, currency: 'TWD' },
]
const mockTransactions = [{
  id: 'tx-1',
  description: 'Old lunch',
  amount: 55000,
  original_amount: 100,
  original_currency: 'TWD',
  type: 'expense' as const,
  category: 'Food',
  wallet_id: 'cash',
  transfer_wallet_id: null,
  date: `${thisMonth}-01`,
  needs_review: false,
}, {
  id: 'tx-3',
  description: 'Bus',
  amount: 11000,
  original_amount: 20,
  original_currency: 'TWD',
  type: 'expense' as const,
  category: 'Transport',
  wallet_id: 'cash',
  transfer_wallet_id: null,
  date: `${thisMonth}-01`,
  needs_review: false,
}, {
  id: 'tx-2',
  description: 'Salary',
  amount: 2200000,
  original_amount: 4000,
  original_currency: 'TWD',
  type: 'income' as const,
  category: 'Wage',
  wallet_id: 'cash',
  transfer_wallet_id: null,
  date: `${thisMonth}-02`,
  needs_review: false,
}]

let txData: Transaction[] = mockTransactions

vi.mock('@/lib/queries', () => ({
  useTransactions: () => ({ data: txData }),
  useAuthSession: () => ({ data: {user:{id:'tester'}} }),
  useSaveGroup: () => ({ mutateAsync: vi.fn() }),
  useDeleteTransaction: () => ({ mutate: deleteTransaction, mutateAsync: deleteTransaction }),
  useGoals: () => ({ data: [] }),

  useMarkReviewed: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useAddTransaction: () => ({ mutateAsync: addTransaction, isPending: false }),
  useUpdateTransaction: () => ({ mutateAsync: updateTransaction, isPending: false }),
  useWallets: () => ({ data: mockWallets }),
  useAddWallet: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteWallet: () => ({ mutate: vi.fn(), isPending: false }),
  useRecurringRules: () => ({ data: [] }),
  useAddRecurringRule: () => ({ mutateAsync: addRecurringRule, isPending: false }),
  useUpdateRecurringRule: () => ({ mutate: updateRecurringRule, isPending: false }),
  useDeleteRecurringRule: () => ({ mutate: deleteRecurringRule, isPending: false }),
  useRunDueRecurringRules: () => ({ mutate: runDueRecurringRules, isPending: false }),
  useBudgetCategories: () => ({ data: [
    { id: 'food', name: 'Food', yearly_allocated: 1200000, budget_period: 'monthly', color: '#A9F5C7' },
    { id: 'transport', name: 'Transport', yearly_allocated: 400000, budget_period: 'monthly', color: '#93C5FD' },
  ] }),
  useAppSettings: () => ({ data: undefined }),
}))

vi.mock('@/lib/currency', () => ({
  CURRENCIES: ['USD', 'IDR', 'TWD', 'EUR', 'JPY'],
  useMoney: () => ({
    baseCurrency: 'IDR',
    displayCurrency: 'TWD',
    toBase: (amount: number, currency: string) => currency === 'TWD' ? amount * 550 : amount,
    format: (amount: number, currency: string) => `${currency} ${new Intl.NumberFormat('en-US').format(amount)}`,
    formatBase: (amount: number) => `Rp ${new Intl.NumberFormat('en-US').format(amount)}`,
    formatDisplay: (amount: number) => `NT$${new Intl.NumberFormat('en-US').format(Math.round(amount / 550))}`,
    formatRef: (amount: number) => `NT$${new Intl.NumberFormat('en-US').format(Math.round(amount / 550))}`,
    formatTx: (tx: { amount: number; original_amount?: number | null; original_currency?: string | null }) =>
      `Rp ${new Intl.NumberFormat('en-US').format(tx.original_currency === 'IDR' && tx.original_amount != null ? tx.original_amount : tx.amount)}`,
    approxBase: (amount: number) => `Rp ${new Intl.NumberFormat('en-US').format(amount)}`,
  }),
  formatCurrency: (amount: number) =>
    `Rp ${new Intl.NumberFormat('en-US').format(amount)}`,
  useExchangeRates: () => ({ data: {} }),
  txAmountColor: (amount: number, type: string) => amount === 0 ? 'text-foreground' : type === 'income' ? 'text-primary' : 'text-[#FF8388]',
  txAmountSign: (amount: number, type: string) => amount === 0 ? '' : type === 'income' ? '+' : type === 'transfer' ? '' : '-',
}))

describe('Transactions', () => {
  beforeEach(() => {
    txData = mockTransactions
    sessionStorage.clear()
    localStorage.clear()
    addTransaction.mockResolvedValue({id:'new'})
    addTransaction.mockClear()
    updateTransaction.mockClear()
    deleteTransaction.mockClear()
    addRecurringRule.mockClear()
    updateRecurringRule.mockClear()
    deleteRecurringRule.mockClear()
    runDueRecurringRules.mockClear()
  })

  it('adds a transaction from the input form', async () => {
    renderTx()

    fireEvent.click(screen.getByRole('button', { name: 'New transaction' }))
    fireEvent.click(screen.getByRole('button', {name:/Details/}))
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Lunch' } })
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '120000' } })
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-05-10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cash' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose category' }))
    fireEvent.click(screen.getByRole('button', { name: 'Food' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add expense' }))

    await waitFor(() => expect(addTransaction).toHaveBeenCalledWith(expect.objectContaining({
      description: 'Lunch',
      amount: 66000000,
      original_amount: 120000,
      original_currency: 'TWD',
      category: 'Food',
      wallet_id: 'cash',
      transfer_wallet_id: null,
      date: '2026-05-10',
      type: 'expense',
      needs_review: false,
    })))
  })

  it('edits an existing transaction from history', () => {
    renderTx()

    fireEvent.click(screen.getByRole('button', { name: 'Edit Old lunch' }))
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Updated lunch' } })
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '200' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save expense' }))

    expect(updateTransaction).toHaveBeenCalledWith(expect.objectContaining({
      id: 'tx-1',
      description: 'Updated lunch',
      amount: 110000,
      original_amount: 200,
      original_currency: 'TWD',
      category: 'Food',
      wallet_id: 'cash',
      transfer_wallet_id: null,
      date: `${thisMonth}-01`,
      type: 'expense',
    }))
  })

  it('adds a transfer between wallets', () => {
    renderTx()

    fireEvent.click(screen.getByRole('button', { name: 'New transaction' }))
    fireEvent.click(screen.getByRole('button', { name: 'Transfer' }))
    expect(screen.queryByText('Merchant name')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', {name:/Details/}))
    fireEvent.change(screen.getByLabelText('Transfer note'), { target: { value: 'Move to card' } })
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '300' } })
    fireEvent.click(screen.getByRole('button', { name: 'Choose from wallet' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cash' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose to wallet' }))
    fireEvent.click(screen.getByRole('button', { name: 'Debit card' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add transfer' }))

    expect(addTransaction).toHaveBeenCalledWith(expect.objectContaining({
      description: 'Move to card',
      amount: 165000,
      type: 'transfer',
      category: 'Transfer',
      wallet_id: 'cash',
      transfer_wallet_id: 'card',
    }))
  })

  it('asks with an in-app dialog before deleting a transaction', () => {
    renderTx()

    fireEvent.click(screen.getByRole('button', { name: 'Delete Old lunch' }))

    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText('Delete Old lunch?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(deleteTransaction).toHaveBeenCalledWith('tx-1')
  })

  it('keeps category management out of the transaction form', () => {
    renderTx()

    expect(screen.queryByRole('button', { name: 'Add category option' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Transaction history' })).toBeInTheDocument()
  })

  it('groups history by date and shows note/category/price columns', () => {
    renderTx()

    expect(screen.getByRole('heading', { name: formatGroupHeading(2) })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: formatGroupHeading(1) })).toBeInTheDocument()
    expect(screen.getByText('Food · Cash')).toBeInTheDocument()
    expect(screen.getByText('−TWD 100')).toBeInTheDocument()
    expect(screen.getByText('IDR 55,000')).toBeInTheDocument()
  })

  it('uses income categories when adding income and keeps review out of filters', () => {
    renderTx()

    expect(screen.queryByRole('tab', { name: /recurring/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /needs review/i })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'New transaction' }))
    fireEvent.click(screen.getByRole('button', { name: 'Income' }))

    fireEvent.click(screen.getByRole('button', { name: 'Choose category' }))
    expect(screen.getByRole('button', { name: 'Wage' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Food' })).not.toBeInTheDocument()
  })

  it('filters history when an expense category is selected', () => {
    renderTx()

    fireEvent.click(screen.getByRole('button', {name:/Filters/}))
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Food' } })

    fireEvent.click(screen.getByRole('button', {name:'Show results'}))
    expect(screen.getByText('Matched spending IDR 55,000')).toBeInTheDocument()
    expect(screen.getByText('Old lunch')).toBeInTheDocument()
    expect(screen.queryByText('Bus')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Show all transactions/i })).toBeInTheDocument()
  })

  it('shows a Net flow stat alongside Money in and Money out', () => {
    renderTx()

    expect(screen.getByText('Money in IDR 2,200,000')).toBeInTheDocument()
    expect(screen.getByText('Money out IDR 66,000')).toBeInTheDocument()
    expect(screen.getByText('Net flow IDR 2,134,000')).toBeInTheDocument()
    expect(screen.getByText('Matched spending IDR 66,000')).toBeInTheDocument()
    expect(screen.getByText('3 transactions')).toBeInTheDocument()
  })

  it('offers a "Show all dates" escape hatch in the empty state when a date filter is active', () => {
    txData = []
    renderTx()

    expect(screen.getByText('No transactions in this period')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show all dates' }))
    expect(screen.getByText('No transactions yet')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show all dates' })).not.toBeInTheDocument()
  })

  it('offers every category in the filter rail select', () => {
    renderTx()

    fireEvent.click(screen.getByRole('button', {name:/Filters/}))
    const select = screen.getByLabelText('Category')
    expect(select).toHaveValue('')
    expect(within(select as HTMLElement).getByRole('option', { name: /^Food$/ })).toBeInTheDocument()
    expect(within(select as HTMLElement).getByRole('option', { name: 'All categories' })).toBeInTheDocument()
  })

  it('uses sticky desktop controls and a centered add transaction dialog', () => {
    renderTx()

    const controls = screen.getByTestId('transactions-desktop-controls')
    expect(controls).toHaveClass('lg:sticky')
    expect(controls).toHaveClass('lg:top-3')
    expect(controls).toHaveClass('lg:z-40')

    const headerButton = screen.getByTestId('transactions-header-add')
    expect(headerButton).toHaveClass('lg:inline-flex')
    expect(headerButton).not.toHaveClass('lg:fixed')

    fireEvent.click(screen.getByRole('button', { name: 'New transaction' }))

    const dialog = screen.getByRole('dialog', { name: /add expense/i })
    expect(dialog).toHaveClass('lg:inset-auto')
    expect(dialog).toHaveClass('lg:top-1/2')
    expect(dialog).toHaveClass('lg:left-1/2')
    expect(dialog).toHaveClass('lg:max-w-2xl')
    expect(dialog).toHaveClass('lg:rounded-[1.6rem]')
  })

  it('keeps the desktop header action interactive after the mobile scroll-hide state is applied', () => {
    renderTx()

    const controls = screen.getByTestId('transactions-desktop-controls')
    const fullHeader = controls.querySelector('[data-testid="page-header-full"]')
    expect(fullHeader).toHaveClass('lg:pointer-events-auto')
    expect(fullHeader).toHaveClass('lg:translate-y-0')
  })

  it('shows category and wallet choices as soft padded option boxes', () => {
    renderTx()

    fireEvent.click(screen.getByRole('button', { name: 'New transaction' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }))

    const cashOption = screen.getByRole('button', { name: 'Cash' })
    expect(cashOption).toHaveClass('rounded-2xl')
    expect(cashOption).toHaveClass('bg-secondary/70')
    expect(cashOption).toHaveClass('p-4')
  })

  it('keeps a cross-month search through type changes, detail and repeat without posting', () => {
    txData = [{...mockTransactions[0], date:'2001-01-05'}]
    renderTx()
    expect(screen.queryByText('Old lunch')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Search activity'), {target:{value:'lunch'}})
    fireEvent.click(screen.getByText('Expenses'))
    expect(screen.getByLabelText('Search activity')).toHaveValue('lunch')
    fireEvent.click(screen.getByText('Old lunch'))
    fireEvent.click(screen.getByText('Repeat'))
    expect(screen.getByLabelText('Amount')).toHaveValue('100')
    expect(addTransaction).not.toHaveBeenCalled()
  })

  it('prevents a signed-in filtered delete from dropping a hidden linked posting', () => {
    txData = [mockTransactions[0], {...mockTransactions[1], type:'transfer', is_system_generated:true, linked_transaction_id:'tx-1'}]
    renderTx()
    fireEvent.click(screen.getByText('Expenses'))
    fireEvent.click(screen.getByText('Old lunch'))
    expect(screen.getByRole('button', {name:'Delete'})).toBeDisabled()
    expect(deleteTransaction).not.toHaveBeenCalled()
  })
})
