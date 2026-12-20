import assert from 'node:assert/strict'
import http from 'node:http'
import { PassThrough } from 'node:stream'
import { it } from 'node:test'

import { createApp } from './app.ts'
import { pool } from './db.ts'
import { SESSION_COOKIE } from './session.ts'

const address = '10.20.30.40'
const host = 'private.example.test'
const created_at = new Date()

function rows(sql: string) {
  const node = { id: 'n', name: 'local-incus', fqdn: host, ipAddress: address, publicIp: address }
  if (sql.includes('FROM sessions')) return [{ user_id: 'u', created_at, expires_at: new Date(Date.now() + 60000) }]
  if (sql.includes('FROM users WHERE id')) return [{ id: 'u', is_admin: true, created_at }]
  if (sql.includes('FROM activity_logs')) return [{ action: 'login', ip_address: address, created_at }]
  if (sql.includes('FROM locations')) return [{ nodes: [node] }]
  if (sql.includes('FROM nodes WHERE id')) return [{ id: 'n', name: node.name, fqdn: host, ip_address: address, public_ip: address }]
  if (sql.includes('FROM nodes')) return [node]
  if (sql.includes('AS node_fqdn')) return [{ name: 'vm', node_name: node.name, node_fqdn: host, created_at }]
  if (sql.includes('FROM system_settings')) return [{ key: 'mail_smtp_host', value: host }]
  return []
}

it('redacts demo addresses and service targets without changing normal responses', async (t) => {
  const env = process.env
  process.env = { ...env, DATABASE_URL: `postgres://${host}/panel`, INCUS_SOCKET_PATH: '/private/socket' }
  t.after(() => { process.env = env })
  let configuredDemo = false
  t.mock.method(pool, 'query', async (sql: string) => ({
    rows: configuredDemo && sql.includes('FROM system_settings')
      ? [...rows(sql), { key: 'app_demo_mode', value: 'true' }]
      : rows(sql),
  }))
  t.mock.method(http, 'request', (_options: unknown, callback: (s: PassThrough) => void) => {
    const response = new PassThrough()
    callback(response)
    response.end(JSON.stringify({ metadata: [{ name: 'br0', managed: true, config: {
      'ipv4.address': `${address}/24`, 'ipv6.address': 'fd00::1/64', source: host,
    } }] }))
    return new PassThrough()
  })
  const app = createApp()
  for (const path of [
    'auth/export-data', 'admin/users/u/activity', 'admin/activity', 'admin/locations',
    'admin/nodes', 'admin/nodes/n/network', 'admin/nodes/n/storage', 'admin/instances/vm', 'admin/stats',
  ]) {
    await t.test(path, async () => {
      for (const mode of ['normal', 'env', 'settings']) {
        process.env.DEMO_MODE = String(mode === 'env')
        configuredDemo = mode === 'settings'
        const res = await app.request(`/api/${path}`, { headers: { cookie: `${SESSION_COOKIE}=test` } })
        assert.equal(res.status, 200)
        const body = await res.text()
        const privateData = /10\.20\.30\.40|private\.example\.test|fd00::1|\/private\/socket/
        if (mode !== 'normal') assert.doesNotMatch(body, privateData)
        else assert.match(body, privateData)
      }
    })
  }
  t.mock.method(http, 'request', () => { throw new Error(`Connection refused: ${address}`) })
  const failure = await app.request('/api/admin/nodes/n/test', {
    method: 'POST', headers: { cookie: `${SESSION_COOKIE}=test` },
  })
  assert.equal(failure.status, 502)
  assert.doesNotMatch(await failure.text(), /10\.20\.30\.40/)
})
