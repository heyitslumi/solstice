import { ArrowClockwise, ArrowRight, Cpu, Gauge, HardDrive, HardDrives } from '@phosphor-icons/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import { AppShell } from '@/components/app-shell'
import { ServerTable } from '@/components/server-table'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { api, type ApiActivity, type ApiInstance, type ApiNodeStats } from '@/lib/api'

function relativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime()
  if (Number.isNaN(diffMs)) return 'recently'
  const minutes = Math.floor(diffMs / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'yesterday'
  if (days < 30) return `${days}d ago`
  return new Date(iso).toLocaleDateString()
}

export function DashboardPage() {
  const [servers, setServers] = useState<ApiInstance[] | null>(null)
  const [resources, setResources] = useState<ApiNodeStats['resources'] | null>(null)
  const [activities, setActivities] = useState<ApiActivity[] | null>(null)
  const [errors, setErrors] = useState<string[] | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const requestId = useRef(0)
  const loading = errors === null

  const loadAll = useCallback(() => {
    const id = ++requestId.current
    return Promise.all([
      api.listInstances(), api.getInstanceStats(), api.listActivities({ limit: 5 }),
    ]).then(([instances, stats, activity]) => {
      if (id !== requestId.current) return
      const failed = []
      if (instances.ok) setServers(instances.data.instances)
      else failed.push('servers')
      if (stats.ok) setResources(stats.data.resources)
      else failed.push('resource totals')
      if (activity.ok) setActivities(activity.data.activities)
      else failed.push('recent activity')
      setErrors(failed)
      setRefreshing(false)
    })
  }, [])

  useEffect(() => {
    void loadAll()
    const timer = setInterval(loadAll, 15000)
    return () => clearInterval(timer)
  }, [loadAll])

  const summary = [
    { icon: HardDrives, label: 'Servers', value: servers?.length },
    { icon: Cpu, label: 'vCPUs allocated', value: servers?.reduce((total, s) => total + s.cores, 0) },
    { icon: Gauge, label: 'RAM allocated', value: resources?.totalMemory },
    { icon: HardDrive, label: 'Disk provisioned', value: resources && `${resources.totalDiskGb} GB` },
  ]
  const running = servers?.filter((s) => s.status === 'running').length
  const preview = servers?.slice(0, 5) ?? []
  const stale = (servers && errors?.includes('servers')) || (resources && errors?.includes('resource totals')) ||
    (activities && errors?.includes('recent activity'))

  return (
    <AppShell
      title="Overview"
      flush
      actions={
        <Button variant="secondary" size="sm" disabled={loading || refreshing}
          onClick={() => { setRefreshing(true); void loadAll() }}
          title="Refresh overview" aria-label="Refresh overview" className="max-sm:w-9 max-sm:px-0">
          <ArrowClockwise size={16} aria-hidden className={loading || refreshing ? 'motion-safe:animate-spin' : ''} />
          <span className="hidden sm:inline">Refresh</span>
        </Button>
      }
    >
      <div className="@container flex flex-1 flex-col bg-surface [overflow-wrap:anywhere]">
        {errors && errors.length > 0 && (
          <div className="px-4 pt-3 sm:px-6">
            <Alert tone="danger">
              {errors.length === 3 ? 'Could not load the overview.' : `Could not load ${errors.join(' and ')}.`}
              {stale ? ' Showing the last available data.' : ' Refresh to try again.'}
            </Alert>
          </div>
        )}
        <dl aria-label="Server totals" aria-busy={loading}
          className="grid grid-cols-2 gap-px border-b border-border bg-border md:grid-cols-4">
          {summary.map(({ icon: Icon, label, value }) => (
            <div key={label} className="bg-surface px-4 py-3 @min-[760px]:px-6">
              <dt className="flex items-center gap-2 text-xs font-medium text-fg-muted">
                <Icon size={16} aria-hidden />{label}
              </dt>
              <dd className="mt-1.5 flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight tabular-nums md:text-2xl">
                {loading ? <span className="h-7 w-20 rounded-control bg-surface-2 motion-safe:animate-pulse" /> : value ?? '—'}
                {label === 'Servers' && !!servers?.length && (
                  <span className={`rounded-control px-2 py-1 text-xs font-medium tracking-normal ${running ? 'bg-success-surface text-success' : 'bg-surface-2 text-fg-muted'}`}>
                    {running} running
                  </span>
                )}
              </dd>
            </div>
          ))}
        </dl>

        <section id="servers" aria-labelledby="servers-title">
          <div className="flex items-center justify-between px-4 py-1 @min-[760px]:px-6">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <h2 id="servers-title" className="text-sm font-semibold">My servers</h2>
              {servers && servers.length > preview.length && (
                <span className="text-xs text-fg-muted tabular-nums">Showing {preview.length} of {servers.length}</span>
              )}
            </div>
            <Link to="/servers" className="flex min-h-9 items-center gap-1 text-[13px] font-medium text-accent-text hover:underline">
              View all <ArrowRight size={14} aria-hidden />
            </Link>
          </div>
          <ServerTable servers={loading ? null : preview} onRefresh={loadAll} />
          {!loading && !servers?.length && (
            <p className="border-t border-border px-4 py-8 text-center text-sm text-fg-muted">
              {servers ? 'No servers have been assigned to your account yet.' : 'Server list unavailable.'}
            </p>
          )}
        </section>

        <section aria-labelledby="activity-title" className="border-t border-border">
          <div className="flex items-center justify-between px-4 py-1 @min-[760px]:px-6">
            <h2 id="activity-title" className="text-sm font-semibold">Recent activity</h2>
            <Link to="/account" className="flex min-h-9 items-center gap-1 text-[13px] font-medium text-accent-text hover:underline">
              Account <ArrowRight size={14} aria-hidden />
            </Link>
          </div>
          <ul aria-busy={loading} className="text-[13px]">
            {loading && Array.from({ length: 5 }, (_, i) => (
              <li key={i} aria-hidden className="border-t border-border px-4 py-3 @min-[760px]:px-6">
                <div className="h-4 w-1/2 rounded-control bg-surface-2 motion-safe:animate-pulse" />
              </li>
            ))}
            {activities?.slice(0, 5).map((activity) => (
              <li key={activity.id} className="flex items-baseline justify-between gap-3 border-t border-border px-4 py-2.5 @min-[760px]:px-6">
                <div className="flex min-w-0 flex-col gap-x-4 md:flex-row">
                  <span className="font-medium md:w-48 md:shrink-0">{activity.action}</span>
                  <span className="text-fg-muted">{activity.details}</span>
                </div>
                <time dateTime={activity.createdAt} title={new Date(activity.createdAt).toLocaleString()}
                  className="shrink-0 text-xs text-fg-muted tabular-nums">{relativeTime(activity.createdAt)}</time>
              </li>
            ))}
          </ul>
          {!loading && !activities?.length && (
            <p className="border-t border-border px-4 py-6 text-center text-[13px] text-fg-muted">
              {activities ? 'No recent activity.' : 'Recent activity unavailable.'}
            </p>
          )}
        </section>
      </div>
    </AppShell>
  )
}
