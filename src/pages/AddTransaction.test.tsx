import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AddTransaction } from './AddTransaction'

const mockWallets = [
  { id: 'cash', name: 'Cash', type: 'cash' as const, balance: 0, currency: 'IDR' },
  { id: 'card', name: 'Debit card', type: 'card' as const, balance: 0, currency: 'IDR' },
  { id: 'bank', name: 'Bank account', type: 'bank' as const, balance: 0, currency: 'IDR' },
]

const { mockAddTransactionMutate, mockToastError, mockToastSuccess } = vi.hoisted(() => ({
  mockAddTransactionMutate: vi.fn(),
  mockToastError: vi.fn(),
  mockToastSuccess: vi.fn(),
}))

vi.mock('@/lib/queries', () => ({
  useAuthSession: () => ({ data: null }),
  useSaveGroup: () => ({ mutateAsync: async ({ parent, children }: { parent: { id: string }, children: unknown[] }) => {
    await mockAddTransactionMutate(parent)
    for (const row of children) await mockAddTransactionMutate(row)
    return parent
  } }),
  useBudgetCategories: () => ({ data: [
    { id: 'food', name: 'Food', yearly_allocated: 1200000, budget_period: 'monthly', color: '#A9F5C7' },
  ] }),
  useWallets: () => ({ data: mockWallets }),
  useTransactions: () => ({ data: [] }),
  useAddTransaction: () => ({ mutateAsync: mockAddTransactionMutate, isPending: false }),
  useUpdateTransaction: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteTransaction: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAddRecurringRule: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useGoals: () => ({ data: [] }),
useRecurringRules: () => ({ data: [] }),

  useUpdateRecurringRule: () => ({ mutateAsync: vi.fn(), isPending: false }),


  useMarkReviewed: () => ({ mutateAsync: vi.fn(), isPending: false }),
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
  }),
}))

vi.mock('@/lib/ai', () => ({
  isAiConfigured: () => false,
  scanReceipt: vi.fn(),
}))

vi.mock('@/hooks/useIsDesktop', () => ({
  useIsDesktop: () => false,
}))

vi.mock('sonner', () => ({ toast: { success: mockToastSuccess, error: mockToastError } }))

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  mockAddTransactionMutate.mockClear()
  mockToastError.mockClear()
  mockToastSuccess.mockClear()
  mockAddTransactionMutate.mockResolvedValue({ id: 'tx1' })
  localStorage.clear()
})

function renderPage() {
  return render(
    <MemoryRouter>
      <AddTransaction />
    </MemoryRouter>
  )
}

