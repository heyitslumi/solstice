import {
  ArrowCounterClockwise,
  Camera,
  HardDrives,
  Trash,
  Warning,
} from '@phosphor-icons/react'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { FleetTable, LoadingRows, Refresh, Summary } from '@/components/fleet'
import { useInventory } from '@/lib/use-inventory'
import { AppShell } from '@/components/app-shell'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { api, type GlobalSnapshot } from '@/lib/api'

export function SnapshotsPage() {
  const { data, loadError, loading, refresh } = useInventory(api.listAllSnapshots)
  const snapshots = data?.snapshots ?? []
  const unreachable = data?.unreachable ?? []
  const [error, setError] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)
  const [serverFilter, setServerFilter] = useState('')
  const [workingKey, setWorkingKey] = useState<string | null>(null)

  function flashSuccess(msg: string) {
    setSuccessMsg(msg)
    setTimeout(() => setSuccessMsg(null), 4000)
  }

  async function handleRestore(snap: GlobalSnapshot) {
    setWorkingKey(`${snap.instanceId}:${snap.name}:restore`)
    setError(null)
    const res = await api.restoreSnapshot(snap.instanceId, snap.name)
    if (res.ok) {
      flashSuccess(`Restored snapshot "${snap.name}" on "${snap.instanceName}".`)
    } else {
      setError(res.error.message || 'Failed to restore snapshot.')
    }
    setWorkingKey(null)
  }

  async function handleDelete(snap: GlobalSnapshot) {
    setWorkingKey(`${snap.instanceId}:${snap.name}:delete`)
    setError(null)
    const res = await api.deleteSnapshot(snap.instanceId, snap.name)
    if (res.ok) {
      flashSuccess(`Deleted snapshot "${snap.name}" from "${snap.instanceName}".`)
      await refresh()
    } else {
      setError(res.error.message || 'Failed to delete snapshot.')
    }
    setWorkingKey(null)
  }

  const servers = Array.from(new Set(snapshots.map((s) => s.instanceName))).sort()
  const filter = servers.includes(serverFilter) ? serverFilter : ''
  const visible = filter ? snapshots.filter((s) => s.instanceName === filter) : snapshots

  return (
    <AppShell title="Snapshots" flush actions={<Refresh loading={loading} onClick={refresh} />}>
      <div className="@container flex flex-1 flex-col bg-surface [overflow-wrap:anywhere] [&>[role=alert]]:m-4">
        {loadError && <Alert tone="danger">{data && 'Showing the last available data. '}{loadError}</Alert>}
        {error && <Alert tone="danger">{error}</Alert>}
        {successMsg && <Alert tone="success">{successMsg}</Alert>}
        {unreachable.length > 0 && (
          <Alert tone="danger">
            Couldn&apos;t reach {unreachable.length === 1 ? 'this server' : 'these servers'}:{' '}
            {unreachable.join(', ')}. Their snapshots are not included.
          </Alert>
        )}

        <Summary loading={!data && loading} items={[
          { label: 'Snapshots', icon: Camera, value: data && snapshots.length },
          { label: 'Backed up', icon: HardDrives, value: data && servers.length },
          { label: 'Unreachable', icon: Warning, value: data && unreachable.length },
        ]} />
        <section>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-6">
            <h2 className="text-sm font-semibold">Saved snapshots</h2>
            {servers.length > 1 && (
                <select
                  value={filter}
                  onChange={(e) => setServerFilter(e.target.value)}
                  aria-label="Filter by server"
                  className="h-9 max-w-full rounded-control border border-field-border bg-field-bg px-2.5 text-[12px] text-fg focus:border-accent focus:outline-none"
                >
                  <option value="">All servers</option>
                  {servers.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              )}
          </div>
          {!data ? (
            loading ? <LoadingRows label="snapshots" /> : null
          ) : visible.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
              <Camera size={32} className="text-fg-muted/50" aria-hidden />
              <p className="text-[15px] font-semibold text-fg">No snapshots</p>
              <p className="max-w-sm text-[13px] text-fg-muted">
                {unreachable.length ? 'No snapshots found on reachable servers.' : 'Open a server to take your first snapshot.'}
              </p>
            </div>
          ) : (
            <div className="min-w-0">
              <FleetTable label="Saved snapshots">
                <thead>
                  <tr className="border-b border-border bg-surface-2 text-xs font-medium text-fg-muted">
                    <th className="px-5 py-3 font-medium">Server</th>
                    <th className="px-4 py-3 font-medium">Snapshot</th>
                    <th className="px-4 py-3 font-medium">Created</th>
                    <th className="w-60 px-5 py-3 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {visible.map((snap) => {
                    const key = `${snap.instanceId}:${snap.name}`
                    const busy = workingKey === `${key}:restore` || workingKey === `${key}:delete`
                    return (
                      <tr key={key} className="transition-colors hover:bg-surface-2/40">
                        <td className="px-5 py-3">
                          <Link
                            to={`/servers/${snap.instanceId}`}
                            className="text-sm font-semibold text-fg hover:text-accent-text hover:underline"
                          >
                            {snap.instanceName}
                          </Link>
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-mono text-[12px] font-semibold text-fg">
                            {snap.name}
                          </span>
                          {snap.stateful && (
                            <span className="ml-2 rounded-control border border-border bg-surface-2 px-1.5 py-0.5 text-[10px] uppercase text-fg-muted">
                              stateful
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-[12px] text-fg-muted">
                          {new Date(snap.createdAt).toLocaleString()}
                        </td>
                        <td className="px-5 py-3">
                          <div className="flex justify-end gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleRestore(snap)}
                              className="px-2 text-xs gap-1"
                            >
                              <ArrowCounterClockwise size={13} />
                              {workingKey === `${key}:restore` ? 'Restoring...' : 'Restore'}
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleDelete(snap)}
                              className="px-2 text-xs gap-1 text-danger hover:bg-danger-surface hover:text-danger"
                              aria-label={`Delete snapshot ${snap.name} on ${snap.instanceName}`}
                            >
                              <Trash size={13} />
                              {workingKey === `${key}:delete` ? 'Deleting...' : 'Delete'}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </FleetTable>
            </div>
          )}
        </section>

        {snapshots.length > 0 && <p className="border-t border-border px-4 py-3 text-xs text-fg-muted sm:px-6">Create new snapshots from the server’s Snapshots tab.</p>}
      </div>
    </AppShell>
  )
}
