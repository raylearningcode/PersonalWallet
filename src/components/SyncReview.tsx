import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { deviceSnapshot, resolveConflict, type Operation } from '@/lib/deviceLedger'
import { processSyncQueue } from '@/lib/syncQueue'

export function SyncReview({ owner }: { owner: string }) {
  const [ops, setOps] = useState<Operation[]>([])
  const [busy, setBusy] = useState(false)
  const qc = useQueryClient()
  useEffect(() => {
    let mounted = true
    const read = () => deviceSnapshot(owner).then(state => {
      if (mounted) setOps(state.pending)
    }).catch(() => toast.error('Could not open device storage'))
    void read()
    window.addEventListener('finpath-ledger-change', read)
    return () => { mounted = false; window.removeEventListener('finpath-ledger-change', read) }
  }, [owner])
  async function retry(op?: Operation, keepLocal = false) {
    setBusy(true)
    try {
      if (op) await resolveConflict(owner, op.id, keepLocal)
      await processSyncQueue(true)
      await qc.invalidateQueries({ queryKey:['transactions'] })
    } catch { toast.error('Could not confirm sync. Review the saved changes.') }
    finally { setBusy(false) }
  }
  if (!ops.length) return null
  return <section aria-label="Device changes" className="grid gap-2 rounded-xl border border-border p-3">
    <strong>{ops.length} saved on device · {navigator.onLine ? 'Waiting for confirmation' : 'Waiting for connection'}</strong>
    {ops.filter(op => op.conflict).map(op => <div key={op.id}>
      <p>Both versions changed. Review all linked rows before choosing.</p>
      <details><summary>On device</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify(ops.filter(x=>x.event===op.event).slice(-1)[0].records,null,2)}</pre></details>
      <details><summary>On server</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify(op.conflict,null,2)}</pre></details>
      <button disabled={busy} className="min-h-11 px-2" onClick={()=>retry(op,true)}>Keep device version</button>
      <button disabled={busy} className="min-h-11 px-2" onClick={()=>retry(op)}>Keep server version</button>
    </div>)}
    <button disabled={busy} className="min-h-11 font-bold" onClick={()=>retry()}>Retry device sync</button>
  </section>
}
