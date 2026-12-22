import { ArrowClockwise, ArrowRight, Check, Copy, Play, Snowflake, Square } from '@phosphor-icons/react'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { PowerConfirmDialog, type ConfirmablePowerAction } from '@/components/power-confirm-dialog'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { LoadBar, ServerStatus } from '@/components/fleet'
import { api, type ApiInstance } from '@/lib/api'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'

type Action = ConfirmablePowerAction | 'start' | 'unfreeze'

const runningActions = [
  { action: 'restart', label: 'Restart', icon: ArrowClockwise },
  { action: 'stop', label: 'Stop', icon: Square },
  { action: 'freeze', label: 'Freeze', icon: Snowflake },
] as const

function Meter({ label, usage, allocation }: { label: string; usage: number | null; allocation: string }) {
  return (
    <div role="cell" className="col-span-2 min-w-0 @min-[960px]:col-span-1">
      <span className="text-xs font-medium text-fg-muted @min-[960px]:hidden">{label}</span>
      <div className="flex flex-wrap items-baseline justify-between gap-x-1 tabular-nums">
        <span className="text-[13px] font-medium">{usage === null ? '—' : `${Math.round(usage)}%`}</span>
        <span className="truncate text-[11px] text-fg-muted" title={allocation}>{allocation}</span>
      </div>
      <LoadBar value={usage} />
    </div>
  )
}

interface ServerTableProps {
  servers: ApiInstance[] | null
  allUsers?: boolean
  onRefresh: () => Promise<void>
}

