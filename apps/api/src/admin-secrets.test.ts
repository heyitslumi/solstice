import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from './app.ts'
import { pool } from './db.ts'

const fields = [
  ['mail', 'smtpPass', 'mail_smtp_pass'],
  ['mail', 'relayToken', 'mail_relay_token'],
  ['storage', 's3SecretKey', 'storage_s3_secret_key'],
  ['captcha', 'secretKey', 'captcha_secret_key'],
] as const

test('admin settings mask secrets and only persist intentional replacements', async (t) => {
  const app = createApp()
  const writes: unknown[][] = []
  const provider = { id: 'p', client_secret: 'private', created_at: new Date(), updated_at: new Date() }
  t.mock.method(pool, 'query', async (sql: string, params: unknown[]) => {
    if (sql.includes('FROM sessions')) return { rows: [{ user_id: 'u', expires_at: new Date(Date.now() + 60000) }] }
    if (sql.includes('FROM users')) return { rows: [{ id: 'u', is_admin: true }] }
    if (sql.includes('FROM system_settings')) return { rows: [
      ...fields.map(([, , key]) => ({ key, value: 'private' })),
      { key: 'captcha_provider', value: 'turnstile' },
      { key: 'captcha_site_key', value: 'public' },
    ] }
    if (sql.includes('FROM oauth_providers')) return { rows: [provider] }
    if (sql.includes('INSERT INTO activity_logs')) return { rows: [] }
    writes.push(params)
    return { rows: [provider] }
  })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, token: 'private' }))

  async function request(path: string, body?: object, method = body ? 'PATCH' : 'GET') {
    const res = await app.request(`/api/admin/${path}`, {
      method, headers: { cookie: 'solstice_session=test', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(res.status, 200)
    const text = await res.text()
    assert.doesNotMatch(text, /private/)
    return JSON.parse(text)
  }

  const settings = await request('settings')
  for (const [section, field, key] of fields) {
    const path = `settings/${section}`
    assert.equal(settings[section][field], '••••••••')
    for (const value of [undefined, null, '', '  ', settings[section][field]]) {
      await request(path, { [field]: value })
    }
    assert.deepEqual(writes, [])
    const replacement = field === 'smtpPass' ? ' replacement ' : 'replacement'
    await request(path, { [field]: replacement })
    assert.deepEqual(writes.splice(0), [[key, replacement]])
  }

  const [oauth] = await request('oauth/providers')
  assert.equal(oauth.clientSecret, '••••••••')
  for (const clientSecret of [undefined, '', oauth.clientSecret]) {
    await request('oauth/providers/p', { clientSecret })
  }
  assert.deepEqual(writes, [])
  await request('oauth/providers/p', { clientSecret: 'replacement' })
  assert.deepEqual(writes.splice(0), [['replacement', 'p']])
  await request('mail/relay/register', {}, 'POST')
  assert.deepEqual(writes, [['private']])
})
