import assert from 'node:assert/strict'
import http from 'node:http'
import https from 'node:https'
import { after, test } from 'node:test'
import { useTestDatabase } from './test-db.ts'

const db = await useTestDatabase()
const { closePool, migrate, query } = await import('./db.ts')
after(async () => {
  await closePool()
  await db.drop()
})
await migrate()
// The mocked HTTPS transport never establishes a connection or parses these files.
process.env.INCUS_CLIENT_CERT = process.env.INCUS_CLIENT_KEY = import.meta.filename
delete process.env.INCUS_SERVER_CA
const { createApp } = await import('./app.ts')
const { createSession, SESSION_COOKIE } = await import('./session.ts')
const { incusRequest } = await import('./incus/client.ts')
const app = createApp()
const userId = crypto.randomUUID()
const nodeId = crypto.randomUUID()
const id = crypto.randomUUID()
await query(`INSERT INTO users(id,name,email,is_admin) VALUES ($1,'Admin','a@example.test',true)`, [userId])
await query(`INSERT INTO nodes(id,name,fqdn,ip_address,port) VALUES ($1,'other','other.test','192.0.2.5',9443)`, [nodeId])
await query(`INSERT INTO instances(id,user_id,node_id,name,type,os,image_alias) VALUES ($1,$2,$3,'other-vps','lxc','','')`, [id,userId,nodeId])
const headers = { cookie: `${SESSION_COOKIE}=${(await createSession(userId, 60000)).token}` }

test('remote provisioning, instance actions and detaching the node are blocked', async t => {
  const local = t.mock.method(http, 'request', () => { throw Error('unexpected socket') })
  const body = JSON.stringify({ userId, nodeId, name: 'new-vps', action: 'start' })
  for (const prefix of ['/api', '/api/admin']) {
    const create = await app.request(`${prefix}/instances`, { method: 'POST', headers, body })
    assert.equal(create.status, 409)
    const action = await app.request(`${prefix}/instances/${id}/action`, { method: 'POST', headers, body })
    assert.equal(action.status, 404)
  }
  const instanceRoutes: Array<[string, string, unknown?]> = [
    ['GET', `/api/instances/${id}`],
    ['PATCH', `/api/instances/${id}`, { name: 'hijack' }],
    ['DELETE', `/api/instances/${id}`],
    ['POST', `/api/instances/${id}/install-os`, {}],
    ['POST', `/api/instances/${id}/rebuild`, {}],
    ['POST', `/api/instances/${id}/ssh-password`, {}],
    ['GET', `/api/instances/${id}/ssh-forward`],
    ['POST', `/api/instances/${id}/ssh-forward`, {}],
    ['DELETE', `/api/instances/${id}/ssh-forward`],
    ['POST', `/api/instances/${id}/port-forwards`, { containerPort: 80 }],
    ['POST', `/api/instances/${id}/clone`, { name: 'clone-vps' }],
    ['GET', `/api/instances/${id}/firewall`],
    ['POST', `/api/instances/${id}/firewall/toggle`, { enabled: true }],
    ['GET', `/api/instances/${id}/snapshots`],
    ['POST', `/api/instances/${id}/snapshots`, { name: 's1' }],
    ['GET', `/api/admin/instances/${id}`],
    ['PATCH', `/api/admin/instances/${id}`, { cores: 2 }],
    ['DELETE', `/api/admin/instances/${id}`],
    ['GET', `/api/admin/instances/${id}/snapshots`],
  ]
  for (const [method, path, payload] of instanceRoutes) {
    const res = await app.request(path, {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
    })
    assert.equal(res.status, 404, `${method} ${path}`)
  }
  const remove = await app.request(`/api/admin/nodes/${nodeId}`, { method: 'DELETE', headers })
  assert.equal(remove.status, 409)
  assert.equal(local.mock.callCount(), 0)
})

test('remote network and storage checks verify TLS and never fall back or delete after failure', async t => {
  const local = t.mock.method(http, 'request', () => { throw Error('unexpected socket') })
  const remote = t.mock.method(https, 'request', () => { throw Error('TLS failure') })
  const requests: Array<[string, string, unknown?]> = [
    ['GET', 'network'],
    ['POST', 'networks', { name: 'br2' }],
    ['PATCH', 'networks/br1', {}],
    ['DELETE', 'networks/br1'],
    ['GET', 'storage'],
    ['POST', 'storage-pools', { name: 'pool2' }],
    ['DELETE', 'storage-pools/pool1'],
    ['POST', 'test'],
  ]
  for (const [method, path, payload] of requests) {
    const res = await app.request(`/api/admin/nodes/${nodeId}/${path}`, {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
    })
    assert.equal(res.status, 502, `${method} ${path}`)
  }
  await assert.rejects(incusRequest('GET', '/1.0', undefined, 100, { isLocal: false }), /host/i)
  assert.equal(local.mock.callCount(), 0)
  assert.equal(remote.mock.callCount(), requests.length)
  const expectedMethods = ['GET', 'POST', 'GET', 'GET', 'GET', 'POST', 'GET', 'GET']
  for (const [i, call] of remote.mock.calls.entries()) {
    const options = call.arguments[0] as https.RequestOptions
    assert.equal(options.method, expectedMethods[i])
    assert.equal(options.hostname, '192.0.2.5')
    assert.equal(options.port, 9443)
    assert.equal(options.rejectUnauthorized, true)
    assert.ok(options.agent instanceof https.Agent)
  }
})

test('a remote node with localhost address still uses TLS, never the Unix socket', async t => {
  const local = t.mock.method(http, 'request', () => { throw Error('unexpected socket') })
  const remote = t.mock.method(https, 'request', () => { throw Error('TLS failure') })
  const spoofId = crypto.randomUUID()
  await query(
    `INSERT INTO nodes(id,name,fqdn,ip_address,port) VALUES ($1,'remote-on-loopback','localhost','127.0.0.1',9443)`,
    [spoofId],
  )
  try {
    const res = await app.request(`/api/admin/nodes/${spoofId}/network`, { headers })
    assert.equal(res.status, 502)
    assert.equal(local.mock.callCount(), 0)
    assert.equal(remote.mock.callCount(), 1)
    const options = remote.mock.calls[0].arguments[0] as https.RequestOptions
    assert.equal(options.hostname, '127.0.0.1')
    assert.equal(options.port, 9443)
    assert.equal(options.rejectUnauthorized, true)
  } finally {
    await query('DELETE FROM nodes WHERE id = $1', [spoofId])
  }
})