export function ServerTable({ servers, allUsers = false, onRefresh }: ServerTableProps) {
  const { user } = useSession()
  const isAdmin = user?.isAdmin === true
  const initialLoad = servers === null
  const [actionLoading, setActionLoading] = useState<Record<string, boolean>>({})
  const [copiedIp, setCopiedIp] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<{ id: string; name: string; action: ConfirmablePowerAction } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  async function runAction(id: string, action: Action, force = false) {
    setActionLoading((prev) => ({ ...prev, [id]: true }))
    setActionError(null)
    try {
      const res = await api.instanceAction(id, action, force)
      if (res.ok) await onRefresh()
      else setActionError(res.error.message || `Failed to ${action} server.`)
    } finally {
      setActionLoading((prev) => ({ ...prev, [id]: false }))
    }
  }

  async function copyIp(srv: ApiInstance) {
    try {
      await navigator.clipboard.writeText(srv.ip4)
      setCopiedIp(srv.id)
      setTimeout(() => setCopiedIp((prev) => prev === srv.id ? null : prev), 2000)
    } catch {
      setActionError(`Could not copy ${srv.ip4}. Select the address and copy it manually.`)
    }
  }

  const columns = cn(
    'grid-cols-6 items-center gap-x-3 px-4 @min-[760px]:px-6 @min-[960px]:gap-x-4',
    allUsers
      ? '@min-[960px]:grid-cols-[minmax(0,2fr)_124px_minmax(0,1.3fr)_repeat(3,minmax(0,1fr))_134px_140px]'
      : '@min-[960px]:grid-cols-[minmax(0,2.2fr)_124px_repeat(3,minmax(0,1fr))_134px_140px]',
  )
  const row = `grid ${columns} gap-y-3 border-t border-border py-4 @min-[960px]:min-h-[70px] @min-[960px]:py-2`
  const headers = ['Server', 'Status', ...(allUsers ? ['Owner'] : []), 'CPU', 'RAM', 'Disk', 'Network', 'Actions']

  return (
    <>
      {actionError && <div className="px-4 py-2 sm:px-6"><Alert tone="danger">{actionError}</Alert></div>}
      {(initialLoad || servers.length > 0) && (
        <div role="table" aria-label="Servers" aria-busy={initialLoad}>
          <div role="row" className={cn(columns, 'hidden border-t border-border bg-surface-2 py-2.5 text-xs font-medium text-fg-muted @min-[960px]:sticky @min-[960px]:top-0 @min-[960px]:z-10 @min-[960px]:grid')}>
            {headers.map((label) => <span role="columnheader" key={label} className="last:text-right">{label}</span>)}
          </div>
          {initialLoad && Array.from({ length: 5 }, (_, i) => (
            <div key={i} aria-hidden className={cn(row, 'motion-safe:animate-pulse')}>
              {headers.map((label) => (
                <div key={label} className={cn('rounded-control bg-surface-2 @min-[960px]:col-span-1 @min-[960px]:h-7',
                  label === 'Server' ? 'col-span-3 h-10 @min-[430px]:col-span-4' : label === 'Status' ? 'col-span-3 h-6 @min-[430px]:col-span-2' :
                  label === 'Owner' ? 'col-span-6 h-5' : label === 'Network' || label === 'Actions' ? 'col-span-6 h-11 @min-[358px]:col-span-3' : 'col-span-2 h-12')} />
              ))}
            </div>
          ))}
          {servers?.map((srv) => {
            const running = srv.status === 'running'
            const frozen = srv.status === 'frozen'
            const awaiting = srv.status === 'awaiting_os'
            const busy = !!actionLoading[srv.id]
            const mine = !srv.owner || srv.owner.id === user?.id
            const detailTo = mine ? `/servers/${srv.id}` : `/admin/servers/${srv.id}`
            const platform = [srv.type.toUpperCase(), srv.os].filter(Boolean).join(' · ')
            const canCopy = !!srv.ip4 && srv.ip4 !== '—'
            const resume = frozen ? srv.suspended ? 'Unsuspend' : 'Unfreeze' : 'Start'
            return (
              <div key={srv.id} role="row" className={cn(row, 'hover:bg-surface-2/35 focus-within:bg-surface-2/35')}>
                <div role="cell" className="col-span-3 min-w-0 @min-[430px]:col-span-4 @min-[960px]:col-span-1">
                  <Link to={detailTo} title={srv.name} className="block text-sm leading-snug font-semibold tracking-tight hover:text-accent-text hover:underline">
                    {srv.name}
                  </Link>
                  <div className="mt-0.5 text-xs text-fg-muted">
                    {platform}{' '}
                    {srv.region && (
                      <span className="block @min-[520px]:inline">
                        <span className="hidden @min-[520px]:inline">·&nbsp;</span>{srv.region}
                      </span>
                    )}
                  </div>
                </div>
                <div role="cell" className="col-span-3 justify-self-end self-start @min-[430px]:col-span-2 @min-[960px]:col-span-1 @min-[960px]:justify-self-start @min-[960px]:self-center">
                  <ServerStatus status={srv.status} suspended={srv.suspended} />
                </div>
                {allUsers && (
                  <div role="cell" className="col-span-6 min-w-0 text-xs @min-[960px]:col-span-1">
                    <div className="truncate font-medium" title={srv.owner?.name}>
                      <span className="text-fg-muted @min-[960px]:hidden">Owner: </span>{mine ? 'You' : srv.owner?.name || '—'}
                    </div>
                    {!mine && <div className="truncate text-fg-muted" title={srv.owner.email}>{srv.owner.email}</div>}
                  </div>
                )}
                <Meter label="CPU" usage={running ? srv.cpuUsage : null} allocation={`${srv.cores} vCPU`} />
                <Meter label="RAM" usage={running ? srv.ramUsage : null} allocation={srv.memory} />
                <Meter label="Disk" usage={running ? srv.diskUsage : null} allocation={`${srv.diskGb} GB`} />
                <div role="cell" className="col-span-6 min-w-0 @min-[358px]:col-span-3 @min-[960px]:col-span-1">
                  {canCopy ? (
                    <button type="button" onClick={() => copyIp(srv)} title="Copy IPv4 address"
                      aria-label={`${copiedIp === srv.id ? 'Copied' : 'Copy'} IPv4 address ${srv.ip4}`}
                      className="flex min-h-7 max-w-full items-center gap-1.5 font-mono text-xs hover:text-accent-text">
                      {srv.ip4}
                      {copiedIp === srv.id ? <Check size={14} className="text-success" /> : <Copy size={13} className="text-fg-muted" />}
                    </button>
                  ) : <div className="text-xs text-fg-muted">No IPv4</div>}
                  {running && <div className="truncate text-xs text-fg-muted">{canCopy && 'NAT · '}{srv.uptime}</div>}
                </div>
                <div role="cell" className="col-span-6 flex justify-end gap-1 @min-[358px]:col-span-3 @min-[960px]:col-span-1">
                  {mine && !awaiting && (running ? runningActions.map(({ action, label, icon: Icon }) => (
                    <Button key={action} size="icon" variant="ghost" disabled={busy} title={label}
                      aria-label={`${label} ${srv.name}`}
                      className={cn('size-9 @min-[960px]:size-8', action === 'stop' && 'text-danger hover:bg-danger-surface hover:text-danger')}
                      onClick={(e) => {
                        if (e.shiftKey) void runAction(srv.id, action)
                        else setConfirm({ id: srv.id, name: srv.name, action })
                      }}>
                      <Icon size={16} weight={action === 'stop' ? 'fill' : 'regular'} className={busy && action === 'restart' ? 'motion-safe:animate-spin' : ''} aria-hidden />
                    </Button>
                  )) : !(frozen && srv.suspended && !isAdmin) && (
                    <Button size="icon" variant="ghost" disabled={busy} title={resume} aria-label={`${resume} ${srv.name}`}
                      className="size-9 text-success hover:text-success @min-[960px]:size-8"
                      onClick={() => runAction(srv.id, frozen ? 'unfreeze' : 'start')}>
                      {busy ? <ArrowClockwise size={16} className="motion-safe:animate-spin" aria-hidden /> : <Play size={16} weight="fill" aria-hidden />}
                    </Button>
                  ))}
                  <Button size="icon" variant="secondary" className="size-9 @min-[960px]:size-8" asChild>
                    <Link to={detailTo} aria-label={`Open ${srv.name} details`} title="Details">
                      <ArrowRight size={16} aria-hidden />
                    </Link>
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}
      {confirm && (
        <PowerConfirmDialog
          open
          action={confirm.action}
          serverName={confirm.name}
          working={!!actionLoading[confirm.id]}
          onConfirm={(force) => {
            setConfirm(null)
            void runAction(confirm.id, confirm.action, force)
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </>
  )
}