describe('AddTransaction validation', () => {
  it('retains a failed draft across remounts and clears it deliberately', async () => {
    mockAddTransactionMutate.mockRejectedValueOnce(new Error('Storage full'))
    const view = renderPage()
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: 'Rp50.000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }))
    fireEvent.click(screen.getByRole('button', { name: 'Debit card' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose category' }))
    fireEvent.click(screen.getByRole('button', { name: 'Food' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save transaction' }))
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith('Storage full'))
    expect(mockToastSuccess).not.toHaveBeenCalled()
    view.unmount()
    renderPage()
    expect(screen.getByLabelText('Amount')).toHaveValue('Rp50.000')
    expect(screen.getByRole('button', { name: 'Choose wallet' })).toHaveTextContent('Debit card')
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(screen.getByLabelText('Amount')).toHaveValue('')
  })
  it('starts with empty category and wallet instead of reusing last choices', () => {
    localStorage.setItem('finpath_last_category', 'Food')
    localStorage.setItem('finpath_last_wallet', 'cash')

    renderPage()

    expect(screen.getByRole('button', { name: 'Choose category' })).toHaveTextContent('Select category')
    expect(screen.getByRole('button', { name: 'Choose wallet' })).toHaveTextContent('Select wallet')
  })

  it('opens picker panels for category and wallet choices', () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Choose category' }))
    expect(screen.getByRole('dialog', { name: 'Choose category' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Food' }))
    expect(screen.getByRole('button', { name: 'Choose category' })).toHaveTextContent('Food')

    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }))
    expect(screen.getByRole('dialog', { name: 'Choose wallet' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cash' }))
    expect(screen.getByRole('button', { name: 'Choose wallet' })).toHaveTextContent('Cash')
  })

  it('keeps split and multi-wallet controls in Details', () => {
    renderPage()

    expect(screen.queryByRole('switch', { name: 'Pay from multiple wallets' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(screen.getByRole('switch', { name: 'Pay from multiple wallets' })).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Split across categories' })).not.toBeInTheDocument()
  })

  it('blocks cash-mode saving when no tendered amount is given', () => {
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cash' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose category' }))
    fireEvent.click(screen.getByRole('button', { name: 'Food' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Enable cash change tracking' }))
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '100' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save transaction' }))

    expect(mockToastError).toHaveBeenCalledWith('Enter the cash amount given')
    expect(mockAddTransactionMutate).not.toHaveBeenCalled()
  })

  it('blocks saving when cash given is less than the expense amount', () => {
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cash' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose category' }))
    fireEvent.click(screen.getByRole('button', { name: 'Food' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Enable cash change tracking' }))
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '100' } })
    fireEvent.change(screen.getByLabelText('Cash given'), { target: { value: '50' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save transaction' }))

    expect(mockToastError).toHaveBeenCalledWith('Cash given must be at least the expense amount')
    expect(mockAddTransactionMutate).not.toHaveBeenCalled()
  })

  it('does not trap saves when ?cash=true but the wallet is not a cash wallet', async () => {
    render(
      <MemoryRouter initialEntries={['/?cash=true']}>
        <AddTransaction />
      </MemoryRouter>
    )

    // ?cash=true auto-picks the cash wallet and enables cash mode; switching
    // to a card wallet must keep cash disabled (no re-enable, no switch UI),
    // so the save is not blocked by the "Enter the cash amount given" check.
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }))
    fireEvent.click(screen.getByRole('button', { name: 'Debit card' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose category' }))
    fireEvent.click(screen.getByRole('button', { name: 'Food' }))
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '100' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save transaction' }))

    await waitFor(() => expect(mockAddTransactionMutate).toHaveBeenCalledTimes(1))
    expect(mockToastError).not.toHaveBeenCalledWith('Enter the cash amount given')
  })

  it('keeps IDR change in its own wallet and never routes to an unrelated card', async () => {
    renderPage()
    expect(screen.getByText('IDR')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cash' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose category' }))
    fireEvent.click(screen.getByRole('button', { name: 'Food' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Enable cash change tracking' }))
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '100' } })
    fireEvent.change(screen.getByLabelText('Cash given'), { target: { value: '200' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save transaction' }))

    await waitFor(() => expect(mockAddTransactionMutate).toHaveBeenCalledTimes(1))
    expect(mockAddTransactionMutate.mock.calls[0][0]).toMatchObject({
      type: 'expense', wallet_id: 'cash', amount: 100, cash_tendered: 200, transfer_wallet_id: null,
    })
    expect(mockToastSuccess.mock.calls[0][0]).toBe('Transaction added')
  })

  it('lets a new transfer include a transfer fee', async () => {
    render(
      <MemoryRouter initialEntries={['/?type=transfer']}>
        <AddTransaction />
      </MemoryRouter>
    )
    expect(screen.getByText('IDR')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '100000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Choose from wallet' }))
    fireEvent.click(screen.getByRole('button', { name: 'Bank account' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose to wallet' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cash' }))

    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(screen.getByRole('switch', { name: 'Add transfer fee' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('switch', { name: 'Add transfer fee' }))
    fireEvent.change(screen.getByLabelText('Transfer fee amount'), { target: { value: '2500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save transaction' }))

    await waitFor(() => expect(mockAddTransactionMutate).toHaveBeenCalledTimes(2))
    expect(mockAddTransactionMutate.mock.calls[0][0]).toMatchObject({
      type: 'transfer',
      category: 'Transfer',
      wallet_id: 'bank',
      transfer_wallet_id: 'cash',
      amount: 100000,
    })
    expect(mockAddTransactionMutate.mock.calls[1][0]).toMatchObject({
      description: 'Transfer fee',
      type: 'expense',
      category: 'Transfer Fee',
      wallet_id: 'bank',
      amount: 2500,
      linked_transaction_id: mockAddTransactionMutate.mock.calls[0][0].id,
      is_system_generated: true,
    })
  })
})
