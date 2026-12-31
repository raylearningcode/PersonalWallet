import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Dashboard } from './Dashboard'

const DEFAULT_TXS = [
  { id: 'tx-1', description: 'Lunch', amount: 100000, original_amount: 100000, original_currency: 'IDR', type: 'expense', category: 'Food', date: '2026-05-20', needs_review: false },
  { id: 'tx-2', description: 'Course', amount: 200000, original_amount: 200000, original_currency: 'IDR', type: 'expense', category: 'Learning', date: '2026-05-21', needs_review: false },
]

const txState = vi.hoisted(() => ({ txs: [] as Record<string, unknown>[] }))

vi.mock('@/lib/queries', () => ({
  useAuthSession: () => ({ data: null }),
  useTransactions: () => ({ data: txState.txs }),
  useInvestmentConfig: () => ({ data: undefined }),
  useBudgetCategories: () => ({ data: [
    { id: 'food', name: 'Food', yearly_allocated: 1200000, budget_period: 'monthly', color: '#A9F5C7' },
    { id: 'learning', name: 'Learning', yearly_allocated: 500000, budget_period: 'monthly', color: '#93C5FD' },
  ] }),
  useAppSettings: () => ({ data: { user_name: '', email: '', currency: 'IDR', base_currency: 'IDR' } }),
  useWallets: () => ({ data: [{ id:'cash',name:'Bali',group_name:'Indonesia',currency:'IDR'}] }),
  useMarkReviewed: () => ({ mutateAsync: vi.fn() }),
  useRecurringRules: () => ({ data: [] }),
  useNetWorthSnapshots: () => ({ data: [] }),

  useSaveNetWorthSnapshot: () => ({ mutate: vi.fn(), isPending: false }),

  useGoals: () => ({ data: [] }),
  useAddTransaction: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAddWallet: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))

vi.mock('@/lib/currency', () => ({
  useMoney: () => ({
    baseCurrency: 'IDR', displayCurrency: 'IDR',
    formatBase: (amount: number) => `Rp ${new Intl.NumberFormat('en-US').format(amount)}`,
    formatDisplay: (amount: number) => `Rp ${new Intl.NumberFormat('en-US').format(amount)}`,
    formatRef: () => null,
    formatTx: (tx: any) => `Rp ${new Intl.NumberFormat('en-US').format(tx.original_currency === 'IDR' && tx.original_amount != null ? tx.original_amount : tx.amount)}`,
    approxBase: (amount: number) => `Rp ${new Intl.NumberFormat('en-US').format(amount)}`,
    toBase: (amount: number) => amount,
    format: (amount: number, currency: string) => `${currency} ${new Intl.NumberFormat('en-US').format(amount)}`,
    fromBase: (amount: number) => amount,
  }),
  txAmountColor: (amount: number, type: string) => amount === 0 ? 'text-foreground' : type === 'income' ? 'text-primary' : 'text-[#FF8388]',
  txAmountSign: (amount: number, type: string) => amount === 0 ? '' : type === 'income' ? '+' : type === 'transfer' ? '' : '-',
}))

vi.mock('@/lib/ai', () => ({
  isAiConfigured: () => false,
  getAiKey: () => null,
  getAiInsights: vi.fn(),
}))

describe('Dashboard', () => {
  beforeEach(() => {
    localStorage.clear()
    txState.txs = DEFAULT_TXS.map(t => ({...t, wallet_id:'cash', date:'2026-05-20'}))
  })

  const renderHome = () => render(<MemoryRouter initialEntries={['/?from=2026-05-01&to=2026-05-31']}><Dashboard /></MemoryRouter>)

  it('opens All wallets with one monthly summary and activity in place of charts', () => {
    renderHome()
    expect(screen.getByRole('button', {name: 'All wallets'})).toBeInTheDocument()
    expect(screen.getByText('Monthly spending')).toBeInTheDocument()
    expect(screen.getByText('IDR 300,000')).toBeInTheDocument()
    expect(screen.getByText('Lunch')).toBeInTheDocument()
    expect(screen.queryByText('Spending trend')).not.toBeInTheDocument()
  })

  it('changes group and returns to combined results through one selector', () => {
    renderHome()
    fireEvent.click(screen.getByText('All wallets'))
    fireEvent.click(screen.getByText('Taiwan'))
    expect(screen.getByText('No transactions in this period')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Taiwan'))
    fireEvent.click(screen.getByText('All wallets'))
    expect(screen.getByText('Course')).toBeInTheDocument()
  })

  it('masks period, day and transaction values across theme changes', () => {
    renderHome()
    fireEvent.click(screen.getByLabelText('Hide amounts'))
    fireEvent.click(screen.getByLabelText('Navy theme'))
    expect(screen.queryByText(/,000/)).not.toBeInTheDocument()
    expect(document.documentElement.dataset.theme).toBe('navy')
    fireEvent.click(screen.getByLabelText('Show amounts'))
    expect(screen.getByText('IDR 300,000 spent')).toBeInTheDocument()
  })

  it('loads more than five rows and calculates totals over every page', () => {
    txState.txs = Array.from({length:61}, (_,i) => ({...txState.txs[0],id:String(i)}))
    renderHome()
    expect(screen.getAllByText('Lunch')).toHaveLength(60)
    expect(screen.getByText('IDR 6,100,000')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Load more (1)'))
    expect(screen.getAllByText('Lunch')).toHaveLength(61)
  })
})
