import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, beforeEach, it } from 'node:test'
import { useTestDatabase } from './test-db.ts'

process.env.NODE_ENV = 'test'
process.env.DEMO_MODE = 'false'
const db = await useTestDatabase()
const { closePool, migrate, query, queryOne } = await import('./db.ts')
const { incus } = await import('./incus/client.ts')
const { createSession } = await import('./session.ts')
const { hashSecret } = await import('./secret.ts')
const { createApp } = await import('./app.ts')
const { createMemoryStore } = await import('./rate-limit.ts')
after(async () => {
  await closePool()
  await db.drop()
})
await migrate()
const app = createApp({ rateLimitStore: createMemoryStore() })
const owner = randomUUID(), admin = randomUUID(), id = randomUUID()
await query(`INSERT INTO users (id,email,name,is_admin,email_verified_at) VALUES
  ($1,'owner@example.org','Owner',false,now()), ($2,'admin@example.org','Admin',true,now())`, [owner, admin])
const userToken = (await createSession(owner, 600000)).token
const adminToken = (await createSession(admin, 600000)).token
const template = (await queryOne<{ id: string }>(`UPDATE os_templates SET cloud_config_pre = 'test'
  WHERE image_alias = 'debian/trixie/cloud' RETURNING id`))!
const path = `/api/instances/${id}`
function request(url: string, body?: unknown, token = userToken, method = body ? 'POST' : 'DELETE') {
  return app.request(url, {
    method, body: JSON.stringify(body),
    headers: { cookie: `solstice_session=${token}`, 'content-type': 'application/json' },
  })
}

const calls: string[] = []
beforeEach(async (t) => {
  calls.length = 0
  await query('DELETE FROM instances')
  await query(`INSERT INTO instances (id,user_id,name,type,os,image_alias,timezone,swap_mb,dns_servers)
    VALUES ($1,$2,'source','lxc','Debian','debian/trixie/cloud','Europe/Paris',128,'["1.1.1.1"]')`, [id, owner])
  await query(`INSERT INTO port_forwards (instance_id,host_port,kind,container_ip) VALUES ($1,2222,'ssh','10.0.0.2')`, [id])
  const mock = (t as unknown as import('node:test').TestContext).mock
  for (const key of Object.keys(incus) as (keyof typeof incus)[]) {
    mock.method(incus, key, async () => { throw new Error(`Unexpected Incus call: ${key}`) })
  }
  mock.method(incus, 'setInstanceState', async (name: string, action: string) => { calls.push(`${action}:${name}`) })
  mock.method(incus, 'deleteInstance', async (name: string) => { calls.push(`delete:${name}`); throw new Error('offline') })
})

it('rejects invalid replacement requests before touching Incus', async () => {
  for (const [route, body] of [['rebuild', {}], ['rebuild', { templateId: template.id, timezone: 'bad' }],
    ['reinstall', { templateId: '' }], ['reinstall', []]] as const) {
    assert.equal((await request(`${path}/${route}`, body)).status, 400)
  }
  assert.deepEqual(calls, [])
})

it('retains ownership and ports after failed deletes, including admin deletes', async () => {
  assert.ok((await request(path)).status >= 500)
  assert.ok((await request(`/api/admin/instances/${id}`, undefined, adminToken)).status >= 500)
  assert.ok(await queryOne('SELECT id FROM port_forwards WHERE instance_id=$1', [id]))
})

for (const route of ['rebuild', 'reinstall']) {
  it(`${route} preserves provisioning and restores a proxy even if DHCP reuses its address`, async (t) => {
    let options: any
    const devices: Record<string, Record<string, string>> = { eth0: { network: 'incusbr0' } }
    t.mock.method(incus, 'getInstance', async () => ({ status: 'Running' }))
    t.mock.method(incus, 'renameInstance', async () => {})
    t.mock.method(incus, 'deleteInstance', async () => {})
    t.mock.method(incus, 'createInstance', async (params: unknown) => { options = params })
    t.mock.method(incus, 'getInstanceState', async () => ({
      network: { eth0: { addresses: [{ family: 'inet', scope: 'global', address: '10.0.0.2' }] } },
    }))
    t.mock.method(incus, 'mergeInstanceDevices', async (_: string, mutate: Function) => mutate(devices, {}))
    const response = await request(`${path}/${route}`, route === 'rebuild' ? { templateId: template.id } : {})
    assert.equal(response.status, 200, await response.text())
    assert.equal(options.timezone, 'Europe/Paris')
    assert.equal(options.swapMb, 128)
    assert.deepEqual(options.dnsServers, ['1.1.1.1'])
    assert.equal(options.cloudConfigPre, 'test')
    assert.equal(devices['solstice-ssh'].listen, 'tcp:0.0.0.0:2222')
    assert.equal((await query('SELECT * FROM port_forwards')).length, 1)
  })
}

it('refuses both account deletion paths while servers exist', async () => {
  await query(`INSERT INTO account_deletions (user_id,code_hash,expires_at) VALUES ($1,$2,now()+interval '5 minutes')`, [owner, hashSecret('123456')])
  assert.equal((await request('/api/auth/account', { code: '123456', confirmation: 'DELETE' }, userToken, 'DELETE')).status, 409)
  assert.equal((await request(`/api/admin/users/${owner}`, undefined, adminToken)).status, 409)
  assert.deepEqual(calls, [])
})

it('strips copied proxies and static addresses before start and rolls back a failed clone', async (t) => {
  for (const key of ['createSnapshot', 'copyInstance', 'deleteSnapshot'] as const) {
    t.mock.method(incus, key, async () => { calls.push(key) })
  }
  const devices = { proxy1: { type: 'proxy' }, eth0: { type: 'nic', 'ipv4.address': '10.0.0.2' } }
  t.mock.method(incus, 'mergeInstanceDevices', async (_: string, mutate: Function) => { mutate(devices); calls.push('strip') })
  t.mock.method(incus, 'setInstanceState', async (_: string, action: string) => {
    calls.push(action)
    if (action === 'start') throw new Error('start failed')
  })
  t.mock.method(incus, 'deleteInstance', async (name: string) => { calls.push(`delete:${name}`) })
  assert.ok((await request(`${path}/clone`, { name: 'copy' }, adminToken)).status >= 500)
  assert.deepEqual(devices, { eth0: { type: 'nic' } })
  assert.ok(calls.indexOf('strip') < calls.indexOf('start'))
  assert.ok(calls.includes('delete:copy') && calls.includes('deleteSnapshot'))
  assert.equal(await queryOne("SELECT id FROM instances WHERE name='copy'"), null)
})
