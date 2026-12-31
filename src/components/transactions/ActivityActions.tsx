import { useRef, useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { useAddTransaction, useDeleteTransaction, useSaveGroup, useUpdateTransaction } from '@/lib/queries'
import { useMoney } from '@/lib/currency'
import { transactionsCsv } from '@/lib/activity'
import type { ActivityRow } from '@/lib/activityScope'
import type { Wallet } from '@/types'
import { todayLocal } from '@/lib/utils'
import { toast } from 'sonner'

function canGroup(owner: string) {
  return owner === 'guest' || import.meta.env.VITE_TRAVEL_WRITES === 'true'
}

export function groupLocked(owner: string, { tx, children }: ActivityRow) {
  return !!(tx.is_system_generated || tx.count_id ||
    (tx.linked_transaction_id && !children.some(c => c.id === tx.linked_transaction_id)) ||
    (!canGroup(owner) && children.length))
}

export function ActivityActions({ rows, owner, wallets, categories, selectAll, close, activeProfile }: {
  activeProfile: React.RefObject<boolean>
  rows: ActivityRow[]; wallets: Wallet[]; owner: string; close: () => void; selectAll?: () => void; categories?: string[]
}) {
  const saveGroup = useSaveGroup()
  const del = useDeleteTransaction()
  const add = useAddTransaction()
  const update = useUpdateTransaction()
  const money = useMoney()
  const [confirm, setConfirm] = useState(!selectAll)
  const [busy, setBusy] = useState(false)
  const [date, setDate] = useState('')
  const [category, setCategory] = useState('')
  const locked = rows.some(row => groupLocked(owner, row))
  const disabled = !rows.length || locked || busy
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  async function apply(action: 'delete' | 'category' | 'date') {
    if (disabled) return
    setBusy(true)
    setConfirm(false)
    const done: ActivityRow[] = []
    try {
      for (const row of rows) {
        if (!mounted.current) break
        const {tx, children} = row
        const changes = action === 'date' ? { date } : action === 'category' ? { category } : {}
        if (canGroup(owner)) {
          await saveGroup.mutateAsync({
            parent: { ...tx, ...changes }, children: action === 'date' ? children.map(t => ({ ...t, date })) : children,
            previous: [tx, ...children], remove: action === 'delete',
          })
        } else if (action === 'delete') await del.mutateAsync(tx.id)
        else await update.mutateAsync({ id: tx.id, ...changes })
        done.push(row)
      }
    } catch { toast.error('Could not update all selected payments. Check activity before retrying.') }
    finally { setBusy(false) }
    if (action === 'delete' && done.length) {
      toast.success(done.length + ' deleted', { action: { label: 'Undo', onClick: async () => {
        try {
          for (const { tx, children } of done) {
            if (!activeProfile.current) throw Error('Profile changed')
            if (canGroup(owner)) await saveGroup.mutateAsync({ parent: tx, children })
            else await add.mutateAsync(tx)
          }
          toast.success('Restored')
        } catch { toast.error('Restore failed. Check activity.') }
      } } })
    }
    close()
  }

  function exportCsv() {
    const csv = transactionsCsv(rows.flatMap(r => [r.tx, ...r.children]), wallets, money.baseCurrency)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([csv], { type:'text/csv;charset=utf-8' }))
    a.download = 'finpath-selected-' + todayLocal() + '.csv'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    close()
  }

  return <>
    {selectAll && <div className="flex flex-wrap items-center gap-2 py-2">
      <span>{rows.length} selected</span>
      <Button variant="secondary" onClick={selectAll}>Select all</Button>
      <Button variant="secondary" disabled={!rows.length} onClick={exportCsv}>Export CSV</Button>
      <Button variant="destructive" disabled={disabled} onClick={() => setConfirm(true)}>Delete</Button>
      <button onClick={close}>Cancel</button>
      {locked && <p>Linked or protected entries can only be exported here.</p>}
      <details><summary className="cursor-pointer py-3">Change date or category</summary>
        <label>New date<input type="date" value={date} onChange={e => setDate(e.target.value)}/></label>
        <Button disabled={disabled || !date} onClick={() => apply('date')}>Change date</Button>
        <label>New category<select value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">Choose category</option>{categories?.map(c => <option key={c}>{c}</option>)}
        </select></label>
        <Button disabled={disabled || !category || rows.some(r => r.tx.split_portions?.length || r.tx.type !== 'expense')} onClick={() => apply('category')}>Change category</Button>
      </details>
    </div>}
    <ConfirmDialog open={confirm} title={'Delete ' + (rows.length === 1 ? rows[0].tx.description : rows.length + ' transactions') + '?'}
      description="This includes all linked change and fees." onCancel={() => selectAll ? setConfirm(false) : close()} onConfirm={() => apply('delete')}/>
  </>
}
