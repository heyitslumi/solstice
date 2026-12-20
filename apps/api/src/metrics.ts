/* Background sampler for the Usage page: one row per running instance per
   minute, pruned to 7 days. Runs only in the prod server (index.ts); tests
   import app.ts directly and never start it. */

import os from 'node:os'
import { incus } from './incus/client.ts'
import { LOCAL_INSTANCE, LOCAL_NODE } from './nodes.ts'
import { query } from './db.ts'

const prev = new Map<string, { cpu: number; at: number; rx: number; tx: number }>()
let prevHostCpu: { idle: number; total: number } | null = null

export type UsageRow = {
  ts: Date
  previous_ts?: Date | null
  cpu_pct: number | null
  ram_pct: number
  disk_pct: number | null
  net_rx_bytes: string
  net_tx_bytes: string
}

export function usagePoints(rows: UsageRow[]) {
  if (!rows.length) return []
  const start = rows[0].ts.getTime()
  const width = Math.ceil((rows[rows.length - 1].ts.getTime() - start + 1) / 360)
  const points = []
  let previous = rows[0].previous_ts?.getTime() ?? start
  for (let i = 0; i < rows.length;) {
    const end = start + (Math.floor((rows[i].ts.getTime() - start) / width) + 1) * width
    let seconds = 0, received = 0, sent = 0, rx = 0, tx = 0
    let gapBefore = false
    const first = i
    do {
      const row = rows[i++]
      const elapsed = (row.ts.getTime() - previous) / 1000
      previous = row.ts.getTime()
      if (elapsed > 120) gapBefore = true
      rx += Number(row.net_rx_bytes)
      tx += Number(row.net_tx_bytes)
      // The sampler clears CPU and both network deltas together on a new baseline.
      if (elapsed > 0 && row.cpu_pct !== null) {
        seconds += elapsed
        received += Number(row.net_rx_bytes)
        sent += Number(row.net_tx_bytes)
      }
    } while (rows.length > 360 && i < rows.length && rows[i].ts.getTime() < end)

    const bucket = rows.slice(first, i)
    const average = (key: 'cpu_pct' | 'disk_pct') => {
      const known = bucket.map(r => r[key]).filter(v => v !== null)
      return known.length ? known.reduce((a, v) => a + v, 0) / known.length : null
    }
    points.push({
      t: rows[i - 1].ts.toISOString(), gapBefore,
      cpu: average('cpu_pct'), disk: average('disk_pct'),
      ram: bucket.reduce((sum, r) => sum + r.ram_pct, 0) / bucket.length,
      rx: rx / bucket.length, tx: tx / bucket.length,
      rxBps: seconds ? received / seconds : null,
      txBps: seconds ? sent / seconds : null,
    })
  }
  return points
}

function getHostCpuSample() {
  const cpus = os.cpus()
  let idle = 0
  let total = 0
  for (const cpu of cpus) {
    for (const type in cpu.times) {
      total += (cpu.times as any)[type]
    }
    idle += cpu.times.idle
  }
  return { idle, total }
}

