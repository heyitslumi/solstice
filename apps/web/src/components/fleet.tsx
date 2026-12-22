import { ArrowClockwise, type Icon } from '@phosphor-icons/react'
import { type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { StatusDot } from '@/components/ui/live'
import type { ApiInstance } from '@/lib/api'
import { cn } from '@/lib/utils'

export function LoadBar({ value }: { value: number | null }) {
  return (
    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-border" aria-hidden>
      {value !== null && (
        <div className={cn('h-full rounded-full motion-safe:transition-[width] duration-200',
          value >= 85 ? 'bg-danger' : value >= 65 ? 'bg-amber-500' : 'bg-fg-muted')}
          style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
        />
      )}
    </div>
  )
}

export function ServerStatus({ status, suspended }: Pick<ApiInstance, 'status' | 'suspended'>) {
  const running = status === 'running'
  const frozen = status === 'frozen'
  const awaiting = status === 'awaiting_os'
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-control px-2 py-1 text-xs font-medium whitespace-nowrap',
      running ? 'bg-success-surface text-success' : frozen ? 'bg-sky-500/10 text-sky-800 dark:text-sky-300'
        : awaiting ? 'bg-accent/10 text-accent-text' : 'bg-surface-2 text-fg-muted')}>
      <StatusDot status={status} />
      {running ? 'Running' : frozen ? suspended ? 'Suspended' : 'Frozen' : awaiting ? 'Awaiting setup' : 'Stopped'}
    </span>
  )
}

export function Summary({ items, loading }: {
  items: { label: string; icon?: Icon; value: ReactNode; usage?: number | null; detail?: ReactNode }[]
  loading?: boolean
}) {
  return (
    <dl aria-busy={loading} className={cn('grid gap-px border-b border-border bg-border tabular-nums',
      items.length === 3 ? 'grid-cols-3' : items.length === 6 ? 'grid-cols-2 sm:grid-cols-3 xl:grid-cols-6' : 'grid-cols-2 md:grid-cols-4')}>
      {items.map(({ label, icon: Symbol, value, usage, detail }) => (
        <div key={label} className="flex min-w-0 flex-col bg-surface px-3 py-3 sm:px-6">
          <dt className="flex items-center gap-2 text-xs font-medium text-fg-muted">
            {Symbol && <Symbol size={16} className="hidden shrink-0 sm:block" aria-hidden />}{label}
          </dt>
          <dd className="pt-1.5">
            {loading ? <div className="h-7 w-2/3 rounded-control bg-surface-2 motion-safe:animate-pulse" /> : (
              <>
                <div className="text-lg font-semibold tracking-tight md:text-2xl">{value ?? '—'}</div>
                {usage !== undefined && <LoadBar value={usage} />}
                {detail && <div className="mt-1.5 text-xs text-fg-muted">{detail}</div>}
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function Refresh({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <Button variant="secondary" size="sm" onClick={onClick} disabled={loading} title="Refresh" aria-label="Refresh" className="max-sm:w-9 max-sm:px-0">
      <ArrowClockwise size={16} className={loading ? 'motion-safe:animate-spin' : ''} aria-hidden />
      <span className="hidden sm:inline">Refresh</span>
    </Button>
  )
}

export function LoadingRows({ label }: { label: string }) {
  return (
    <div role="status" className="divide-y divide-border motion-safe:animate-pulse">
      <span className="sr-only">Loading {label}</span>
      {[1, 2, 3].map((n) => (
        <div key={n} className="flex justify-between gap-4 px-4 py-5 sm:px-6">
          <div className="h-4 w-1/3 rounded-control bg-surface-2" />
          <div className="h-4 w-1/4 rounded-control bg-surface-2" />
        </div>
      ))}
    </div>
  )
}

export function FleetTable({ children, label }: { children: ReactNode; label: string }) {
  return (
    <table aria-label={label} className={cn(
      'w-full table-fixed text-left text-[13px]',
      'md:[&_:is(td,th):first-child]:pl-6 md:[&_:is(td,th):last-child]:pr-6',
      'max-md:block max-md:[&_tbody]:block max-md:[&_thead]:hidden',
      'max-md:[&_tr]:grid max-md:[&_tr]:gap-1 max-md:[&_tr]:px-4 max-md:[&_tr]:py-3',
      'max-md:[&_td]:p-0 max-md:[&_td:last-child]:mt-1',
    )}>
      {children}
    </table>
  )
}
