import assert from 'node:assert/strict'
import { test } from 'node:test'
import { usagePoints } from './metrics.ts'

function sample(seconds: number, rx = 3000) {
  return {
    ts: new Date(seconds * 1000), cpu_pct: 10, ram_pct: 20, disk_pct: null,
    net_rx_bytes: String(rx), net_tx_bytes: '6000',
  }
}

test('network rates use elapsed time and distinguish missing baselines from idle traffic', () => {
  const points = usagePoints([
    sample(0), sample(30), sample(120, 0), sample(120),
    { ...sample(180), cpu_pct: null }, sample(600),
  ])
  assert.deepEqual(points.map(p => p.rxBps), [null, 100, 0, null, null, 3000 / 420])
  assert.equal(points[1].txBps, 200)
  assert.equal(points[2].gapBefore, false)
  assert.equal(points[5].gapBefore, true)
})

test('downsampling weights rates by elapsed seconds and preserves missing time', () => {
  const rows = [sample(0), sample(30), sample(120, 12000)]
  for (let i = 0; i < 720; i++) rows.push(sample(3600 + i * 60))
  const points = usagePoints(rows)
  assert.ok(points.length <= 360)
  assert.equal(points[0].rxBps, 15000 / 120)
  assert.equal(points[0].t, rows[2].ts.toISOString())
  assert.equal(points[0].disk, null)
  assert.equal(points[1].gapBefore, true)
})

test('the sample before the requested window supplies only the first interval', () => {
  const points = usagePoints([{ ...sample(90), previous_ts: new Date(0) }, sample(120)])
  assert.deepEqual(points.map(p => p.txBps), [6000 / 90, 200])
})