async function collectNodeMetricsOnce(): Promise<void> {
  try {
    const nodes = await query<{ id: string; name: string }>(
      `SELECT id, name FROM nodes WHERE ${LOCAL_NODE}`,
    )
    const localNode = nodes[0]
    if (!localNode) return

    // Host CPU
    const curSample = getHostCpuSample()
    let cpuPct = 0
    if (prevHostCpu) {
      const idleDiff = curSample.idle - prevHostCpu.idle
      const totalDiff = curSample.total - prevHostCpu.total
      if (totalDiff > 0) {
        cpuPct = Math.min(100, Math.max(0, (1 - idleDiff / totalDiff) * 100))
      }
    }
    prevHostCpu = curSample

    // Host Memory
    const totalMem = os.totalmem()
    const freeMem = os.freemem()
    const ramPct = totalMem > 0 ? Math.min(100, Math.max(0, ((totalMem - freeMem) / totalMem) * 100)) : 0

    // Host Load Averages
    const load = os.loadavg()
    const load1 = Math.round(load[0] * 100) / 100
    const load5 = Math.round(load[1] * 100) / 100
    const load15 = Math.round(load[2] * 100) / 100

    await query(
      `INSERT INTO node_metrics (node_id, cpu_pct, ram_pct, load_1, load_5, load_15)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [localNode.id, cpuPct, ramPct, load1, load5, load15],
    )

    await query(`DELETE FROM node_metrics WHERE ts < now() - interval '30 days'`).catch(() => {})
  } catch (err) {
    console.warn('Failed to collect node metrics:', err)
  }
}

export async function collectMetricsOnce(): Promise<void> {
  const rows = await query<{ id: string; name: string; cores: number; memory_mb: number; disk_gb: number }>(
    `SELECT id, name, cores, memory_mb, disk_gb FROM instances i WHERE ${LOCAL_INSTANCE}`,
  ).catch(() => [])

  let live: Awaited<ReturnType<typeof incus.listInstances>> = []
  try {
    live = await incus.listInstances()
  } catch {
    return
  }
  const liveMap = new Map(live.map((i) => [i.name, i]))
  const now = Date.now()

  for (const row of rows) {
    try {
      const li = liveMap.get(row.name)
      const state = li?.state
      if (!li || (li.status || '').toLowerCase() !== 'running' || !state) {
        prev.delete(row.id)
        continue
      }

      const cores = row.cores || 1
      const cpuNanos = state.cpu?.usage ?? 0
      const p = prev.get(row.id)
      if (p && now <= p.at) continue

      let rx = 0
      let tx = 0
      if (state.network) {
        for (const [ifaceName, iface] of Object.entries(state.network)) {
          if (ifaceName === 'lo') continue
          rx += iface.counters?.bytes_received || 0
          tx += iface.counters?.bytes_sent || 0
        }
      }

      // Rates need two samples; unknown (not zero) until then.
      let cpuPct: number | null = null
      let rxDelta = 0
      let txDelta = 0
      if (p && cpuNanos >= p.cpu) {
        const elapsedNs = (now - p.at) * 1e6
        if (elapsedNs > 0) {
          cpuPct = Math.min(100, Math.max(0, ((cpuNanos - p.cpu) / (elapsedNs * cores)) * 100))
        }
        rxDelta = Math.max(0, rx - p.rx)
        txDelta = Math.max(0, tx - p.tx)
      }

      const memTotal = (row.memory_mb || 1024) * 1024 * 1024
      const ramPct =
        memTotal > 0 ? Math.min(100, Math.max(0, ((state.memory?.usage || 0) / memTotal) * 100)) : 0
      const diskTotal = (row.disk_gb || 10) * 1024 * 1024 * 1024
      // Incus reports usage -1 when the pool has no quotas: unknown, not 0.
      const diskUsed = state.disk?.root?.usage ?? -1
      const diskPct: number | null =
        diskUsed >= 0 && diskTotal > 0
          ? Math.min(100, Math.max(0, (diskUsed / diskTotal) * 100))
          : null

      await query(
        `INSERT INTO instance_metrics (instance_id, cpu_pct, ram_pct, disk_pct, net_rx_bytes, net_tx_bytes, ts)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [row.id, cpuPct, ramPct, diskPct, rxDelta, txDelta, new Date(now)],
      )
      prev.set(row.id, { cpu: cpuNanos, at: now, rx, tx })
    } catch {
      // One bad instance must not kill the whole pass.
    }
  }

  await query(`DELETE FROM instance_metrics WHERE ts < now() - interval '7 days'`).catch(() => {})
}

export function startMetricsSampler(): NodeJS.Timeout {
  void collectMetricsOnce()
  void collectNodeMetricsOnce()
  return setInterval(() => {
    void collectMetricsOnce()
    void collectNodeMetricsOnce()
  }, 60000)
}
