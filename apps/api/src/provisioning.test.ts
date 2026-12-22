import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, it, mock } from 'node:test'
import { useTestDatabase } from './test-db.ts'

const db = await useTestDatabase()
const { closePool, migrate, query } = await import('./db.ts')
const { createApp } = await import('./app.ts')
const { incus } = await import('./incus/client.ts')
const { createSession, SESSION_COOKIE } = await import('./session.ts')
after(async () => {
  mock.restoreAll()
  await closePool()
  await db.drop()
})
await migrate()
const app = createApp()
const user = randomUUID()
const templateId = randomUUID()
const instance = randomUUID()
await query(`INSERT INTO users (id, email, name, email_verified_at) VALUES ($1, 'test@example.org', 'Test', now())`, [user])
await query(`INSERT INTO instances (id, user_id, name, type, os, image_alias) VALUES ($1,$2,'blank','lxc','','')`, [instance, user])
const headers = { cookie: `${SESSION_COOKIE}=${(await createSession(user, 60000)).token}`, 'content-type': 'application/json' }
const admin = randomUUID()
await query(`INSERT INTO users (id, email, name, email_verified_at, is_admin) VALUES ($1, 'admin@example.org', 'Admin', now(), true)`, [admin])
const adminHeaders = { ...headers, cookie: `${SESSION_COOKIE}=${(await createSession(admin, 60000)).token}` }
const post = (path: string, body: unknown, auth = headers) => app.request(path, { method: 'POST', headers: auth, body: JSON.stringify(body) })
const create = mock.method(incus, 'createInstance', async () => { throw new Error('Unexpected Incus call') })

await query(`INSERT INTO os_templates (id, name, image_alias, eol_date, eol_warning, eol_warning_days)
  VALUES ($1, 'Soon', 'soon', CURRENT_DATE + 5, 'before_date', 5)`, [templateId])
const blocked = await query<{ id: string }>(`WITH disabled AS (
  INSERT INTO os_groups (name, enabled) VALUES ('Hidden', false) RETURNING id
) INSERT INTO os_templates (name, image_alias, group_id, eol_date, eol_action, eol_action_days) VALUES
  ('Hidden', 'hidden', (SELECT id FROM disabled), NULL, 'none', 0),
  ('Today', 'today', NULL, CURRENT_DATE, 'on_date', 0),
  ('Before', 'before', NULL, CURRENT_DATE + 3, 'before_date', 3),
  ('After', 'after', NULL, CURRENT_DATE - 3, 'after_date', 3) RETURNING id`)

it('lists only eligible templates and warns on the first warning day', async () => {
  const response = await app.request('/api/instances/os-templates', { headers })
  const { templates } = await response.json() as { templates: { id: string; warning?: string }[] }
  assert.deepEqual(templates.map(t => t.id), [templateId])
  assert.ok(templates[0].warning)
})

it('forbids non-admin server creation before contacting Incus', async () => {
  const res = await post('/api/instances', { name: 'sample', templateId })
  assert.equal(res.status, 403)
  assert.equal(create.mock.callCount(), 0)
})

it('rejects unavailable templates and alias or legacy OS bypasses', async () => {
  for (const input of [...blocked.map(t => ({ templateId: t.id })), { imageAlias: 'hidden' }, { os: 'debian-12' }, {}]) {
    const res = await post('/api/instances', { name: 'sample', ...input }, adminHeaders)
    assert.equal(res.status, 400)
  }
  assert.equal(create.mock.callCount(), 0)
})

it('rejects missing or malformed key selections before provisioning', async () => {
  for (const [path, auth] of [['/api/instances', adminHeaders], [`/api/instances/${instance}/install-os`, headers]] as const) {
    for (const sshKeyIds of [[randomUUID()], ['invalid'], [null], 'invalid']) {
      const res = await post(path, { name: 'sample', templateId, sshKeyIds }, auth)
      assert.equal(res.status, 400)
      assert.match((await res.json() as { message: string }).message, /SSH key/i)
    }
  }
  assert.equal(create.mock.callCount(), 0)
})

it('accepts a single OpenSSH key and rejects malformed or multiline keys', async () => {
  const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIE7j5l1ZaQtXcC8eOD8bJG0ndBbm3Qx3mQGCvJJ+o8qr'
  for (const publicKey of [`${key}\n${key}`, 'ssh-ed25519 AAAA', key.replace('ed25519', 'rsa'), 4]) {
    assert.equal((await post('/api/auth/ssh-keys', { name: 'bad', publicKey })).status, 400)
  }
  assert.equal((await post('/api/auth/ssh-keys', { name: 'good', publicKey: `${key} example` })).status, 201)
})
