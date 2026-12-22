import {
  ChartPieSlice,
  CheckCircle,
  Plug,
  HardDrives,
  Trash,
} from '@phosphor-icons/react'
import { useState } from 'react'

import { FleetTable, LoadingRows, Refresh, Summary } from '@/components/fleet'
import { useInventory } from '@/lib/use-inventory'
import { AppShell } from '@/components/app-shell'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { api, type PortForward } from '@/lib/api'

export function NetworkPage() {
  const { data, loadError, loading, refresh } = useInventory(api.listPortForwards)
  const instances = useInventory(api.listInstances)
  const servers = instances.data?.instances ?? []
  const forwards = data?.forwards ?? []
  const [error, setError] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)

  // Add form
  const [serverId, setServerId] = useState('')
  const [containerPort, setContainerPort] = useState('')
  const [protocol, setProtocol] = useState('tcp')
  const [description, setDescription] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault()
    if (!serverId || !containerPort) return
    setSubmitting(true)
    setError(null)
    const res = await api.createPortForward(serverId, {
      containerPort: Number(containerPort),
      protocol,
      description: description.trim(),
    })
    if (res.ok) {
      setSuccessMsg(
        `Forward created: ${res.data.host}:${res.data.hostPort} → ${res.data.containerPort}/${res.data.protocol}.`,
      )
      setServerId('')
      setContainerPort('')
      setDescription('')
      await refresh()
    } else {
      setError(res.error.message || 'Failed to create port forward.')
    }
    setSubmitting(false)
    setTimeout(() => setSuccessMsg(null), 4000)
  }

  async function handleRemove(fwd: PortForward) {
    setRemovingId(fwd.id)
    setError(null)
    const res = await api.deletePortForward(fwd.instanceId, fwd.id)
    if (res.ok) {
      setSuccessMsg(`Forward on port ${fwd.hostPort} removed.`)
      await refresh()
    } else {
      setError(res.error.message || 'Failed to remove port forward.')
    }
    setRemovingId(null)
    setTimeout(() => setSuccessMsg(null), 4000)
  }

  const quota = data?.quota
  const usedPercent = quota && quota.limit > 0 ? quota.used / quota.limit * 100 : null

  return (
    <AppShell title="Network" flush actions={<Refresh loading={loading || instances.loading} onClick={() => { void refresh(); void instances.refresh() }} />}>
      <div className="@container flex flex-1 flex-col bg-surface [overflow-wrap:anywhere] [&>[role=alert]]:m-4">
        {(loadError || instances.loadError) && (
          <Alert tone="danger">
            {loadError && instances.loadError ? 'Could not load servers or port forwards.' : loadError ? 'Could not load port forwards.' : 'Could not load servers.'}
            {' '}{loadError || instances.loadError}
            {loadError && data && ' Showing the last available data.'}
          </Alert>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
        {successMsg && <Alert tone="success">{successMsg}</Alert>}

        <Summary loading={!data && loading} items={[
          { label: 'Allocated ports', icon: ChartPieSlice, value: data?.range.allocated },
          { label: 'Used ports', icon: CheckCircle, value: data?.used },
          { label: 'Available ports', icon: Plug, value: data && Math.max(0, data.range.allocated - data.used) },
          { label: 'Your forwards', icon: HardDrives, value: quota && `${quota.used} / ${quota.limit}`, usage: usedPercent },
        ]} />
        {quota && <section className="border-b border-border px-4 py-4 sm:px-6">
          <h2 className="text-sm font-semibold">New port forward</h2>
          {quota.used >= quota.limit && (
            <p className="mt-3 rounded-control border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-600 dark:text-amber-400">
              You&apos;ve reached your forward limit ({quota.limit}). Remove one below or ask an
              admin to raise it.
            </p>
          )}

          {!instances.loading && !instances.loadError && !servers.length && (
            <p className="mt-2 text-sm text-fg-muted">You need a server to add a port forward.</p>
          )}
          <form onSubmit={handleAdd} className="mt-3 grid grid-cols-2 gap-3 @min-[900px]:grid-cols-[minmax(0,1.4fr)_110px_120px_minmax(0,1.4fr)_auto] @min-[900px]:items-end [&_input]:min-w-0 [&_select]:min-w-0">
            <div className="flex min-w-0 flex-col gap-1.5 max-sm:col-span-2">
              <label htmlFor="forward-server" className="text-xs font-medium text-fg-muted">Server</label>
              <select id="forward-server"
                value={serverId}
                onChange={(e) => setServerId(e.target.value)}
                required
                disabled={loading || instances.loading || !servers.length}
                className="h-10 rounded-control border border-field-border bg-field-bg px-3 text-[13px] text-fg focus:border-accent focus:outline-none"
              >
                <option value="">Choose a server</option>
                {servers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.status})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor="forward-port" className="text-xs font-medium text-fg-muted">Server port</label>
              <input id="forward-port"
                type="number"
                min={1}
                max={65535}
                required
                value={containerPort}
                onChange={(e) => setContainerPort(e.target.value)}
                placeholder="443"
                className="h-10 rounded-control border border-field-border bg-field-bg px-3 font-mono text-[13px] text-fg placeholder:text-fg-muted focus:border-accent focus:outline-none"
              />
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor="forward-protocol" className="text-xs font-medium text-fg-muted">Protocol</label>
              <select id="forward-protocol"
                value={protocol}
                onChange={(e) => setProtocol(e.target.value)}
                className="h-10 rounded-control border border-field-border bg-field-bg px-3 text-[13px] text-fg focus:border-accent focus:outline-none"
              >
                <option value="tcp">TCP</option>
                <option value="udp">UDP</option>
                <option value="both">TCP + UDP</option>
              </select>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5 max-sm:col-span-2">
              <label htmlFor="forward-description" className="text-xs font-medium text-fg-muted">Description (optional)</label>
              <input id="forward-description"
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Web server"
                maxLength={80}
                className="h-10 rounded-control border border-field-border bg-field-bg px-3 text-[13px] text-fg placeholder:text-fg-muted focus:border-accent focus:outline-none"
              />
            </div>

            <div className="col-span-2 flex justify-end @min-[900px]:col-span-1">
              <Button type="submit" variant="primary" disabled={submitting || loading || instances.loading || !!loadError || !!instances.loadError || !servers.length || quota.used >= quota.limit} className="h-10 w-full gap-1.5 text-[13px] sm:w-auto">
                <Plug size={15} />
                {submitting ? 'Creating...' : 'Add forward'}
              </Button>
            </div>
          </form>
        </section>}
        <section>
          <h2 className="border-b border-border px-4 py-3 text-sm font-semibold sm:px-6">Active port forwards</h2>
          {!data ? (
            loading ? <LoadingRows label="port forwards" /> : null
          ) : forwards.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
              <Plug size={32} className="text-fg-muted/50" aria-hidden />
              <p className="text-[15px] font-semibold text-fg">No port forwards</p>
              <p className="max-w-sm text-[13px] text-fg-muted">
                {servers.length ? 'Use the form above to expose your first service.' : 'Forwarding rules will appear here.'}
              </p>
            </div>
          ) : (
            <div className="min-w-0">
              <FleetTable label="Active port forwards">
                <thead>
                  <tr className="border-b border-border bg-surface-2 text-xs font-medium text-fg-muted">
                    <th className="px-5 py-3 font-medium">Server</th>
                    <th className="px-4 py-3 font-medium">Mapping</th>
                    <th className="w-28 px-4 py-3 font-medium">Protocol</th>
                    <th className="px-4 py-3 font-medium">Description</th>
                    <th className="w-36 px-5 py-3 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {forwards.map((fwd) => (
                    <tr key={fwd.id} className="transition-colors hover:bg-surface-2/40">
                      <td className="px-5 py-3 text-sm font-semibold text-fg">{fwd.instanceName}</td>
                      <td className="px-4 py-3 font-mono text-[12px] text-fg">
                        {data.host}:{fwd.hostPort} → :{fwd.containerPort}
                        {fwd.kind === 'ssh' && (
                          <span className="ml-2 rounded-control border border-border bg-surface-2 px-1.5 py-0.5 text-[10px] text-fg-muted">
                            SSH
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span className="rounded-control border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] uppercase text-fg-muted">
                          {fwd.protocol}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[12px] text-fg-muted">
                        {fwd.description || '—'}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={removingId === fwd.id}
                          onClick={() => void handleRemove(fwd)}
                          aria-label={`Remove forward on port ${fwd.hostPort}`}
                          className="px-2 text-xs gap-1 text-danger hover:bg-danger-surface hover:text-danger"
                        >
                          <Trash size={13} />
                          {removingId === fwd.id ? 'Removing...' : 'Remove'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </FleetTable>
            </div>
          )}
        </section>
      </div>
    </AppShell>
  )
}

