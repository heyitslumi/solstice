import { ArrowClockwise, HardDrives, MagnifyingGlass, Plus, X } from '@phosphor-icons/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import { AppShell } from '@/components/app-shell'
import { ServerTable } from '@/components/server-table'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { api, type ApiInstance } from '@/lib/api'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'

type StatusFilter = 'all' | 'running' | 'stopped'

export function ServersPage() {
  const { user } = useSession()
  const isAdmin = user?.isAdmin === true
  const [showAll, setShowAll] = useState(false)
  const allUsers = isAdmin && showAll
  const [inventory, setInventory] = useState<{
    allUsers: boolean
    servers: ApiInstance[] | null
    error: string | null
  } | null>(null)
  const current = inventory?.allUsers === allUsers ? inventory : null
  const servers = current?.servers ?? null
  const error = current?.error ?? null
  const [refreshing, setRefreshing] = useState(false)
  const loading = !current || refreshing
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const requestId = useRef(0)
  const scope = useRef(allUsers)

  const loadServers = useCallback(async () => {
    const id = ++requestId.current
    const requestedScope = scope.current
    const res = await api.listInstances(requestedScope ? 'all' : undefined)
    if (id !== requestId.current) return
    if (res.ok) {
      setInventory({ allUsers: requestedScope, servers: res.data.instances, error: null })
    } else {
      setInventory((prev) => ({
        allUsers: requestedScope,
        servers: prev?.allUsers === requestedScope ? prev.servers : null,
        error: res.error.message || 'Failed to load servers.',
      }))
    }
    setRefreshing(false)
  }, [])

  const refreshServers = useCallback(() => {
    setRefreshing(true)
    return loadServers()
  }, [loadServers])

  useEffect(() => {
    scope.current = allUsers
    void loadServers()
    const timer = setInterval(refreshServers, 15000)
    return () => clearInterval(timer)
  }, [loadServers, refreshServers, allUsers])

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (servers ?? []).filter((srv) => !q ||
      [srv.name, srv.os, srv.ip4, srv.region, srv.owner?.email, srv.owner?.name]
        .some((value) => value?.toLowerCase().includes(q)))
  }, [servers, search])
  const filtered = matches.filter((srv) => statusFilter === 'all' || srv.status === statusFilter)
  const filters = [
    ['all', 'All', matches.length],
    ['running', 'Running', matches.filter((srv) => srv.status === 'running').length],
    ['stopped', 'Stopped', matches.filter((srv) => srv.status === 'stopped').length],
  ] as const
  const initialLoad = servers === null && !error

  return (
    <AppShell
      title="Servers"
      flush
      actions={
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={refreshServers} disabled={loading}
            title="Refresh servers" aria-label="Refresh servers" className="max-sm:w-9 max-sm:px-0">
            <ArrowClockwise size={16} className={loading ? 'motion-safe:animate-spin' : ''} aria-hidden />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
          {isAdmin && (
            <Button size="sm" asChild>
              <Link to="/servers/setup"><Plus size={15} aria-hidden />Create Server</Link>
            </Button>
          )}
        </div>
      }
    >
      <div className="@container flex min-h-full min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
        {error && servers !== null && (
          <div className="flex flex-col gap-2 px-4 pt-4 @min-[760px]:px-6">
            <Alert tone="danger">Showing the last available data. {error}</Alert>
          </div>
        )}
        <section className="flex min-h-0 flex-1 flex-col bg-surface" aria-label="Server inventory">
          <div className="flex flex-wrap items-center gap-2 px-4 py-3 @min-[760px]:gap-4 @min-[760px]:px-6">
            <div className="relative w-full @min-[760px]:max-w-md @min-[760px]:flex-1">
              <MagnifyingGlass size={16} className="absolute top-1/2 left-3 -translate-y-1/2 text-fg-muted" aria-hidden />
              <input
                type="text"
                aria-label="Search servers by name, OS, IP, region or owner"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, OS, IP or region"
                className="h-9 w-full rounded-control border border-field-border bg-field-bg pr-9 pl-9 text-[13px] placeholder:text-fg-subtle focus:outline-2 focus:outline-ring"
              />
              {search && (
                <Button variant="ghost" size="icon" title="Clear search" aria-label="Clear search"
                  onClick={() => setSearch('')} className="absolute top-0 right-0">
                  <X size={14} aria-hidden />
                </Button>
              )}
            </div>
            <div role="group" aria-label="Filter by status"
              className="flex w-full rounded-control bg-surface-2 p-0.5 @min-[760px]:w-auto">
              {filters.map(([id, label, count]) => (
                <Button key={id} variant="ghost" size="sm" aria-pressed={statusFilter === id}
                  onClick={() => setStatusFilter(id)}
                  className={cn('h-auto min-h-8 flex-auto flex-wrap gap-1 px-1 text-xs @min-[400px]:gap-2 @min-[400px]:px-3',
                    statusFilter === id && 'bg-surface text-fg shadow-xs hover:bg-surface')}>
                  {label}
                  <span className={cn('tabular-nums', statusFilter === id ? 'text-accent-text' : 'text-fg-muted')}>
                    {servers === null ? '—' : count}
                  </span>
                </Button>
              ))}
            </div>
            {isAdmin && (
              <label className="flex min-h-8 cursor-pointer items-center gap-2 text-xs font-medium text-fg-muted @min-[760px]:ml-auto">
                <Switch checked={allUsers} onCheckedChange={setShowAll} aria-label="Show other users' servers" />
                Show all users
              </label>
            )}
            <span role="status" className={cn('ml-auto text-xs text-fg-muted tabular-nums', servers && (search.trim() || statusFilter !== 'all') ? '@min-[760px]:sr-only @min-[1100px]:not-sr-only' : 'sr-only')}>
              {servers ? `${filtered.length} of ${servers.length} servers` : error ? 'Servers unavailable' : 'Loading servers'}
            </span>
          </div>

          <ServerTable servers={initialLoad ? null : filtered} allUsers={allUsers} onRefresh={refreshServers} />
          {!initialLoad && filtered.length === 0 && (
            <div className="flex flex-col items-center gap-2 border-t border-border px-6 py-16 text-center">
              {error && !servers ? (
                <>
                  <Alert tone="danger">{error}</Alert>
                  <Button size="sm" variant="secondary" onClick={refreshServers} disabled={loading}>Retry</Button>
                </>
              ) : (
                <>
                  <HardDrives size={24} className="text-fg-muted" aria-hidden />
                  <p className="text-sm font-semibold">{servers?.length ? 'No servers match' : 'No servers yet'}</p>
                  {servers?.length ? (
                    <Button size="sm" variant="secondary" onClick={() => { setSearch(''); setStatusFilter('all') }}>Clear filters</Button>
                  ) : (
                    <p className="text-[13px] text-fg-muted">
                      {isAdmin ? 'Use Create Server to provision a server.' : 'Contact an administrator to request a server.'}
                    </p>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </AppShell>
  )
}
