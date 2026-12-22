import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

import { useTestDatabase } from './test-db.ts'

const testDb = await useTestDatabase()
const { createApp } = await import('./app.ts')
const { closePool, migrate, query } = await import('./db.ts')
const { createSession, SESSION_COOKIE } = await import('./session.ts')

await migrate()
const app = createApp()

after(async () => {
  await closePool()
  await testDb.drop()
})

it('rejects malformed announcement dates on create and update without changing the record', async () => {
  const id = crypto.randomUUID()
  await query(`INSERT INTO users (id, email, name, is_admin, email_verified_at)
               VALUES ($1, 'admin@example.test', 'Admin', true, now())`, [id])
  const { token } = await createSession(id, 60000)
  const save = (data: object, suffix = '') => app.request(`/api/admin/announcements${suffix}`, {
    method: suffix ? 'PATCH' : 'POST',
    headers: { cookie: `${SESSION_COOKIE}=${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(data),
  })
  const valid = { title: 'Maintenance', content: 'Tonight' }
  const created = await save(valid)
  assert.equal(created.status, 201)
  const { announcement } = (await created.json()) as { announcement: { id: string } }
  for (const field of ['enabledStart', 'enabledEnd', 'dismissibleEnd']) {
    const invalid = { ...valid, [field]: 'not-a-date' }
    assert.equal((await save(invalid)).status, 400)
    assert.equal((await save(invalid, `/${announcement.id}`)).status, 400)
  }
  assert.deepEqual(await query('SELECT enabled_start, enabled_end, dismissible_end FROM announcements'),
    [{ enabled_start: null, enabled_end: null, dismissible_end: null }])
})

it('validates login layout settings and exposes them in public config', async () => {
  const id = crypto.randomUUID()
  await query(`INSERT INTO users (id, email, name, is_admin, email_verified_at)
               VALUES ($1, 'layout-admin@example.test', 'Admin', true, now())`, [id])
  const { token } = await createSession(id, 60000)
  const headers = { cookie: `${SESSION_COOKIE}=${token}`, 'content-type': 'application/json' }
  const patch = (loginLayout: string) => app.request('/api/admin/settings/theme', {
    method: 'PATCH', headers, body: JSON.stringify({ loginLayout }),
  })

  assert.equal((await patch('gallery')).status, 400)
  assert.equal((await patch('panels')).status, 200)
  const config = await (await app.request('/api/config')).json() as { loginLayout: string }
  assert.equal(config.loginLayout, 'panels')
  const settings = await (await app.request('/api/admin/settings', { headers })).json() as {
    theme: { loginLayout: string }
  }
  assert.equal(settings.theme.loginLayout, 'panels')
  assert.equal((await patch('flat')).status, 200)
  assert.equal(((await (await app.request('/api/config')).json()) as { loginLayout: string }).loginLayout, 'flat')
  assert.equal((await patch('sunrise')).status, 200)
  assert.equal(((await (await app.request('/api/config')).json()) as { loginLayout: string }).loginLayout, 'sunrise')
})

it('saves login customization and rejects unsafe values', async () => {
  const id = crypto.randomUUID()
  await query(`INSERT INTO users (id, email, name, is_admin, email_verified_at)
               VALUES ($1, 'login-fields@example.test', 'Admin', true, now())`, [id])
  const { token } = await createSession(id, 60000)
  const headers = { cookie: `${SESSION_COOKIE}=${token}`, 'content-type': 'application/json' }
  const patch = (body: object) => app.request('/api/admin/settings/theme', {
    method: 'PATCH', headers, body: JSON.stringify(body),
  })
  const payload = {
    loginHeading: 'Welcome back',
    loginSubheading: 'Sign in to continue',
    loginFooter: 'Managed by ops',
    loginLogoUrl: 'https://panel.example.test/logo.svg',
    loginLogoPosition: 'aboveForm',
    loginSupportLinks: [
      { label: 'Docs', url: 'https://docs.example.test', icon: 'docs' },
      { label: '', url: '' },
    ],
    loginLinksPosition: 'aboveForm',
    loginBackgroundUrl: 'https://panel.example.test/bg.jpg',
    loginBackgroundDim: 60,
    loginBannerMode: 'image',
  }
  assert.equal((await patch(payload)).status, 200)
  const config = await (await app.request('/api/config')).json() as Record<string, unknown>
  assert.equal(config.loginHeading, 'Welcome back')
  assert.equal(config.loginLogoPosition, 'aboveForm')
  assert.equal(config.loginLinksPosition, 'aboveForm')
  assert.equal(config.loginBackgroundDim, 60)
  assert.equal(config.loginBannerMode, 'image')
  assert.deepEqual(config.loginSupportLinks, [{ label: 'Docs', url: 'https://docs.example.test', icon: 'docs' }])
  assert.equal((await patch({ loginLogoUrl: 'javascript:alert(1)' })).status, 400)
  assert.equal((await patch({ loginLogoPosition: 'sidebar' })).status, 400)
  assert.equal((await patch({ loginBackgroundDim: 120 })).status, 400)
  assert.equal((await patch({ loginSupportLinks: [{ label: 'Bad', url: 'javascript:alert(1)' }] })).status, 400)
})

it('retains ten prior themes, validates palettes and keeps history private', async () => {
  const id = crypto.randomUUID()
  await query(`INSERT INTO users (id,email,name,is_admin,email_verified_at)
               VALUES ($1,'themes@example.test','Admin',true,now())`, [id])
  const { token } = await createSession(id, 60000)
  const headers = { cookie: `${SESSION_COOKIE}=${token}`, 'content-type': 'application/json' }
  const publish = (body: object) => app.request('/api/admin/settings/theme', {
    method: 'PATCH', headers, body: JSON.stringify(body),
  })
  const palettes = { dark: { fg: '#ffffff' }, light: { fg: '#111111' } }
  for (let i = 0; i < 11; i++) {
    assert.equal((await publish({ palettes, density: 'compact', loginHeading: `Version ${i}` })).status, 200)
  }
  assert.equal((await publish({ palettes: { light: { fg: 'bad' } } })).status, 400)
  assert.equal((await publish({ density: 'tiny' })).status, 400)
  const { themeHistory } = await (await app.request('/api/admin/settings', { headers })).json() as {
    themeHistory: { theme: { loginHeading: string } }[]
  }
  assert.equal(themeHistory.length, 10)
  assert.equal(themeHistory[0].theme.loginHeading, 'Version 9')
  assert.equal(themeHistory[9].theme.loginHeading, 'Version 0')
  const config = await (await app.request('/api/config')).json() as Record<string, unknown>
  assert.deepEqual(config.themePalettes, palettes)
  assert.equal(config.themeDensity, 'compact')
  assert.equal(config.themeHistory, undefined)
  assert.equal((await publish({ monoFont: 'comic-sans' })).status, 400)
  assert.equal((await publish({ sidebarMode: 'floating' })).status, 400)
  assert.equal((await publish({ motion: 'bouncy' })).status, 400)
  assert.equal((await publish({ consoleTheme: { cursorStyle: 'triangle' } })).status, 400)
  assert.equal((await publish({ consoleTheme: { lineHeight: 3 } })).status, 400)
  assert.equal((await publish({ consoleTheme: { ansi: { red: 'not-hex' } } })).status, 400)
  const v2 = { monoFont: 'jetbrains', sidebarMode: 'slim', motion: 'reduced', consoleTheme: { preset: 'dracula', cursorStyle: 'block', lineHeight: 1.4, ansi: { red: '#ff3344' } } }
  assert.equal((await publish(v2)).status, 200)
  const config2 = await (await app.request('/api/config')).json() as Record<string, unknown>
  assert.equal(config2.themeMonoFont, 'jetbrains')
  assert.equal(config2.themeSidebarMode, 'slim')
  assert.equal(config2.themeMotion, 'reduced')
  assert.deepEqual(config2.themeConsole, v2.consoleTheme)
  // Theme Editor v3 checks
  assert.equal((await publish({ borderStyle: 'dashed' })).status, 400)
  assert.equal((await publish({ cardElevation: 'floating' })).status, 400)
  assert.equal((await publish({ buttonStyle: 'glossy' })).status, 400)
  assert.equal((await publish({ tableStyle: 'grid' })).status, 400)
  assert.equal((await publish({ panelBackgroundUrl: 'javascript:alert(1)' })).status, 400)
  assert.equal((await publish({ panelBackgroundBlur: 99 })).status, 400)
  assert.equal((await publish({ emailTheme: { enabled: true, accentColor: 'bad' } })).status, 400)
  assert.equal((await publish({ schedules: [{ id: 's1', name: 'Bad', startDate: '2026-12-31', endDate: '2026-01-01', preset: 'nordic', enabled: true }] })).status, 400)
  const today = new Date().toISOString().slice(0, 10)
  const v3 = {
    borderStyle: 'crisp',
    cardElevation: 'elevated',
    buttonStyle: 'soft',
    tableStyle: 'striped',
    panelBackgroundUrl: 'https://panel.example.test/bg.jpg',
    panelBackgroundDim: 70,
    panelBackgroundBlur: 6,
    sidebarFooter: 'EU-Central Cluster',
    allowUserOverrides: false,
    emailTheme: { enabled: true, accentColor: '#10b981', backgroundColor: '#f1f6f1', textColor: '#111827', logoUrl: '', footerText: 'Ops team' },
    schedules: [{ id: 'winter', name: 'Winter', startDate: today, endDate: today, preset: 'nordic', enabled: true, snapshot: { accentColor: '#38bdf8' } }],
  }
  assert.equal((await publish(v3)).status, 200)
  const config3 = await (await app.request('/api/config')).json() as Record<string, unknown>
  assert.equal(config3.themeBorderStyle, 'crisp')
  assert.equal(config3.themeCardElevation, 'elevated')
  assert.equal(config3.themeButtonStyle, 'soft')
  assert.equal(config3.themeTableStyle, 'striped')
  assert.equal(config3.themePanelBackgroundBlur, 6)
  assert.equal(config3.themeSidebarFooter, 'EU-Central Cluster')
  assert.equal(config3.themeAllowUserOverrides, false)
  assert.equal(config3.themeAccentColor, '#38bdf8')
  assert.equal((config3.themeActiveSchedule as { name: string } | null)?.name, 'Winter')
})

describe('admin endpoint guards', () => {
  it('rejects unauthenticated GET /api/admin/users with 403', async () => {
    const res = await app.request('/api/admin/users')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/instances with 403', async () => {
    const res = await app.request('/api/admin/instances')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/stats with 403', async () => {
    const res = await app.request('/api/admin/stats')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/settings with 403', async () => {
    const res = await app.request('/api/admin/settings')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated PATCH /api/admin/settings/application with 403', async () => {
    const res = await app.request('/api/admin/settings/application', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'New Name' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated PATCH /api/admin/settings/mail with 403', async () => {
    const res = await app.request('/api/admin/settings/mail', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mailFrom: 'test@example.com' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated PATCH /api/admin/settings/storage with 403', async () => {
    const res = await app.request('/api/admin/settings/storage', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ storagePool: 'test-pool' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated PATCH /api/admin/settings/webauthn with 403', async () => {
    const res = await app.request('/api/admin/settings/webauthn', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rpName: 'New RP' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated PATCH /api/admin/settings/metadata with 403', async () => {
    const res = await app.request('/api/admin/settings/metadata', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ description: 'New description' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated PATCH /api/admin/settings/captcha with 403', async () => {
    const res = await app.request('/api/admin/settings/captcha', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'turnstile' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated PATCH /api/admin/settings/ratelimits with 403', async () => {
    const res = await app.request('/api/admin/settings/ratelimits', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ maxRequestsPerMin: 120 }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated PATCH /api/admin/settings/theme with 403', async () => {
    const res = await app.request('/api/admin/settings/theme', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accentColor: '#fd9d1e' }),
    })
    assert.equal(res.status, 403)
  })

  it('allows public access to GET /api/config', async () => {
    const res = await app.request('/api/config')
    assert.equal(res.status, 200)
    const data = await res.json() as any
    assert.ok(data.name)
    assert.equal(typeof data.enableRegistration, 'boolean')
    assert.equal(typeof data.captchaProvider, 'string')
  })

  it('rejects unauthenticated POST /api/admin/instances with 403', async () => {
    const res = await app.request('/api/admin/instances', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'fake', name: 'test' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/announcements with 403', async () => {
    const res = await app.request('/api/admin/announcements')
    assert.equal(res.status, 403)
  })

  it('allows public access to GET /api/announcements', async () => {
    const res = await app.request('/api/announcements')
    assert.equal(res.status, 200)
    const data = (await res.json()) as any
    assert.ok(Array.isArray(data.announcements))
  })

  it('rejects unauthenticated GET /api/admin/assets with 403', async () => {
    const res = await app.request('/api/admin/assets')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated POST /api/admin/assets/directory with 403', async () => {
    const res = await app.request('/api/admin/assets/directory', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'test' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/locations with 403', async () => {
    const res = await app.request('/api/admin/locations')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated POST /api/admin/locations with 403', async () => {
    const res = await app.request('/api/admin/locations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ shortCode: 'test', name: 'Test' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/nodes with 403', async () => {
    const res = await app.request('/api/admin/nodes')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/oauth/providers with 403', async () => {
    const res = await app.request('/api/admin/oauth/providers')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated POST /api/admin/oauth/providers with 403', async () => {
    const res = await app.request('/api/admin/oauth/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Test' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated POST /api/admin/oauth/providers/import with 403', async () => {
    const res = await app.request('/api/admin/oauth/providers/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '{}' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated PATCH /api/admin/oauth/providers/x with 403', async () => {
    const res = await app.request('/api/admin/oauth/providers/x', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Test' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated DELETE /api/admin/oauth/providers/x with 403', async () => {
    const res = await app.request('/api/admin/oauth/providers/x', { method: 'DELETE' })
    assert.equal(res.status, 403)
  })

  it('allows public access to GET /api/auth/oauth/providers', async () => {
    const res = await app.request('/api/auth/oauth/providers')
    assert.equal(res.status, 200)
    const data = (await res.json()) as any
    assert.ok(Array.isArray(data))
  })

  it('rejects unauthenticated GET /api/auth/oauth/links with 401', async () => {
    const res = await app.request('/api/auth/oauth/links')
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated GET /api/admin/users/x/oauth-links with 403', async () => {
    const res = await app.request('/api/admin/users/x/oauth-links')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated POST /api/admin/users/x/oauth-links with 403', async () => {
    const res = await app.request('/api/admin/users/x/oauth-links', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providerId: 'x', identifier: 'y' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated DELETE /api/admin/users/x/oauth-links/y with 403', async () => {
    const res = await app.request('/api/admin/users/x/oauth-links/y', { method: 'DELETE' })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/activity with 403', async () => {
    const res = await app.request('/api/admin/activity')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/os-templates with 403', async () => {
    const res = await app.request('/api/admin/os-templates')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated POST /api/admin/os-templates with 403', async () => {
    const res = await app.request('/api/admin/os-templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Test', imageAlias: 'ubuntu/noble/cloud' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/os-catalog with 403', async () => {
    const res = await app.request('/api/admin/os-catalog')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/instances/x with 403', async () => {
    const res = await app.request('/api/admin/instances/x')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated PATCH /api/admin/instances/x with 403', async () => {
    const res = await app.request('/api/admin/instances/x', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cores: 2 }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/admin/instances/x/snapshots with 403', async () => {
    const res = await app.request('/api/admin/instances/x/snapshots')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated POST /api/admin/instances/x/snapshots with 403', async () => {
    const res = await app.request('/api/admin/instances/x/snapshots', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'snap0' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/instances/x/snapshots with 401', async () => {
    const res = await app.request('/api/instances/x/snapshots')
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated PATCH /api/instances/x with 401', async () => {
    const res = await app.request('/api/instances/x', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'renamed' }),
    })
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated POST /api/instances/x/reinstall with 401', async () => {
    const res = await app.request('/api/instances/x/reinstall', { method: 'POST' })
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated POST /api/instances/x/ssh-password with 401', async () => {
    const res = await app.request('/api/instances/x/ssh-password', { method: 'POST' })
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated POST /api/instances/x/ssh-session with 401', async () => {
    const res = await app.request('/api/instances/x/ssh-session', { method: 'POST' })
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated DELETE /api/instances/x/ssh-session with 401', async () => {
    const res = await app.request('/api/instances/x/ssh-session', { method: 'DELETE' })
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated GET /api/instances/x/snapshot-schedule with 401', async () => {
    const res = await app.request('/api/instances/x/snapshot-schedule')
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated GET /api/api-keys with 401', async () => {
    const res = await app.request('/api/api-keys')
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated POST /api/api-keys with 401', async () => {
    const res = await app.request('/api/api-keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x' }),
    })
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated GET /api/instances/x/firewall with 401', async () => {
    const res = await app.request('/api/instances/x/firewall')
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated POST /api/instances/x/firewall/rules with 401', async () => {
    const res = await app.request('/api/instances/x/firewall/rules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ direction: 'ingress', action: 'allow' }),
    })
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated GET /api/usage with 401', async () => {
    const res = await app.request('/api/usage')
    assert.equal(res.status, 401)
  })

  it('rejects invalid Bearer tokens with 401', async () => {
    const res = await app.request('/api/instances', {
      headers: { authorization: 'Bearer solstice_invalid' },
    })
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated PUT /api/instances/x/snapshot-schedule with 401', async () => {
    const res = await app.request('/api/instances/x/snapshot-schedule', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ schedule: '@daily' }),
    })
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated GET /api/admin/port-forwards with 403', async () => {
    const res = await app.request('/api/admin/port-forwards')
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated GET /api/instances?scope=all with 401', async () => {
    const res = await app.request('/api/instances?scope=all')
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated POST /api/instances/x/clone with 401', async () => {
    const res = await app.request('/api/instances/x/clone', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'clone-1' }),
    })
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated GET /api/snapshots with 401', async () => {
    const res = await app.request('/api/snapshots')
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated GET /api/port-forwards with 401', async () => {
    const res = await app.request('/api/port-forwards')
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated POST /api/instances/x/port-forwards with 401', async () => {
    const res = await app.request('/api/instances/x/port-forwards', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ containerPort: 80 }),
    })
    assert.equal(res.status, 401)
  })

  it('rejects unauthenticated PATCH /api/admin/settings/legal with 403', async () => {
    const res = await app.request('/api/admin/settings/legal', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ termsUrl: 'https://example.com/terms' }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unauthenticated PATCH /api/admin/settings/network with 403', async () => {
    const res = await app.request('/api/admin/settings/network', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ portRangeStart: 22000, portRangeEnd: 22999 }),
    })
    assert.equal(res.status, 403)
  })
})
