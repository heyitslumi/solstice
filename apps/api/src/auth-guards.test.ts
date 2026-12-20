import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { after, it } from 'node:test'
import { WebSocket } from 'ws'
import { useTestDatabase } from './test-db.ts'

const db = await useTestDatabase()
const { query, migrate, closePool } = await import('./db.ts')
const { createApp, verifyCaptcha } = await import('./app.ts')
const { attachConsoleServer } = await import('./console.ts')
const { createSession, SESSION_COOKIE, hashToken } = await import('./session.ts')
const { createMemoryStore } = await import('./rate-limit.ts')
await migrate()
after(async () => {
  await closePool()
  await db.drop()
})
const app = createApp({ rateLimitStore: createMemoryStore() })

async function account(admin = false) {
  const id = randomUUID()
  const email = `${id}@example.org`
  await query(`INSERT INTO users (id, email, name, is_admin, email_verified_at)
               VALUES ($1, $2, 'Test', $3, now())`, [id, email, admin])
  const { token } = await createSession(id, 60000)
  return { id, email, cookie: `${SESSION_COOKIE}=${token}` }
}

function patch(cookie: string, path: string, body: object) {
  return app.request(path, { method: 'PATCH', headers: { cookie }, body: JSON.stringify(body) })
}

it('blocks suspended users even with a surviving admin session or PAT', async () => {
  const { id, email, cookie } = await account(true)
  await query('INSERT INTO api_keys (user_id, prefix, token_hash) VALUES ($1, $2, $3)', [id, 'pat', hashToken('pat')])
  const authorization = 'Bearer pat'
  assert.equal((await app.request('/api/auth/activity', { headers: { authorization } })).status, 200)
  await query('UPDATE users SET is_suspended = true WHERE id = $1', [id])
  for (const path of ['/api/auth/me', '/api/api-keys', '/api/auth/activity']) {
    assert.equal((await app.request(path, { headers: { cookie } })).status, 401)
  }
  assert.equal((await app.request('/api/admin/settings', { headers: { cookie } })).status, 403)
  assert.equal((await app.request('/api/auth/activity', { headers: { authorization } })).status, 401)
  assert.equal((await app.request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email }) })).status, 403)
})

it('rejects suspended console sessions before instance lookup', async (t) => {
  const { id, cookie } = await account()
  const server = createServer()
  attachConsoleServer(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const closeCode = async (mode: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${address.port}/api/instances/${randomUUID()}/console?mode=${mode}`, { headers: { cookie } })
    return await new Promise<number>((resolve, reject) => ws.once('close', resolve).once('error', reject))
  }
  // A valid session still reaches the instance lookup (random id → not found).
  for (const mode of ['shell', 'vga']) {
    assert.equal(await closeCode(mode), 4404)
  }
  await query('UPDATE users SET is_suspended = true WHERE id = $1', [id])
  for (const mode of ['shell', 'vga']) {
    assert.equal(await closeCode(mode), 4401)
  }
  await query('UPDATE users SET is_suspended = false, is_frozen = true WHERE id = $1', [id])
  for (const mode of ['shell', 'vga']) {
    assert.equal(await closeCode(mode), 4401)
  }
})

it('revokes sessions on suspension and prevents self-suspension', async () => {
  const admin = await account(true)
  const user = await account()
  const path = `/api/admin/users/${user.id}`
  assert.equal((await patch(admin.cookie, path, { isSuspended: true })).status, 200)
  assert.equal((await patch(admin.cookie, path, { isSuspended: false })).status, 200)
  assert.equal((await app.request('/api/auth/me', { headers: user })).status, 401)
  assert.equal((await patch(admin.cookie, `/api/admin/users/${admin.id}`, { isSuspended: true })).status, 400)
})

it('freezes account information while preserving read access', async () => {
  const { id, cookie } = await account()
  await query('UPDATE users SET is_frozen = true WHERE id = $1', [id])
  assert.equal((await app.request('/api/auth/me', { headers: { cookie } })).status, 200)
  assert.equal((await patch(cookie, '/api/auth/account', { name: 'Changed' })).status, 403)
  assert.equal((await app.request('/api/auth/change-email', { method: 'POST', headers: { cookie }, body: '{}' })).status, 403)
})

it('requires verified OAuth email before auto-linking or creating an account', async (t) => {
  const { email } = await account()
  const path = `/api/auth/oauth/${randomUUID()}`
  await query(`INSERT INTO oauth_providers (id, name, auth_url, token_url)
               VALUES ($1, 'Test', 'https://example.org', 'token')`, [path.split('/').pop()])
  const profile = { sub: 'test', email, email_verified: false }
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(url === 'token' ? { access_token: 'token' } : profile))
  async function login() {
    const { url } = await (await app.request(`${path}/start`)).json() as { url: string }
    return app.request(`${path}?code=test&state=${new URL(url).searchParams.get('state')}`)
  }
  assert.match((await login()).headers.get('location')!, /oauth_error/)
  assert.deepEqual(await query('SELECT * FROM oauth_links'), [])
  profile.email = 'new@example.org'
  assert.match((await login()).headers.get('location')!, /oauth_error/)
  assert.deepEqual(await query('SELECT * FROM users WHERE email = $1', [profile.email]), [])
  profile.email_verified = true
  assert.match((await login()).headers.get('location')!, /dashboard/)
})

it('fails closed for unsupported captcha providers', async () => {
  assert.equal((await verifyCaptcha({ captcha_provider: 'invalid', captcha_secret_key: 'key' }, 'token', '')).ok, false)
})

it('rejects invalid and incomplete captcha settings before saving', async () => {
  const { cookie } = await account(true)
  for (const body of [{ provider: 'invalid' }, { provider: 'turnstile' },
    { provider: 'trycap', siteKey: 'key', secretKey: 'key', apiUrl: 'invalid' }]) {
    assert.equal((await patch(cookie, '/api/admin/settings/captcha', body)).status, 400)
  }
})

it('handles non-integral and unbounded pagination values', async () => {
  const { cookie } = await account()
  for (const params of ['limit=no&offset=Infinity', 'limit=1.2&offset=1e99']) {
    assert.equal((await app.request(`/api/auth/activity?${params}`, { headers: { cookie } })).status, 200)
  }
})
