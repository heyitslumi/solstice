import { Cpu, Gauge, HardDrive, HardDrives, Users, Stack } from '@phosphor-icons/react'
import { useSearchParams } from 'react-router-dom'

import { AppShell } from '@/components/app-shell'
import { LoadBar, LoadingRows, Refresh, Summary } from '@/components/fleet'
import { useInventory } from '@/lib/use-inventory'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { api, type AdminStats } from '@/lib/api'
import { cn } from '@/lib/utils'

function uptime(seconds?: number) {
  if (seconds == null) return '—'
  return `${Math.floor(seconds / 86400)}d ${Math.floor(seconds % 86400 / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`
}

function HostDetails({ node, health }: { node: AdminStats['node']; health: boolean }) {
  const memory = node.hostMemory
  const daemon = node.incusOnline === undefined ? 'Unknown' : node.incusOnline ? 'Online' : 'Offline'
  const rows = health ? [
    ['Incus socket', node.socketPath, daemon],
    ['Hypervisor', node.driver, node.daemon],
    ['Database', node.databaseTarget, node.databaseVersion],
    ['Mail', node.mailTarget, node.mailTransport],
  ] : [
    ['Processor', node.cpuModel, node.os],
    ['Kernel', node.kernel, node.driver],
    ['Incus', node.socketPath, node.version],
    ['Database', node.databaseTarget, node.databaseVersion],
  ]
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-6">
        <h2 className="text-sm font-semibold">Host resources</h2>
        <span className={cn('inline-flex items-center gap-1.5 rounded-control px-2 py-1 text-xs font-medium',
          node.incusOnline === undefined ? 'bg-surface-2 text-fg-muted' : node.incusOnline ? 'bg-success-surface text-success' : 'bg-danger-surface text-danger')}>
          <span className="size-2 rounded-full bg-current" aria-hidden />Incus: {daemon}
        </span>
      </div>
      <dl className="grid gap-px border-b border-border bg-border sm:grid-cols-3">
        {[
          { label: 'Host memory', value: memory && `${(memory.usedMb / 1024).toFixed(1)} / ${(memory.totalMb / 1024).toFixed(1)} GiB`, usage: memory?.percent },
          { label: 'Load average · 1, 5, 15 min', value: node.loadAvg?.map(v => v.toFixed(2)).join('  /  ') },
          { label: 'Uptime', value: uptime(node.uptimeSeconds) },
        ].map(({ label, value, usage }) => (
          <div key={label} className="bg-surface px-4 py-3 sm:px-6">
            <dt className="text-xs text-fg-muted">{label}</dt>
            <dd className="mt-1 text-sm font-medium tabular-nums">
              {value ?? '—'}
              {usage != null && <><span className="ml-2 text-xs text-fg-muted">{usage}%</span><LoadBar value={usage} /></>}
            </dd>
          </div>
        ))}
      </dl>
      <h2 className="px-4 py-3 text-sm font-semibold sm:px-6">{health ? 'Service configuration' : 'System information'}</h2>
      <table className="w-full table-fixed border-b border-border text-left text-[13px] max-sm:block max-sm:[&_tbody]:block">
        <thead className="border-y border-border bg-surface-2 text-xs text-fg-muted max-sm:hidden">
          <tr>
            <th className="w-1/4 px-6 py-2.5 font-medium">{health ? 'Service' : 'Component'}</th>
            <th className="px-6 py-2.5 font-medium">{health ? 'Target' : 'Details'}</th>
            <th className="w-1/3 px-6 py-2.5 font-medium">Configuration</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map(([label, value, detail]) => (
            <tr key={label} className="hover:bg-surface-2/40 max-sm:grid max-sm:gap-1 max-sm:px-4 max-sm:py-3">
              <th scope="row" className="font-semibold sm:px-6 sm:py-4">{label}</th>
              <td className="font-mono text-xs sm:px-6">{value || '—'}</td>
              <td className="text-fg-muted sm:px-6">{detail || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

export function AdminPage() {
  const [params, setParams] = useSearchParams()
  const health = params.get('tab') === 'health'
  const { data, loadError, refresh, loading } = useInventory(api.adminStats, 10000)
  const totals = data?.totals
  return (
    <AppShell title="Admin" flush actions={<Refresh loading={loading} onClick={refresh} />}>
      <div className="flex flex-1 flex-col bg-surface [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-6">
          <div className="flex rounded-control bg-surface-2 p-0.5">
            {['Overview', 'System health'].map((title, index) => (
              <Button key={title} variant="ghost" size="sm" aria-pressed={health === !!index}
                onClick={() => setParams(index ? { tab: 'health' } : {})}
                className={cn('h-8 text-xs', health === !!index && 'bg-surface text-fg shadow-xs hover:bg-surface')}>
                {title}
              </Button>
            ))}
          </div>
          <span className="text-xs text-fg-muted">Updates every 10 seconds</span>
        </div>
        {loadError && <div className="p-4"><Alert tone="danger">{data && 'Showing the last available data. '}{loadError}</Alert></div>}
        {!health && <Summary loading={!data && loading} items={[
          { icon: Users, label: 'Users', value: totals?.users, detail: totals && `${totals.admins} admins` },
          { icon: HardDrives, label: 'Servers', value: totals?.instances },
          { icon: Stack, label: 'Nodes', value: totals?.nodes },
          { icon: Cpu, label: 'vCPUs allocated', value: totals?.cores },
          { icon: Gauge, label: 'RAM allocated', value: totals?.memory },
          { icon: HardDrive, label: 'Disk provisioned', value: totals && `${totals.diskGb} GB` },
        ]} />}
        {data ? <HostDetails node={data.node} health={health} /> : loading && <LoadingRows label="host resources" />}
      </div>
    </AppShell>
  )
}
