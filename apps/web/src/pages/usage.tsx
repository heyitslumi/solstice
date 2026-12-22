import { ChartLineUp, Cpu, Gauge, HardDrive, Globe } from '@phosphor-icons/react'
import { useCallback, useMemo, useState } from 'react'

import { LoadingRows, Refresh, Summary } from '@/components/fleet'
import { useInventory } from '@/lib/use-inventory'
import { AppShell } from '@/components/app-shell'
import { Alert } from '@/components/ui/alert'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

interface UsagePoint {
  t: string
  cpu: number | null
  ram: number
  disk: number | null
  rxBps?: number | null
  txBps?: number | null
  gapBefore?: boolean
}

type MetricKey = 'cpu' | 'ram' | 'disk' | 'rxBps' | 'txBps'

function valueOf(p: UsagePoint, key: MetricKey): number | null {
  const raw = p[key]
  if (raw == null) return null
  return key === 'rxBps' || key === 'txBps' ? raw / 1024 : raw
}

const RANGES = [
  { hours: 1, label: '1H' },
  { hours: 24, label: '24H' },
  { hours: 168, label: '7D' },
]

function Chart({
  points,
  series,
  height = 148,
  unit,
  title,
}: {
  points: UsagePoint[]
  series: Array<{ key: MetricKey; color: string; label: string }>
  height?: number
  unit: string
  title: string
}) {
  const W = 720
  const H = 200
  const PAD = 8

  const max = useMemo(() => {
    let m = 0
    for (const p of points) {
      for (const s of series) {
        const v = valueOf(p, s.key)
        if (v !== null && v > m) m = v
      }
    }
    return unit === '%' ? Math.max(100, m) : Math.max(m * 1.15, 1)
  }, [points, series, unit])

  const start = points.length ? Date.parse(points[0].t) : 0
  const span = points.length ? Date.parse(points[points.length - 1].t) - start : 0

  // One sub-path per run of known values so gaps stay gaps.
  function segmentsFor(key: MetricKey) {
    const segs: Array<{ line: string; area: string }> = []
    let cur: string[] = []
    let left = '', right = ''
    function finish() {
      if (!cur.length) return
      const line = `M${cur.join(' L')}`
      segs.push({
        line: cur.length === 1 ? `${line} l0,0` : line,
        area: `${line} L${right},${H - PAD} L${left},${H - PAD} Z`,
      })
      cur = []
    }
    for (const p of points) {
      const v = valueOf(p, key)
      if (v === null || p.gapBefore) finish()
      if (v === null) continue
      const x = PAD + ((Date.parse(p.t) - start) / (span || 1)) * (W - PAD * 2)
      const y = H - PAD - (v / max) * (H - PAD * 2)
      right = x.toFixed(1)
      if (!cur.length) left = right
      cur.push(`${right},${y.toFixed(1)}`)
    }
    finish()
    return segs
  }

  const ticks = useMemo(() => {
    return (span ? [0, 0.5, 1] : [0]).map((fraction) => ({
      label: new Date(start + span * fraction).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
    }))
  }, [start, span])

  return (
    <div className="min-w-0 bg-surface p-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold text-fg">{title}</h2>
        <div className="flex items-center gap-3">
          {series.map((s) => (
            <span key={s.label} className="flex items-center gap-1.5 text-[11px] text-fg-subtle">
              <span className="size-2 rounded-full" style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      </div>
      {!points.some((point) => series.some((s) => valueOf(point, s.key) !== null)) ? (
        <p className="py-10 text-center text-[13px] text-fg-subtle">No data in this range.</p>
      ) : (
        <div className="mt-2">
          <div className="text-right text-xs text-fg-muted">{max.toFixed(max < 10 ? 1 : 0)}{unit}</div>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="w-full"
            style={{ height }}
            role="img"
            aria-label={title}
            preserveAspectRatio="none"
          >
            {[0.25, 0.5, 0.75].map((f) => (
              <line
                key={f}
                x1={PAD}
                x2={W - PAD}
                y1={H * f}
                y2={H * f}
                stroke="currentColor"
                strokeOpacity={0.08}
                strokeWidth={1}
              />
            ))}
            {series.map((s) =>
              segmentsFor(s.key).map(({ line, area }, i) => (
                <g key={`${s.label}:${i}`}>
                  <path d={area} fill={s.color} fillOpacity={0.12} />
                  <path
                    d={line}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              )),
            )}
          </svg>
          <div className="mt-1 flex justify-between gap-2 text-[11px] text-fg-muted tabular-nums">
            {ticks.map((t, i) => (
              <span key={i} className={cn(i === 1 && 'hidden sm:inline')}>
                {t.label}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function UsagePage() {
  const [serverId, setServerId] = useState('')
  const [hours, setHours] = useState(24)
  const fetchUsage = useCallback(() => api.getUsage(hours), [hours])
  const { data, loading, refresh, loadError } = useInventory(fetchUsage)
  const servers = data?.servers ?? []
  const active = servers.find((s) => s.id === serverId) ?? servers[0]
  const pts = active?.points
  const lastKnown = useMemo(() => {
    const at = (key: MetricKey): number | null => {
      if (!pts) return null
      for (let i = pts.length - 1; i >= 0; i--) {
        const v = valueOf(pts[i], key)
        if (v !== null) return v
      }
      return null
    }
    return { cpu: at('cpu'), ram: at('ram'), disk: at('disk'), rx: at('rxBps'), tx: at('txBps') }
  }, [pts])

  const fmtPct = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)}%`)
  const net = lastKnown.rx !== null && lastKnown.tx !== null
    ? `${(lastKnown.rx + lastKnown.tx).toFixed(1)} KiB/s` : '—'

  return (
    <AppShell title="Usage" flush actions={<Refresh loading={loading} onClick={refresh} />}>
      <div className="@container flex flex-1 flex-col bg-surface [overflow-wrap:anywhere] [&>[role=alert]]:m-4">
        {loadError && <Alert tone="danger">{data && 'Showing the last available data. '}{loadError}</Alert>}
        <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 sm:px-6">
          <select
            value={active?.id ?? ''}
            onChange={(e) => setServerId(e.target.value)}
            disabled={loading || servers.length === 0}
            aria-label="Select server"
            className="h-9 w-full max-w-full rounded-control border border-field-border bg-field-bg sm:w-64 px-3 text-[13px] text-fg focus:border-accent focus:outline-none"
          >
            {!servers.length && <option value="">{loading ? 'Loading servers…' : loadError ? 'Servers unavailable' : 'No servers'}</option>}
            {servers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <div className="flex items-center gap-1 rounded-control bg-surface-2 p-0.5">
            {RANGES.map((r) => (
              <button
                key={r.hours}
                type="button"
                aria-pressed={hours === r.hours}
                onClick={() => setHours(r.hours)}
                className={cn(
                  'rounded-control px-3 py-1.5 font-mono text-[12px] font-medium transition-colors',
                  hours === r.hours ? 'bg-surface text-fg shadow-xs' : 'text-fg-subtle hover:text-fg',
                )}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>

        {!data ? (
          loading ? <LoadingRows label="usage" /> : null
        ) : !active || active.points.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
            <ChartLineUp size={32} className="text-fg-subtle/50" aria-hidden />
            <p className="text-[15px] font-semibold text-fg">No metrics yet</p>
            <p className="max-w-sm text-[13px] text-fg-subtle">
              {servers.length === 0
                ? 'No servers on your account yet.'
                : 'The sampler records every minute — check back shortly after your servers have been running.'}
            </p>
          </div>
        ) : (
          <>
            <Summary items={[
              { label: 'CPU', icon: Cpu, value: fmtPct(lastKnown.cpu), usage: lastKnown.cpu },
              { label: 'Memory', icon: Gauge, value: fmtPct(lastKnown.ram), usage: lastKnown.ram },
              { label: 'Disk', icon: HardDrive, value: fmtPct(lastKnown.disk), usage: lastKnown.disk },
              { label: 'Network', icon: Globe, value: net },
            ]} />
            <div className="grid gap-px border-b border-border bg-border @min-[800px]:grid-cols-2 @min-[800px]:[&>:first-child]:col-span-2">
              <Chart
                title="CPU & Memory"
                unit="%"
                points={active.points}
                series={[
                  { key: 'cpu', color: 'var(--accent-text)', label: 'CPU %' },
                  { key: 'ram', color: 'var(--fg-muted)', label: 'RAM %' },
                ]}
              />
              <Chart
                title="Network throughput"
                unit=" KiB/s"
                points={active.points}
                series={[
                  { key: 'rxBps', color: 'var(--success)', label: 'Down' },
                  { key: 'txBps', color: 'var(--fg-muted)', label: 'Up' },
                ]}
              />
              <Chart
                title="Disk usage"
                unit="%"
                points={active.points}
                series={[{ key: 'disk', color: 'var(--fg-muted)', label: 'Disk %' }]}
              />
            </div>
          </>
        )}
      </div>
    </AppShell>
  )
}
