import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, statfsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import { isIPv4 } from 'node:net'

import { getConnInfo } from '@hono/node-server/conninfo'
import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'

import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server'

import { pool, query, queryOne, toIso, type InstanceRow, type OAuthProviderRow, type OsTemplateRow, type SshKeyRow, type UserRow } from './db.ts'
import { incus, incusRequest, type IncusInstance, type IncusInstanceState } from './incus/client.ts'
import { LOCAL_BY_ID, LOCAL_INSTANCE, LOCAL_NODE } from './nodes.ts'
import {
  CHANGE_CODE_LENGTH,
  CHANGE_CODE_TTL_MS,
  authorizeEmailChange,
  cancelEmailChange,
  cancelEmailChangeByToken,
  claimEmailChange,
  consumeEmailChange,
  createEmailChange,
  isChangeCodeShape,
  loadEmailChange,
} from './email-change.ts'
import { listMailbox, mailboxDir, mailTransportName, sendMail } from './mail.ts'
import {
  CEREMONY_COOKIE,
  CEREMONY_TTL_MS,
  authenticationOptions,
  consumeCeremony,
  deletePasskey,
  findPasskeyByCredentialId,
  listPasskeys,
  type PasskeyRow,
  publicPasskey,
  registrationOptions,
  storeCeremony,
  verifyAuthentication,
  verifyRegistration,
} from './passkeys.ts'
import { createMemoryStore, createSqlStore, type RateLimitStore } from './rate-limit.ts'
import { generateNumericCode, hashSecret, matchesSecret } from './secret.ts'
import {
  SESSION_COOKIE,
  SESSION_TTL_LONG_MS,
  SESSION_TTL_SHORT_MS,
  createSession,
  destroySession,
  destroySessionById,
  hashToken,
  listSessions,
  purgeExpiredSessions,
  readSession as lookupSession,
} from './session.ts'
import {
  CODE_LENGTH,
  CODE_TTL_MS,
  consumeEmailVerification,
  consumeEmailVerificationLink,
  createEmailVerification,
  isCodeShape,
} from './verification.ts'
import {
  LOGIN_CODE_TTL_MS,
  consumeLoginCode,
  consumeLoginLink,
  createLoginChallenge,
} from './two-factor.ts'
import { bodyLimit } from 'hono/body-limit'
import {
  ASSET_BYTES,
  AVATAR_BYTES,
  avatarFilename,
  createAssetDirectory,
  deleteAsset,
  listAssets,
  parseDataUrl,
  parseStorageConfig,
  readLocalAsset,
  uploadAsset,
} from './storage.ts'

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function isProduction() {
  return process.env.NODE_ENV === 'production'
}

/*
 * The SQL store is the default because an in-process counter resets on every
 * restart and is not shared between processes, which is exactly when a limit
 * matters least and is needed most.
 */
function createRateLimitStore(): RateLimitStore {
  return process.env.RATE_LIMIT_STORE === 'memory' ? createMemoryStore() : createSqlStore()
}

async function getSystemSettings(): Promise<Record<string, string>> {
  try {
    const rows = await query<{ key: string; value: string }>(`SELECT key, value FROM system_settings WHERE key <> 'theme_history'`)
    return Object.fromEntries(rows.map((r) => [r.key, r.value]))
  } catch {
    return {}
  }
}

const LOGIN_LAYOUTS = ['split', 'centered', 'panels', 'flat', 'sunrise'] as const

function loginLayoutValue(value: unknown) {
  return LOGIN_LAYOUTS.includes(value as (typeof LOGIN_LAYOUTS)[number]) ? value : 'sunrise'
}

const LOGIN_POSITIONS = ['header', 'aboveForm'] as const
const LOGIN_BANNER_MODES = ['preview', 'image'] as const
const LOGIN_LINK_ICONS = ['discord', 'github', 'docs', 'status', 'mail', 'link'] as const
const LOGIN_LINK_LIMIT = 4

function loginPositionValue(value: unknown) {
  return value === 'aboveForm' ? 'aboveForm' : 'header'
}

function loginBannerModeValue(value: unknown) {
  return value === 'image' ? 'image' : 'preview'
}

function loginDimValue(value: unknown) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : 75
}

function safeLoginUrl(value: unknown, allowMailto = false): string | null {
  if (typeof value !== 'string') return null
  const url = value.trim()
  if (!url) return ''
  if (url.startsWith('/') && !url.startsWith('//')) return url.slice(0, 1000)
  if (/^https?:\/\//i.test(url)) return url.slice(0, 1000)
  if (allowMailto && /^mailto:/i.test(url)) return url.slice(0, 1000)
  return null
}

function loginSupportLinksValue(value: unknown) {
  let input = value
  if (typeof value === 'string') {
    try {
      input = JSON.parse(value)
    } catch {
      return []
    }
  }
  if (!Array.isArray(input)) return []
  const links: Array<{ label: string; url: string; icon?: string }> = []
  for (const item of input) {
    if (!item || typeof item !== 'object') continue
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 30) : ''
    const url = safeLoginUrl(item.url, true)
    if (!label || !url) continue
    const icon = LOGIN_LINK_ICONS.includes(item.icon) ? item.icon : undefined
    links.push({ label, url, ...(icon ? { icon } : {}) })
    if (links.length >= LOGIN_LINK_LIMIT) break
  }
  return links
}

const MONO_FONTS = ['geist-mono', 'jetbrains', 'fira', 'system-mono'] as const
const SIDEBAR_MODES = ['default', 'slim'] as const
const MOTION_MODES = ['default', 'reduced'] as const
const CURSOR_STYLES = ['block', 'bar', 'underline'] as const
const ANSI_KEYS = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
] as const

function safeJsonObject(raw: string | undefined): Record<string, any> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function readConsoleTheme(raw: string | undefined) {
  const parsed = safeJsonObject(raw)
  const lineHeight = Number(parsed.lineHeight)
  return {
    preset: typeof parsed.preset === 'string' && parsed.preset ? parsed.preset : 'solstice',
    cursorStyle: CURSOR_STYLES.includes(parsed.cursorStyle) ? parsed.cursorStyle : 'bar',
    lineHeight: Number.isFinite(lineHeight) ? Math.min(1.8, Math.max(1, lineHeight)) : 1.25,
    ...(typeof parsed.background === 'string' && /^#[0-9a-f]{6}$/i.test(parsed.background) ? { background: parsed.background } : {}),
    ...(typeof parsed.foreground === 'string' && /^#[0-9a-f]{6}$/i.test(parsed.foreground) ? { foreground: parsed.foreground } : {}),
    ...(typeof parsed.cursor === 'string' && /^#[0-9a-f]{6}$/i.test(parsed.cursor) ? { cursor: parsed.cursor } : {}),
    ...(typeof parsed.selectionBackground === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(parsed.selectionBackground) ? { selectionBackground: parsed.selectionBackground } : {}),
    ...(parsed.ansi && typeof parsed.ansi === 'object' && !Array.isArray(parsed.ansi)
      ? { ansi: Object.fromEntries(Object.entries(parsed.ansi).filter(([k, v]) => ANSI_KEYS.includes(k as any) && typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v))) }
      : {}),
  }
}

const BORDER_STYLES = ['subtle', 'crisp', 'none'] as const
const CARD_ELEVATIONS = ['flat', 'bordered', 'elevated'] as const
const BUTTON_STYLES = ['solid', 'soft', 'outline'] as const
const TABLE_STYLES = ['lined', 'striped', 'compact'] as const
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function readEmailTheme(raw: string | undefined) {
  const parsed = safeJsonObject(raw)
  const hex = (v: unknown, fb: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fb)
  return {
    enabled: parsed.enabled === true,
    accentColor: hex(parsed.accentColor, '#f97316'),
    backgroundColor: hex(parsed.backgroundColor, '#faf9f7'),
    textColor: hex(parsed.textColor, '#17120d'),
    logoUrl: safeLoginUrl(parsed.logoUrl) ?? '',
    footerText: typeof parsed.footerText === 'string' ? parsed.footerText.trim().slice(0, 200) : '',
  }
}

function readSchedules(raw: string | undefined) {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item) =>
        item && typeof item === 'object' &&
        typeof item.id === 'string' && item.id &&
        typeof item.name === 'string' && item.name.trim() &&
        typeof item.startDate === 'string' && DATE_RE.test(item.startDate) &&
        typeof item.endDate === 'string' && DATE_RE.test(item.endDate) &&
        item.startDate <= item.endDate &&
        typeof item.preset === 'string' && item.preset,
      )
      .slice(0, 12)
      .map((item) => ({
        id: String(item.id).slice(0, 48),
        name: String(item.name).trim().slice(0, 60),
        startDate: item.startDate,
        endDate: item.endDate,
        preset: String(item.preset).slice(0, 48),
        enabled: item.enabled !== false,
        ...(item.snapshot && typeof item.snapshot === 'object' && !Array.isArray(item.snapshot) ? {
          snapshot: {
            ...(typeof item.snapshot.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(item.snapshot.accentColor) ? { accentColor: item.snapshot.accentColor } : {}),
            ...(typeof item.snapshot.surfaceStyle === 'string' ? { surfaceStyle: item.snapshot.surfaceStyle } : {}),
            ...(typeof item.snapshot.radius === 'string' ? { radius: item.snapshot.radius } : {}),
            ...(typeof item.snapshot.font === 'string' ? { font: item.snapshot.font } : {}),
            ...(item.snapshot.density === 'compact' || item.snapshot.density === 'comfortable' ? { density: item.snapshot.density } : {}),
          },
        } : {}),
      }))
  } catch {
    return []
  }
}

function findActiveSchedule(schedules: ReturnType<typeof readSchedules>, today = new Date().toISOString().slice(0, 10)) {
  return schedules.find((s) => s.enabled && s.startDate <= today && today <= s.endDate) ?? null
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value)
  return Number.isFinite(num) ? Math.min(max, Math.max(min, Math.round(num))) : fallback
}

function readTheme(config: Record<string, string>) {
  return {
    preset: config['theme_preset'] || 'solstice',
    accentColor: config['theme_accent_color'] || '#fd9d1e',
    surfaceStyle: config['theme_surface_style'] || 'midnight',
    radius: config['theme_radius'] || 'default',
    font: config['theme_font'] || 'geist',
    monoFont: MONO_FONTS.includes(config.theme_mono_font as any) ? config.theme_mono_font : 'geist-mono',
    sidebarMode: SIDEBAR_MODES.includes(config.theme_sidebar_mode as any) ? config.theme_sidebar_mode : 'default',
    motion: MOTION_MODES.includes(config.theme_motion as any) ? config.theme_motion : 'default',
    consoleTheme: readConsoleTheme(config.theme_console),
    borderStyle: BORDER_STYLES.includes(config.theme_border_style as any) ? config.theme_border_style : 'subtle',
    cardElevation: CARD_ELEVATIONS.includes(config.theme_card_elevation as any) ? config.theme_card_elevation : 'bordered',
    buttonStyle: BUTTON_STYLES.includes(config.theme_button_style as any) ? config.theme_button_style : 'solid',
    tableStyle: TABLE_STYLES.includes(config.theme_table_style as any) ? config.theme_table_style : 'lined',
    panelBackgroundUrl: config.theme_panel_bg_url || '',
    panelBackgroundDim: clampInt(config.theme_panel_bg_dim, 0, 100, 80),
    panelBackgroundBlur: clampInt(config.theme_panel_bg_blur, 0, 24, 0),
    sidebarFooter: config.theme_sidebar_footer || '',
    allowUserOverrides: config.theme_allow_user_overrides !== 'false',
    emailTheme: readEmailTheme(config.theme_email),
    schedules: readSchedules(config.theme_schedules),
    customCss: config['theme_custom_css'] || '',
    defaultMode: config['theme_default_mode'] || 'dark',
    loginLayout: loginLayoutValue(config['theme_login_layout']),
    loginHeading: config['theme_login_heading'] || '',
    loginSubheading: config['theme_login_subheading'] || '',
    loginFooter: config['theme_login_footer'] || '',
    loginLogoUrl: config['theme_login_logo_url'] || '',
    loginLogoPosition: loginPositionValue(config['theme_login_logo_position']),
    loginSupportLinks: loginSupportLinksValue(config['theme_login_support_links']),
    loginLinksPosition: loginPositionValue(config['theme_login_links_position']),
    loginBackgroundUrl: config['theme_login_background_url'] || '',
    loginBackgroundDim: loginDimValue(config['theme_login_background_dim']),
    loginBannerMode: loginBannerModeValue(config['theme_login_banner_mode']),
    density: config.theme_density || 'comfortable',
    palettes: safeJsonObject(config.theme_palettes),
  }
}

function publicOrigin(config?: Record<string, string>) {
  if (config?.['app_url'] && config['app_url'].startsWith('http')) {
    return config['app_url'].replace(/\/+$/, '')
  }
  return (process.env.PUBLIC_ORIGIN ?? 'http://localhost:5173').replace(/\/+$/, '')
}

async function checkIsDemo(): Promise<boolean> {
  if (process.env.DEMO_MODE === 'true') return true
  const config = await getSystemSettings()
  return config['app_demo_mode'] === 'true'
}

function mockDemoIp4(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) & 0xffffffff
  const lastOctet = (Math.abs(hash) % 240) + 10
  return `198.51.100.${lastOctet}`
}

function maskDemoNode(node: { name: string; fqdn: string; ipAddress: string; publicIp?: string }) {
  if (node.fqdn) node.fqdn = 'node.example.test'
  if (node.ipAddress) node.ipAddress = mockDemoIp4(node.name || 'node-ip')
  if (node.publicIp) node.publicIp = mockDemoIp4((node.name || 'node') + '-pub')
}

function mockDemoIp6(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) hash = (hash * 33 + seed.charCodeAt(i)) & 0xffffffff
  const suffix = (Math.abs(hash) % 65535).toString(16).padStart(4, '0')
  return `2001:db8:85a3::${suffix}`
}

/*
 * Rate limits are per client, so the key has to actually identify a client.
 * `x-forwarded-for` is only trustworthy when a proxy we control overwrites it,
 * so it is ignored unless TRUST_PROXY is set — otherwise any caller can forge
 * the header and land in a fresh bucket on every request.
 */
export function clientKey(c: Context) {
  if (process.env.TRUST_PROXY) {
    // Cloudflare's header wins (unspoofable); otherwise the first XFF entry.
    const cf = c.req.header('cf-connecting-ip')?.trim()
    if (cf) return normalizeIp(cf)
    const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
    if (forwarded) return normalizeIp(forwarded)
  }

  try {
    return normalizeIp(getConnInfo(c).remote.address ?? 'unknown')
  } catch {
    return 'unknown'
  }
}

/* Display ::ffff:127.0.0.1 as 127.0.0.1. */
function normalizeIp(ip: string): string {
  return ip.startsWith('::ffff:') ? ip.slice('::ffff:'.length) : ip
}

export async function verifyCaptcha(
  config: Record<string, string>,
  token: string | undefined,
  remoteIp: string,
): Promise<{ ok: boolean; message?: string }> {
  const provider = config['captcha_provider'] ?? 'none'
  if (provider === 'none') return { ok: true }

  if (!token || typeof token !== 'string' || !token.trim()) {
    return { ok: false, message: 'Captcha verification is required.' }
  }

  const secret = config['captcha_secret_key'] || ''
  if (!secret) {
    console.error(`[captcha] Secret key missing for provider: ${provider}`)
    // ponytail: fail closed if captcha provider enabled but secret key missing
    return { ok: false, message: 'Captcha configuration error on server.' }
  }

  try {
    if (provider === 'turnstile') {
      const form = new URLSearchParams()
      form.append('secret', secret)
      form.append('response', token.trim())
      if (remoteIp && remoteIp !== 'unknown') form.append('remoteip', remoteIp)

      const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(6000),
      })
      const data = (await res.json()) as { success?: boolean }
      if (!data.success) return { ok: false, message: 'Captcha verification failed.' }
      return { ok: true }
    }

    if (provider === 'recaptcha' || provider === 'recaptcha_v2' || provider === 'recaptcha_v3') {
      const form = new URLSearchParams()
      form.append('secret', secret)
      form.append('response', token.trim())
      if (remoteIp && remoteIp !== 'unknown') form.append('remoteip', remoteIp)

      const res = await fetch('https://www.google.com/recaptcha/api/siteverify', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(6000),
      })
      const data = (await res.json()) as { success?: boolean; score?: number }
      if (!data.success) return { ok: false, message: 'Captcha verification failed.' }
      if (provider === 'recaptcha_v3' && (typeof data.score !== 'number' || data.score < 0.5)) {
        return { ok: false, message: 'Captcha verification failed suspicious activity check.' }
      }
      return { ok: true }
    }

    if (provider === 'hcaptcha') {
      const form = new URLSearchParams()
      form.append('secret', secret)
      form.append('response', token.trim())
      if (remoteIp && remoteIp !== 'unknown') form.append('remoteip', remoteIp)
      if (config['captcha_site_key']) form.append('sitekey', config['captcha_site_key'])

      const res = await fetch('https://api.hcaptcha.com/siteverify', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(6000),
      })
      const data = (await res.json()) as { success?: boolean }
      if (!data.success) return { ok: false, message: 'Captcha verification failed.' }
      return { ok: true }
    }

    if (provider === 'trycap') {
      // Self-hosted Cap (trycap.dev): instance URL + site key address the
      // verify endpoint, secret goes in the JSON body (never the admin key).
      const apiUrl = (config['captcha_api_url'] || '').replace(/\/+$/, '')
      const sitekey = config['captcha_site_key'] || ''
      if (!apiUrl || !sitekey) {
        console.error('[captcha] Instance URL or site key missing for provider: trycap')
        return { ok: false, message: 'Captcha configuration error on server.' }
      }
      const res = await fetch(`${apiUrl}/${encodeURIComponent(sitekey)}/siteverify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret, response: token.trim() }),
        signal: AbortSignal.timeout(6000),
      })
      const data = (await res.json()) as { success?: boolean }
      if (!data.success) return { ok: false, message: 'Captcha verification failed.' }
      return { ok: true }
    }

    if (provider === 'friendly_captcha') {
      const sitekey = config['captcha_site_key'] || ''
      const res = await fetch('https://api.friendlycaptcha.com/api/v1/siteverify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          solution: token.trim(),
          secret,
          sitekey,
        }),
        signal: AbortSignal.timeout(6000),
      })
      const data = (await res.json()) as { success?: boolean }
      if (!data.success) return { ok: false, message: 'Captcha verification failed.' }
      return { ok: true }
    }

    return { ok: false, message: 'Captcha configuration error on server.' }
  } catch (err) {
    console.error('[captcha] Verification network error:', err)
    return { ok: false, message: 'Captcha verification request failed.' }
  }
}

const SECRET_MASK = '••••••••'

function isSecretReplacement(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.trim() !== SECRET_MASK
}

function publicOAuthProvider(row: OAuthProviderRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    clientId: row.client_id ?? '',
    clientSecret: row.client_secret ? SECRET_MASK : '',
    authUrl: row.auth_url ?? '',
    tokenUrl: row.token_url ?? '',
    infoUrl: row.info_url ?? '',
    basicAuth: !!row.basic_auth,
    scopes: row.scopes ?? '',
    identifierPath: row.identifier_path ?? '$.sub',
    emailPath: row.email_path ?? '$.email',
    usernamePath: row.username_path ?? '',
    firstNamePath: row.first_name_path ?? '',
    lastNamePath: row.last_name_path ?? '',
    avatarUrlTemplate: row.avatar_url_template ?? '',
    overwriteAvatars: !!row.overwrite_avatars,
    loginOnly: !!row.login_only,
    linkViewable: !!row.link_viewable,
    userManageable: !!row.user_manageable,
    enabled: !!row.enabled,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  }
}

/*
 * Minimal JSONPath reader for OAuth profile mapping. Supports `$`,
 * dot segments (`$.user.email`), bracket names (`$['user']['email']`)
 * and numeric indexes (`$.items[0].id`) — enough for provider payloads.
 */
function extractJsonPath(data: unknown, path: string): unknown {
  const trimmed = (path || '').trim()
  if (!trimmed || trimmed === '$') return data
  if (!trimmed.startsWith('$')) return undefined

  let rest = trimmed.slice(1)
  let current: unknown = data
  const segmentPattern = /^(?:\.([A-Za-z0-9_-]+)|\[['"]([^'"\]]+)['"]\]|\[(\d+)\])/

  while (rest.length > 0) {
    const match = segmentPattern.exec(rest)
    if (!match) return undefined
    const key = match[1] ?? match[2] ?? match[3]
    if (current === null || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[key]
    rest = rest.slice(match[0].length)
  }
  return current
}

function jsonPathString(data: unknown, path: string): string | null {
  const value = extractJsonPath(data, path)
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value.trim() ? value.trim() : null
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

/*
 * Resolve an avatar URL template with `{...}` JSONPath placeholders.
 * A lone placeholder (`{$.picture}`) is used verbatim; embedded values are
 * percent-encoded so a provider cannot smuggle a different URL in.
 */
function resolveAvatarTemplate(template: string, info: unknown): string | null {
  const trimmed = (template || '').trim()
  if (!trimmed) return null

  const placeholders = [...trimmed.matchAll(/\{([^{}]+)\}/g)]
  if (placeholders.length === 0) return null

  if (placeholders.length === 1 && placeholders[0][0] === trimmed) {
    const value = jsonPathString(info, placeholders[0][1])
    return value && /^https?:\/\//i.test(value) ? value : null
  }

  let resolved = trimmed
  for (const [raw, path] of placeholders) {
    const value = jsonPathString(info, path)
    if (!value) return null
    resolved = resolved.replace(raw, encodeURIComponent(value))
  }
  return /^https?:\/\//i.test(resolved) ? resolved : null
}

/*
 * Parse an OAuth provider definition file: JSON, or the flat YAML subset
 * Calagopus exports use (top-level `key: scalar` pairs plus a `scopes:`
 * list). Anything nested or exotic is rejected rather than guessed at.
 */
function parseOAuthProviderFile(content: string): Record<string, unknown> {
  const trimmed = content.trim()
  if (!trimmed) throw new Error('File is empty.')

  if (trimmed.startsWith('{')) {
    const parsed: unknown = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JSON must be an object at the top level.')
    }
    return parsed as Record<string, unknown>
  }

  const result: Record<string, unknown> = {}
  let listKey: string | null = null

  function parseScalar(raw: string): unknown {
    const value = raw.trim()
    if (value === '' || value === 'null' || value === '~') return null
    if (/^(true|false)$/i.test(value)) return value.toLowerCase() === 'true'
    const single = /^'(.*)'$/s.exec(value)
    if (single) return single[1].replace(/''/g, "'")
    const double = /^"(.*)"$/s.exec(value)
    if (double) return double[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    return value
  }

  const lines = trimmed.split(/\r?\n/)
  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue

    const indent = rawLine.length - rawLine.trimStart().length
    const line = rawLine.trim()

    if (line.startsWith('- ')) {
      if (indent === 0 || !listKey || !Array.isArray(result[listKey])) {
        throw new Error('Unsupported YAML structure in file.')
      }
      ;(result[listKey] as unknown[]).push(parseScalar(line.slice(2)))
      continue
    }

    const colon = line.indexOf(':')
    if (colon === -1) throw new Error('Unsupported YAML structure in file.')
    if (indent > 0) throw new Error('Unsupported nested YAML in file.')

    const key = line.slice(0, colon).trim()
    const rest = line.slice(colon + 1).trim()
    if (!key) throw new Error('Unsupported YAML structure in file.')

    if (rest === '' || rest === '|' || rest === '>') {
      // Start of a list (or block scalar, which we do not support).
      listKey = key
      result[key] = []
      continue
    }

    listKey = null
    result[key] = parseScalar(rest)
  }

  return result
}

function pagination(c: Context, defaultLimit: number) {
  const limit = Number(c.req.query('limit') ?? defaultLimit)
  const offset = Number(c.req.query('offset') ?? 0)
  return {
    limit: Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 100) : defaultLimit,
    offset: Number.isSafeInteger(offset) && offset > 0 ? offset : 0,
  }
}

async function readSession(token: string | undefined) {
  const session = await lookupSession(token)
  if (!session) return null
  const active = await queryOne('SELECT id FROM users WHERE id = $1 AND NOT is_suspended', [session.user_id])
  return active ? session : null
}

/* Identity for user-scoped routes: session cookie or personal access token.
   Admin routes stay session-only — PATs never grant admin. */
async function authIdentity(
  c: Context,
): Promise<{ user_id: string; via: 'session' | 'pat'; keyId: string | null } | null> {
  const header = c.req.header('authorization') || ''
  const bearer = /^Bearer (.+)$/.exec(header.trim())
  if (bearer) {
    const tokenHash = createHash('sha256').update(bearer[1]).digest('hex')
    const row = await queryOne<{ id: string; user_id: string; expires_at: Date | string | null }>(
      `SELECT k.id, k.user_id, k.expires_at FROM api_keys k JOIN users u ON u.id = k.user_id
       WHERE k.token_hash = $1 AND NOT u.is_suspended`,
      [tokenHash],
    )
    if (!row) return null
    if (row.expires_at && new Date(toIso(row.expires_at)).getTime() < Date.now()) return null
    query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [row.id]).catch(() => {})
    return { user_id: row.user_id, via: 'pat', keyId: row.id }
  }
  const session = await readSession(getCookie(c, SESSION_COOKIE))
  if (!session) return null
  return { user_id: session.user_id, via: 'session', keyId: null }
}

function publicUser(row: UserRow) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    username: row.username ?? null,
    firstName: row.first_name ?? null,
    lastName: row.last_name ?? null,
    language: row.language ?? 'en',
    externalId: row.external_id ?? null,
    isFrozen: !!row.is_frozen,
    isSuspended: !!row.is_suspended,
    themeMode: row.theme_mode ?? 'system',
    themePreset: row.theme_preset ?? '',
    portForwardLimit: row.port_forward_limit ?? null,
    avatarUrl: row.avatar_url ?? null,
    emailVerifiedAt: row.email_verified_at ? toIso(row.email_verified_at) : null,
    isAdmin: !!row.is_admin,
    createdAt: toIso(row.created_at),
  }
}

/** Resolve the signed-in user and reject unless they are a platform admin. */
async function requireAdmin(c: Context) {
  const token = getCookie(c, SESSION_COOKIE)
  if (!token) return null

  const session = await readSession(token)
  if (!session) return null

  const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
  if (!user || !user.is_admin) return null

  return { session, user }
}

export async function logActivity(
  userId: string,
  action: string,
  details: string,
  ip?: string,
  options?: {
    nodeId?: string | null
    instanceId?: string | null
    finishedAt?: Date | string | null
    durationMs?: number | null
    progress?: number
    status?: 'success' | 'failure' | 'running'
  },
) {
  try {
    const finishedAt = options?.finishedAt ?? new Date()
    const durationMs = options?.durationMs ?? 3000
    const progress = options?.progress ?? 100
    const status = options?.status ?? 'success'
    await query(
      `INSERT INTO activity_logs (id, user_id, action, details, ip_address, node_id, instance_id, finished_at, duration_ms, progress, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        randomUUID(),
        userId,
        action,
        details,
        ip ?? null,
        options?.nodeId ?? null,
        options?.instanceId ?? null,
        finishedAt,
        durationMs,
        progress,
        status,
      ],
    )
  } catch (err) {
    console.error('[activity-log] failed:', err)
  }
}

export async function logEmail(recipient: string, subject: string, bodyText: string, userId?: string) {
  try {
    await query(
      'INSERT INTO email_logs (id, user_id, recipient, subject, body_text, status) VALUES ($1, $2, $3, $4, $5, $6)',
      [randomUUID(), userId ?? null, recipient, subject, bodyText, 'sent'],
    )
  } catch (err) {
    console.error('[email-log] failed:', err)
  }
}

function setSessionCookie(c: Context, token: string, expiresAt: string, remember: boolean) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isProduction(),
    path: '/',
    // Without `expires` the browser drops the cookie when it closes, which is
    // what "don't keep me signed in" should mean.
    ...(remember ? { expires: new Date(expiresAt) } : {}),
  })
}

/*
 * The ceremony token rides in its own cookie rather than in the response body, so a
 * script on the page cannot read it back and the challenge stays bound to this
 * browser. It is short-lived because a ceremony is over in seconds.
 */
function setCeremonyCookie(c: Context, token: string) {
  setCookie(c, CEREMONY_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isProduction(),
    path: '/',
    maxAge: Math.floor(CEREMONY_TTL_MS / 1000),
  })
}

function clearCeremonyCookie(c: Context) {
  deleteCookie(c, CEREMONY_COOKIE, { path: '/' })
}

async function readJson(c: Context) {
  try {
    const body = await c.req.json()
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function str(value: unknown) {
  return typeof value === 'string' ? value : ''
}

function findUserByEmail(email: string) {
  return queryOne<UserRow>('SELECT * FROM users WHERE lower(email) = lower($1)', [email])
}

const CODE_TTL_MINUTES = Math.round(CODE_TTL_MS / 60_000)

function verificationEmail(code: string, link: string, appName = 'Solstice') {
  return {
    subject: `Confirm your ${appName} email`,
    text: [
      `Confirm this address to finish setting up your ${appName} account.`,
      '',
      'Open this link:',
      link,
      '',
      'Or enter this code on the confirmation page:',
      '',
      code,
      '',
      `The link and code expire in ${CODE_TTL_MINUTES} minutes. If you did not create an account, you can ignore this email.`,
    ].join('\n'),
    html: [
      `<p>Confirm this address to finish setting up your ${appName} account.</p>`,
      `<p><a href="${link}">Confirm my email</a></p>`,
      '<p>Or enter this code on the confirmation page:</p>',
      `<p style="font-family:ui-monospace,SFMono-Regular,monospace;font-size:26px;letter-spacing:0.18em"><strong>${code}</strong></p>`,
      `<p>The link and code expire in ${CODE_TTL_MINUTES} minutes. If you did not create an account, you can ignore this email.</p>`,
    ].join('\n'),
  }
}

function accountCreatedEmail(name: string, origin: string, appName = 'Solstice') {
  return {
    subject: `Your ${appName} account is ready`,
    text: [
      `Hi ${name},`,
      '',
      `An administrator created a ${appName} account for you.`,
      '',
      'Sign in here:',
      `${origin}/login`,
      '',
      'If you did not expect this account, you can ignore this email.',
    ].join('\n'),
    html: [
      `<p>Hi ${name},</p>`,
      `<p>An administrator created a ${appName} account for you.</p>`,
      `<p><a href="${origin}/login">Sign in to ${appName}</a></p>`,
      '<p>If you did not expect this account, you can ignore this email.</p>',
    ].join('\n'),
  }
}

async function sendVerificationCode(user: UserRow, config?: Record<string, string>) {
  const cfg = config ?? (await getSystemSettings())
  const appName = cfg['app_name'] || 'Solstice'
  const origin = publicOrigin(cfg)
  const verification = await createEmailVerification(user.id)
  const link =
    `${origin}/verify-email` +
    `?email=${encodeURIComponent(user.email)}&token=${encodeURIComponent(verification.linkToken)}`

  try {
    const mailMsg = {
      to: user.email,
      ...verificationEmail(verification.code, link, appName),
    }
    const sent = await sendMail(mailMsg, config)
    await logEmail(user.email, mailMsg.subject, mailMsg.text, user.id)
    console.log(
      sent.filePath
        ? `[verify email] ${user.email} -> ${sent.filePath}`
        : `[verify email] emailed ${user.email}`,
    )
  } catch (error) {
    console.error('[verify email] could not send mail', error)
  }
}

async function confirmAccount(c: Context, userId: string, remember: boolean) {
  const confirmed = await queryOne<UserRow>(
    'UPDATE users SET email_verified_at = now() WHERE id = $1 AND NOT is_suspended RETURNING *',
    [userId],
  )
  if (!confirmed) return null

  const session = await createSession(
    userId,
    remember ? SESSION_TTL_LONG_MS : SESSION_TTL_SHORT_MS,
    c.req.header('user-agent'),
  )
  setSessionCookie(c, session.token, session.expiresAt, remember)
  await logActivity(userId, 'login', 'User verified email and signed in', clientKey(c))

  return publicUser(confirmed)
}

async function requireCurrentUser(c: Context) {
  const session = await authIdentity(c)
  if (!session) return null
  return queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
}

const LOGIN_CODE_TTL_MINUTES = Math.round(LOGIN_CODE_TTL_MS / 60_000)

function loginEmail(link: string, code: string, appName = 'Solstice') {
  return {
    subject: `Sign in to ${appName}`,
    text: [
      `Sign in to your ${appName} account:`,
      '',
      link,
      '',
      'Or enter this code on the sign-in page:',
      '',
      code,
      '',
      `The link and code expire in ${LOGIN_CODE_TTL_MINUTES} minutes. If you were not signing in, you can ignore this email.`,
    ].join('\n'),
    html: [
      `<p>Sign in to your ${appName} account:</p>`,
      `<p><a href="${link}">Sign in</a></p>`,
      '<p>Or enter this code on the sign-in page:</p>',
      `<p style="font-family:ui-monospace,SFMono-Regular,monospace;font-size:26px;letter-spacing:0.18em"><strong>${code}</strong></p>`,
      `<p>The link and code expire in ${LOGIN_CODE_TTL_MINUTES} minutes. If you were not signing in, you can ignore this email.</p>`,
    ].join('\n'),
  }
}

function sshAccessEmail(opts: {
  appName: string
  instanceName: string
  os: string
  sshCmd: string | null
  username: string
  password: string | null
  deployed: boolean
  keysInjected: boolean
  emailExcerpt?: string | null
}) {
  const lines: string[] = []
  if (opts.deployed) {
    lines.push(`Your server ${opts.instanceName} (${opts.os}) has been deployed.`, '')
  } else {
    lines.push(`SSH access for ${opts.instanceName} is ready.`, '')
  }
  if (opts.sshCmd) {
    lines.push('Connect with:', '', opts.sshCmd, '')
  }
  if (opts.password) {
    lines.push('Your one-time root password is:', '', opts.password, '')
    lines.push('Change it after signing in, and keep it somewhere safe — it will not be shown again.', '')
  } else if (opts.keysInjected) {
    lines.push('Your SSH key(s) were installed — sign in with your key, no password needed.', '')
  }
  if (opts.emailExcerpt && opts.emailExcerpt.trim()) {
    lines.push('Notes for this OS template:', '', opts.emailExcerpt.trim(), '')
  }

  const htmlParts: string[] = []
  if (opts.deployed) {
    htmlParts.push(`<p style="margin:0 0 12px">Your server <strong>${opts.instanceName}</strong> (${opts.os}) has been deployed.</p>`)
  } else {
    htmlParts.push(`<p style="margin:0 0 12px">SSH access for <strong>${opts.instanceName}</strong> is ready.</p>`)
  }
  if (opts.sshCmd) {
    htmlParts.push(
      '<p style="margin:0 0 6px">Connect with:</p>',
      `<p style="margin:0 0 14px;font-family:ui-monospace,SFMono-Regular,monospace;background:#18181b;color:#f4f4f5;padding:8px 12px;border-radius:6px;word-break:break-all">${opts.sshCmd}</p>`,
    )
  }
  if (opts.password) {
    htmlParts.push(
      '<p style="margin:0 0 6px">Your one-time root password is:</p>',
      `<p style="margin:0 0 14px;font-family:ui-monospace,SFMono-Regular,monospace;background:#18181b;color:#f4f4f5;padding:8px 12px;border-radius:6px;word-break:break-all"><strong>${opts.password}</strong></p>`,
      '<p style="margin:0 0 14px;font-size:12px;color:#71717a">Change it after signing in, and keep it somewhere safe — it will not be shown again.</p>',
    )
  } else if (opts.keysInjected) {
    htmlParts.push('<p style="margin:0 0 14px;color:#71717a">Your SSH key(s) were installed — sign in with your key, no password needed.</p>')
  }
  if (opts.emailExcerpt && opts.emailExcerpt.trim()) {
    htmlParts.push(
      '<p style="margin:0 0 6px;font-weight:600">Notes for this OS template:</p>',
      `<div style="margin:0 0 14px;padding:10px 14px;border-left:3px solid #fd9d1e;background:#18181b;color:#e4e4e7;border-radius:4px;white-space:pre-wrap;font-size:13px">${opts.emailExcerpt.trim()}</div>`,
    )
  }

  return {
    subject: opts.deployed
      ? `Your server ${opts.instanceName} has been deployed`
      : `SSH access for ${opts.instanceName}`,
    text: lines.join('\n'),
    html: htmlParts.join('\n'),
  }
}

async function sendSshAccessEmail(opts: {
  user: UserRow
  instanceName: string
  os: string
  sshCmd: string | null
  username: string
  password: string | null
  deployed: boolean
  keysInjected: boolean
  emailExcerpt?: string | null
}) {
  const config = await getSystemSettings()
  const appName = config['app_name'] || 'Solstice'
  const mailMsg = {
    to: opts.user.email,
    ...sshAccessEmail({ appName, ...opts }),
  }
  try {
    const sent = await sendMail(mailMsg, config)
    await logEmail(opts.user.email, mailMsg.subject, mailMsg.text, opts.user.id)
    console.log(
      sent.filePath
        ? `Mail stored for ${opts.user.email}: ${sent.filePath}`
        : `Mail sent to ${opts.user.email}`,
    )
    return true
  } catch (err) {
    console.warn('Failed to send SSH access email:', err)
    return false
  }
}

async function sendLoginEmail(user: UserRow, link: string, code: string, appName = 'Solstice', config?: Record<string, string>) {
  const mailMsg = { to: user.email, ...loginEmail(link, code, appName) }
  const sent = await sendMail(mailMsg, config)
  await logEmail(user.email, mailMsg.subject, mailMsg.text, user.id)
  console.log(
    sent.filePath
      ? `[login] ${user.email} -> ${sent.filePath}`
      : `[login] emailed ${user.email}`,
  )
}

const CHANGE_TTL_MINUTES = Math.round(CHANGE_CODE_TTL_MS / 60_000)

function emailChangeCurrentAuthorizeEmail(code: string, newEmail: string, cancelLink: string, appName = 'Solstice') {
  return {
    subject: `Authorize moving your ${appName} account to ${newEmail}`,
    text: [
      `A request was made to change the sign-in address on your ${appName} account to ${newEmail}.`,
      '',
      'To authorize this request, enter this code in the panel:',
      '',
      code,
      '',
      `This code expires in ${CHANGE_TTL_MINUTES} minutes.`,
      '',
      'If you did not make this request, stop it immediately using this link:',
      cancelLink,
    ].join('\n'),
    html: [
      `<p>A request was made to change the sign-in address on your ${appName} account to <strong>${newEmail}</strong>.</p>`,
      '<p>To authorize this request, enter this code in the panel:</p>',
      `<p style="font-family:ui-monospace,SFMono-Regular,monospace;font-size:26px;letter-spacing:0.18em"><strong>${code}</strong></p>`,
      `<p>This code expires in ${CHANGE_TTL_MINUTES} minutes.</p>`,
      `<p>If you did not make this request, <a href="${cancelLink}">stop it immediately</a>.</p>`,
    ].join('\n'),
  }
}

function emailChangeCodeEmail(code: string, newEmail: string, appName = 'Solstice') {
  return {
    subject: `Confirm your new ${appName} address`,
    text: [
      `Enter this code to make ${newEmail} the sign-in address on your ${appName} account:`,
      '',
      code,
      '',
      `It expires in ${CHANGE_TTL_MINUTES} minutes. Until it is entered, the account keeps signing in with its current address.`,
    ].join('\n'),
    html: [
      `<p>Enter this code to make <strong>${newEmail}</strong> the sign-in address on your ${appName} account:</p>`,
      `<p style="font-family:ui-monospace,SFMono-Regular,monospace;font-size:26px;letter-spacing:0.18em"><strong>${code}</strong></p>`,
      `<p>It expires in ${CHANGE_TTL_MINUTES} minutes. Until it is entered, the account keeps signing in with its current address.</p>`,
    ].join('\n'),
  }
}

function emailChangeDoneEmail(oldEmail: string, newEmail: string, appName = 'Solstice') {
  return {
    subject: `Your ${appName} sign-in address has changed`,
    text: [
      `The sign-in address on your ${appName} account is now ${newEmail}.`,
      '',
      `${oldEmail} no longer reaches this account.`,
      '',
      'If this was not you, sign in at the new address and move it back.',
    ].join('\n'),
    html: [
      `<p>The sign-in address on your ${appName} account is now <strong>${newEmail}</strong>.</p>`,
      `<p>${oldEmail} no longer reaches this account.</p>`,
      '<p>If this was not you, sign in at the new address and move it back.</p>',
    ].join('\n'),
  }
}

function deletionEmail(code: string, appName = 'Solstice') {
  return {
    subject: `Confirm deletion of your ${appName} account`,
    text: [
      `You requested to permanently delete your ${appName} account.`,
      '',
      'Enter this code to confirm deletion:',
      '',
      code,
      '',
      'This code expires in 15 minutes. Once confirmed, all your instances, SSH keys, sessions, and data will be destroyed immediately.',
      'If you did not make this request, you can ignore this email and your account remains safe.',
    ].join('\n'),
    html: [
      `<p>You requested to permanently delete your ${appName} account.</p>`,
      '<p>Enter this code to confirm deletion:</p>',
      `<p style="font-family:ui-monospace,SFMono-Regular,monospace;font-size:26px;letter-spacing:0.18em"><strong>${code}</strong></p>`,
      '<p>This code expires in 15 minutes. Once confirmed, all your instances, SSH keys, sessions, and data will be destroyed immediately.</p>',
      '<p>If you did not make this request, you can ignore this email and your account remains safe.</p>',
    ].join('\n'),
  }
}

/* Sends a fresh sign-in challenge (link + code) for a verified account. The
   caller decides whether the account exists and whether the response leaks it. */
async function dispatchLoginChallenge(user: UserRow, remember: boolean, config?: Record<string, string>) {
  const cfg = config ?? (await getSystemSettings())
  const appName = cfg['app_name'] || 'Solstice'
  const origin = publicOrigin(cfg)
  const challenge = await createLoginChallenge(user.id, remember)
  const link =
    `${origin}/login` +
    `?token=${encodeURIComponent(challenge.linkToken)}`

  try {
    await sendLoginEmail(user, link, challenge.code, appName, cfg)
  } catch (error) {
    console.error('[login] could not send mail', error)
    return false
  }

  return true
}

export function createApp(options: { rateLimitStore?: RateLimitStore } = {}) {
  const app = new Hono()
  const store = options.rateLimitStore ?? createRateLimitStore()

  app.onError((err, c) => {
    console.error(`[api error] ${c.req.method} ${c.req.url}:`, err)
    return c.json({ message: 'Internal server error.' }, 500)
  })

  app.post('/api/auth/register', async (c) => {
    const limit = await store.hit(`register:${clientKey(c)}`, 10, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const config = await getSystemSettings()
    if (config['app_enable_registration'] === 'false') {
      return c.json({ message: 'Registration is currently disabled.' }, 403)
    }

    const body = await readJson(c)

    const captchaCheck = await verifyCaptcha(config, str(body.captchaToken || body.captcha_token), clientKey(c))
    if (!captchaCheck.ok) {
      return c.json({ message: captchaCheck.message || 'Captcha verification failed.' }, 400)
    }

    const name = str(body.name).trim()
    const email = str(body.email).trim()

    const fieldErrors: Record<string, string> = {}
    if (!name) fieldErrors.name = 'Enter your name.'
    if (!email) fieldErrors.email = 'Enter your email address.'
    else if (!EMAIL_PATTERN.test(email))
      fieldErrors.email = 'That does not look like a valid email address.'

    if (Object.keys(fieldErrors).length > 0) {
      return c.json({ message: 'Check the highlighted fields.', fieldErrors }, 422)
    }

    const existing = await findUserByEmail(email)
    if (existing) {
      return c.json({ fieldErrors: { email: 'That email is already registered.' } }, 409)
    }

    const isAdminEmail = (process.env.ADMIN_EMAILS ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
      .includes(email.toLowerCase())
    const requireVerification = config['app_require_email_verification'] !== 'false'
    const id = randomUUID()
    const created = await queryOne<UserRow>(
      `INSERT INTO users (id, email, name, is_admin, email_verified_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [id, email, name, isAdminEmail, requireVerification ? null : new Date().toISOString()],
    )
    if (!created) return c.json({ message: 'Could not create the account.' }, 500)

    if (requireVerification) {
      await sendVerificationCode(created, config)
      return c.json({ email: created.email }, 201)
    }

    const session = await createSession(
      created.id,
      SESSION_TTL_SHORT_MS,
      c.req.header('user-agent'),
    )
    setCookie(c, SESSION_COOKIE, session.token, {
      path: '/',
      httpOnly: true,
      secure: isProduction(),
      sameSite: 'Lax',
      maxAge: Math.round(SESSION_TTL_SHORT_MS / 1000),
    })

    return c.json({ email: created.email, autoVerified: true }, 201)
  })

  app.post('/api/auth/login', async (c) => {
    const limit = await store.hit(`login:${clientKey(c)}`, 8, 10 * 60 * 1000)
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSeconds))
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const body = await readJson(c)
    const email = str(body.email).trim()

    if (!email || !EMAIL_PATTERN.test(email)) {
      return c.json({ fieldErrors: { email: 'Enter a valid email address.' } }, 422)
    }

    const config = await getSystemSettings()

    const captchaCheck = await verifyCaptcha(config, str(body.captchaToken || body.captcha_token), clientKey(c))
    if (!captchaCheck.ok) {
      return c.json({ message: captchaCheck.message || 'Captcha verification failed.' }, 400)
    }

    let user = await findUserByEmail(email)
    if (user?.is_suspended) return c.json({ message: 'This account has been suspended.' }, 403)

    if (!user) {
      if (config['app_enable_registration'] === 'false') {
        return c.json({ message: 'Account not found. Registration is disabled.' }, 403)
      }

      const name = str(body.name).trim()
      if (!name) {
        return c.json({ needsName: true, message: 'Please enter your full name to proceed.' }, 200)
      }

      const isAdminEmail = (process.env.ADMIN_EMAILS ?? '')
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
        .includes(email.toLowerCase())
      const requireVerification = config['app_require_email_verification'] !== 'false'
      const id = randomUUID()
      user = await queryOne<UserRow>(
        `INSERT INTO users (id, email, name, is_admin, email_verified_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [id, email, name, isAdminEmail, requireVerification ? null : new Date().toISOString()],
      )
      if (!user) return c.json({ message: 'Could not create the account.' }, 500)
    }

    const requireVerification = config['app_require_email_verification'] !== 'false'
    if (!requireVerification && !user.email_verified_at) {
      await query('UPDATE users SET email_verified_at = now() WHERE id = $1', [user.id])
      user.email_verified_at = new Date()
    }

    if (!requireVerification) {
      const remember = body.remember === true
      const session = await createSession(
        user.id,
        remember ? SESSION_TTL_LONG_MS : SESSION_TTL_SHORT_MS,
        c.req.header('user-agent'),
      )
      setSessionCookie(c, session.token, session.expiresAt, remember)
      await logActivity(user.id, 'login', 'User signed in directly (email verification disabled)', clientKey(c))
      return c.json({ ok: true, directLogin: true, user: publicUser(user) })
    }

    if (user.email_verified_at) {
      await dispatchLoginChallenge(user, body.remember === true, config)
    } else {
      await sendVerificationCode(user, config)
    }

    return c.json({ ok: true })
  })

  app.post('/api/auth/logout', async (c) => {
    await destroySession(getCookie(c, SESSION_COOKIE))
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  app.post('/api/auth/demo', async (c) => {
    const config = await getSystemSettings()
    const isDemo = process.env.DEMO_MODE === 'true' || config['app_demo_mode'] === 'true'
    if (!isDemo) {
      return c.json({ message: 'Demo mode is not enabled.' }, 403)
    }

    const demoUser = await queryOne<UserRow>(
      "SELECT * FROM users WHERE is_admin = true AND NOT is_suspended AND email_verified_at IS NOT NULL ORDER BY created_at ASC LIMIT 1"
    )
    if (!demoUser) {
      return c.json({ message: 'No demo account available.' }, 500)
    }

    const session = await createSession(
      demoUser.id,
      SESSION_TTL_SHORT_MS,
      c.req.header('user-agent'),
    )
    setSessionCookie(c, session.token, session.expiresAt, false)
    await logActivity(demoUser.id, 'demo_login', 'User entered demo mode', clientKey(c))

    return c.json({ user: publicUser(demoUser) })
  })

  app.post('/api/auth/login/verify', async (c) => {
    const limit = await store.hit(`login-verify:${clientKey(c)}`, 10, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const body = await readJson(c)
    const email = str(body.email).trim()
    const code = str(body.code).trim()

    if (!email || !isCodeShape(code)) {
      return c.json({ message: `Enter the ${CODE_LENGTH}-digit code from your email.` }, 422)
    }

    const user = await findUserByEmail(email)
    if (!user || user.is_suspended) {
      return c.json({ message: 'That code is not correct.' }, 400)
    }

    let remember = body.remember === true

    if (user.email_verified_at) {
      const outcome = await consumeLoginCode(user.id, code)

      if (outcome.status === 'too_many') {
        return c.json({ message: 'Too many attempts. Request a new code.' }, 429)
      }
      if (outcome.status === 'expired') {
        return c.json({ message: 'That code has expired. Request a new one.' }, 400)
      }
      if (outcome.status !== 'ok') {
        return c.json({ message: 'That code is not correct.' }, 400)
      }
      remember = outcome.remember
    } else {
      const outcome = await consumeEmailVerification(user.id, code)

      if (outcome === 'too_many') {
        return c.json({ message: 'Too many attempts. Request a new code.' }, 429)
      }
      if (outcome === 'expired') {
        return c.json({ message: 'That code has expired. Request a new one.' }, 400)
      }
      if (outcome !== 'ok') {
        return c.json({ message: 'That code is not correct.' }, 400)
      }

      await query('UPDATE users SET email_verified_at = now() WHERE id = $1', [user.id])
    }

    const session = await createSession(
      user.id,
      remember ? SESSION_TTL_LONG_MS : SESSION_TTL_SHORT_MS,
      c.req.header('user-agent'),
    )
    setSessionCookie(c, session.token, session.expiresAt, remember)
    await logActivity(user.id, 'login', 'User signed in via email code', clientKey(c))

    // Live operator promotion so a fresh install's first user is admin
    // immediately (no restart needed); boot seed remains the backstop.
    const operatorEmails = (process.env.ADMIN_EMAILS ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
    if (operatorEmails.includes(user.email.toLowerCase())) {
      await query('UPDATE users SET is_admin = true WHERE id = $1', [user.id])
    }

    const updated = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [user.id])
    return c.json({ user: publicUser(updated ?? user) })
  })

  app.post('/api/auth/login/link', async (c) => {
    const limit = await store.hit(`login-link:${clientKey(c)}`, 10, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const body = await readJson(c)
    const token = str(body.token).trim()

    if (!token) {
      return c.json({ message: 'That sign-in link is incomplete.' }, 422)
    }

    const outcome = await consumeLoginLink(token)

    if (outcome.status === 'ok') {
      const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1 AND NOT is_suspended', [outcome.userId])
      if (!user) return c.json({ message: 'Not signed in.' }, 401)

      const session = await createSession(
        user.id,
        outcome.remember ? SESSION_TTL_LONG_MS : SESSION_TTL_SHORT_MS,
        c.req.header('user-agent'),
      )
      setSessionCookie(c, session.token, session.expiresAt, outcome.remember)
      await logActivity(user.id, 'login', 'User signed in via magic link', clientKey(c))
      return c.json({ user: publicUser(user) })
    }

    const verifyOutcome = await consumeEmailVerificationLink(token)
    if (verifyOutcome.status === 'ok') {
      const user = await queryOne<UserRow>(
        'UPDATE users SET email_verified_at = now() WHERE id = $1 AND NOT is_suspended RETURNING *',
        [verifyOutcome.userId],
      )
      if (!user) return c.json({ message: 'Not signed in.' }, 401)

      const session = await createSession(
        user.id,
        SESSION_TTL_SHORT_MS,
        c.req.header('user-agent'),
      )
      setSessionCookie(c, session.token, session.expiresAt, false)
      await logActivity(user.id, 'login', 'User verified email via link', clientKey(c))
      return c.json({ user: publicUser(user) })
    }

    if (outcome.status === 'expired' || verifyOutcome.status === 'expired') {
      return c.json({ message: 'That sign-in link has expired. Request a new one.' }, 400)
    }

    return c.json({ message: 'That sign-in link is invalid.' }, 400)
  })

  app.post('/api/auth/login/resend', async (c) => {
    const limit = await store.hit(`login-resend:${clientKey(c)}`, 3, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many requests. Try again shortly.' }, 429)
    }

    const body = await readJson(c)
    const email = str(body.email).trim()

    if (!email || !EMAIL_PATTERN.test(email)) {
      return c.json({ fieldErrors: { email: 'Enter a valid email address.' } }, 422)
    }

    // Anti-oracle: the response never says whether the address has an account.
    const user = await findUserByEmail(email)
    if (user && !user.is_suspended && user.email_verified_at) {
      await dispatchLoginChallenge(user, body.remember === true)
    }

    return c.json({ ok: true })
  })

  app.get('/api/auth/me', async (c) => {
    const session = await readSession(getCookie(c, SESSION_COOKIE))
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    return c.json({
      user: publicUser(user),
      session: { createdAt: toIso(session.created_at), expiresAt: toIso(session.expires_at) },
    })
  })

  app.post('/api/auth/verify-email', async (c) => {
    const limit = await store.hit(`verify:${clientKey(c)}`, 10, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const body = await readJson(c)
    const email = str(body.email).trim()
    const code = str(body.code).trim()

    if (!email || !isCodeShape(code)) {
      return c.json({ message: `Enter the ${CODE_LENGTH}-digit code from your email.` }, 422)
    }

    const user = await findUserByEmail(email)

    if (!user || user.is_suspended) {
      return c.json({ message: 'That code is not correct.' }, 400)
    }

    if (user.email_verified_at) {
      return c.json({ message: 'That account is already confirmed. Sign in instead.' }, 400)
    }

    const outcome = await consumeEmailVerification(user.id, code)

    if (outcome === 'too_many') {
      return c.json({ message: 'Too many attempts. Request a new code.' }, 429)
    }
    if (outcome === 'expired') {
      return c.json({ message: 'That code has expired. Request a new one.' }, 400)
    }
    if (outcome !== 'ok') {
      return c.json({ message: 'That code is not correct.' }, 400)
    }

    const confirmed = await confirmAccount(c, user.id, body.remember === true)
    if (!confirmed) return c.json({ message: 'Could not confirm the account.' }, 403)

    return c.json({ user: confirmed })
  })

  app.post('/api/auth/verify-email/link', async (c) => {
    const limit = await store.hit(`verify-link:${clientKey(c)}`, 10, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const body = await readJson(c)
    const token = str(body.token).trim()

    if (!token) {
      return c.json({ message: 'That confirmation link is incomplete.' }, 422)
    }

    const outcome = await consumeEmailVerificationLink(token)

    if (outcome.status === 'expired') {
      return c.json({ message: 'That link has expired. Request a new one.' }, 400)
    }
    if (outcome.status !== 'ok') {
      return c.json({ message: 'That confirmation link is invalid.' }, 400)
    }

    const confirmed = await confirmAccount(c, outcome.userId, body.remember === true)
    if (!confirmed) return c.json({ message: 'Could not confirm the account.' }, 403)

    return c.json({ user: confirmed })
  })

  app.post('/api/auth/resend-verification', async (c) => {
    const limit = await store.hit(`resend:${clientKey(c)}`, 3, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many requests. Try again shortly.' }, 429)
    }

    const body = await readJson(c)
    const email = str(body.email).trim()

    if (!email || !EMAIL_PATTERN.test(email)) {
      return c.json({ fieldErrors: { email: 'Enter a valid email address.' } }, 422)
    }

    const user = await findUserByEmail(email)
    if (user && !user.is_suspended && !user.email_verified_at) {
      await sendVerificationCode(user)
    }

    return c.json({ ok: true })
  })

  app.get('/api/auth/passkeys', async (c) => {
    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const rows = await listPasskeys(user.id)
    return c.json({ passkeys: rows.map(publicPasskey) })
  })

  app.post('/api/auth/passkeys/register/options', async (c) => {
    const limit = await store.hit(`passkey-register:${clientKey(c)}`, 10, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const config = await getSystemSettings()
    if (config['webauthn_enable_security_keys'] === 'false') {
      return c.json({ message: 'Security keys are disabled by administrator.' }, 403)
    }

    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const existing = await listPasskeys(user.id)
    const options = await registrationOptions(user, existing, config)
    const ceremony = await storeCeremony('registration', user.id, options.challenge)
    setCeremonyCookie(c, ceremony.token)

    return c.json({ options })
  })

  app.post('/api/auth/passkeys/register/verify', async (c) => {
    const config = await getSystemSettings()
    if (config['webauthn_enable_security_keys'] === 'false') {
      return c.json({ message: 'Security keys are disabled by administrator.' }, 403)
    }

    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const body = await readJson(c)
    const response = body.response as RegistrationResponseJSON | undefined

    if (!response || typeof response.id !== 'string') {
      return c.json({ message: 'That registration response is incomplete.' }, 422)
    }

    const ceremony = await consumeCeremony(getCookie(c, CEREMONY_COOKIE) ?? '', 'registration')
    clearCeremonyCookie(c)

    if (!ceremony || ceremony.user_id !== user.id) {
      return c.json({ message: 'That registration has expired. Start again.' }, 400)
    }

    const name = str(body.name).trim().slice(0, 60) || 'Passkey'

    try {
      const created = await verifyRegistration({
        response,
        challenge: ceremony.challenge,
        userId: user.id,
        name,
        config,
      })

      if (!created) return c.json({ message: 'Could not verify that passkey.' }, 400)

      await logActivity(user.id, 'create_passkey', `Registered passkey "${name}"`, clientKey(c))

      const rows = await listPasskeys(user.id)
      const row = rows.find((entry) => entry.id === created.id)

      return c.json({ passkey: row ? publicPasskey(row) : null })
    } catch (error) {
      console.error('[passkey] registration failed', error)
      return c.json({ message: 'Could not verify that passkey.' }, 400)
    }
  })

  app.post('/api/auth/passkeys/login/options', async (c) => {
    const limit = await store.hit(`passkey-login:${clientKey(c)}`, 20, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const config = await getSystemSettings()
    if (config['webauthn_enable_security_keys'] === 'false') {
      return c.json({ message: 'Security keys are disabled by administrator.' }, 403)
    }

    let email = ''
    try {
      const body = await readJson(c)
      if (typeof body?.email === 'string') {
        email = body.email.trim().toLowerCase()
      }
    } catch {
      // Body may be empty or not JSON
    }

    if (config['webauthn_allow_usernameless'] === 'false' && !email) {
      return c.json({ message: 'Usernameless login is disabled. Please provide your email address.' }, 400)
    }

    let credentials: PasskeyRow[] | undefined
    let targetUserId: string | null = null
    if (email) {
      const user = await queryOne<UserRow>('SELECT id FROM users WHERE lower(email) = lower($1) AND NOT is_suspended', [email])
      if (user) {
        credentials = await listPasskeys(user.id)
        targetUserId = user.id
      } else {
        credentials = []
      }
    }

    const options = await authenticationOptions(credentials, config)
    const ceremony = await storeCeremony('authentication', targetUserId, options.challenge)
    setCeremonyCookie(c, ceremony.token)

    return c.json({ options })
  })

  app.post('/api/auth/passkeys/login/verify', async (c) => {
    const limit = await store.hit(`passkey-login-verify:${clientKey(c)}`, 20, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const config = await getSystemSettings()
    if (config['webauthn_enable_security_keys'] === 'false') {
      return c.json({ message: 'Security keys are disabled by administrator.' }, 403)
    }

    const body = await readJson(c)
    const response = body.response as AuthenticationResponseJSON | undefined

    if (!response || typeof response.id !== 'string') {
      return c.json({ message: 'That sign-in response is incomplete.' }, 422)
    }

    const ceremony = await consumeCeremony(getCookie(c, CEREMONY_COOKIE) ?? '', 'authentication')
    clearCeremonyCookie(c)

    if (!ceremony) {
      return c.json({ message: 'That sign-in has expired. Try again.' }, 400)
    }

    const row = await findPasskeyByCredentialId(response.id)
    if (!row) return c.json({ message: 'That passkey is not registered here.' }, 400)

    if (ceremony.user_id && ceremony.user_id !== row.user_id) {
      return c.json({ message: 'That passkey does not belong to this account.' }, 400)
    }

    try {
      const verified = await verifyAuthentication({
        response,
        challenge: ceremony.challenge,
        row,
        config,
      })
      if (!verified) return c.json({ message: 'Could not verify that passkey.' }, 400)

      const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [verified.userId])
      if (!user || user.is_suspended) return c.json({ message: 'Could not verify that passkey.' }, 400)

      // A passkey can only be registered from a signed-in session, and signing in
      // needs a confirmed address, so this is belt-and-braces rather than a live path.
      if (!user.email_verified_at) {
        return c.json({ message: 'Confirm your email address first.', code: 'email_unverified' }, 403)
      }

      /*
       * No second-factor prompt follows. A passkey is already possession plus user
       * verification, which is what the code would have added, so asking for it again
       * would be theatre. GitHub and Google both document the same behaviour, and the
       * account page says so before a passkey is added.
       */
      const remember = body.remember === true
      const session = await createSession(
        user.id,
        remember ? SESSION_TTL_LONG_MS : SESSION_TTL_SHORT_MS,
        c.req.header('user-agent'),
      )
      setSessionCookie(c, session.token, session.expiresAt, remember)
      await logActivity(user.id, 'login', `User signed in with passkey "${row.name}"`, clientKey(c))

      return c.json({ user: publicUser(user) })
    } catch (error) {
      console.error('[passkey] authentication failed', error)
      return c.json({ message: 'Could not verify that passkey.' }, 400)
    }
  })

  app.post('/api/auth/passkeys/:id/remove', async (c) => {
    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const removed = await deletePasskey(user.id, c.req.param('id'))
    if (!removed) return c.json({ message: 'That passkey is not on this account.' }, 404)

    await logActivity(user.id, 'delete_passkey', `Removed passkey ${c.req.param('id')}`, clientKey(c))

    return c.json({ ok: true })
  })

  app.get('/api/auth/change-email', async (c) => {
    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    return c.json({ pending: await loadEmailChange(user.id) })
  })

  /* ── OAuth providers (login + account linking) ───────────────────────── */

  app.get('/api/auth/oauth/providers', async (c) => {
    const rows = await query<OAuthProviderRow>(
      `SELECT * FROM oauth_providers WHERE enabled = true ORDER BY name ASC`,
    )
    return c.json(
      rows.map((p) => ({ id: p.id, name: p.name, description: p.description ?? '' })),
    )
  })

  app.get('/api/admin/oauth/providers', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const rows = await query<OAuthProviderRow & { link_count: number }>(
      `SELECT p.*,
              (SELECT COUNT(*)::int FROM oauth_links l WHERE l.provider_id = p.id) AS link_count
         FROM oauth_providers p
        ORDER BY p.name ASC`,
    )
    return c.json(
      rows.map((p) => ({ ...publicOAuthProvider(p), linkCount: p.link_count })),
    )
  })

  app.post('/api/admin/oauth/providers', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<any>().catch(() => null)
    if (!body || !str(body.name).trim()) {
      return c.json({ message: 'Provider name is required.' }, 400)
    }
    for (const field of ['authUrl', 'tokenUrl', 'infoUrl', 'clientId', 'clientSecret'] as const) {
      if (!str(body[field]).trim()) {
        return c.json({ message: `${field} is required.` }, 400)
      }
    }

    const row = await queryOne<OAuthProviderRow>(
      `INSERT INTO oauth_providers
         (name, description, client_id, client_secret, auth_url, token_url, info_url,
          basic_auth, scopes, identifier_path, email_path, username_path,
          first_name_path, last_name_path, avatar_url_template, overwrite_avatars,
          login_only, link_viewable, user_manageable, enabled)
       VALUES
         ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       RETURNING *`,
      [
        str(body.name).trim(),
        str(body.description).trim(),
        str(body.clientId).trim(),
        str(body.clientSecret).trim(),
        str(body.authUrl).trim(),
        str(body.tokenUrl).trim(),
        str(body.infoUrl).trim(),
        body.basicAuth === true,
        str(body.scopes).trim(),
        str(body.identifierPath).trim() || '$.sub',
        str(body.emailPath).trim() || '$.email',
        str(body.usernamePath).trim(),
        str(body.firstNamePath).trim(),
        str(body.lastNamePath).trim(),
        str(body.avatarUrlTemplate).trim(),
        body.overwriteAvatars === true,
        body.loginOnly === true,
        body.linkViewable !== false,
        body.userManageable !== false,
        body.enabled !== false,
      ],
    )

    await logActivity(
      admin.user.id,
      'create_oauth_provider',
      `Created OAuth provider "${body.name}"`,
      clientKey(c),
    )

    return c.json({ ...publicOAuthProvider(row!), linkCount: 0 }, 201)
  })

  app.patch('/api/admin/oauth/providers/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const body = await c.req.json<any>().catch(() => null)
    if (!body) return c.json({ message: 'Invalid payload.' }, 400)

    const existing = await queryOne<OAuthProviderRow>(
      'SELECT * FROM oauth_providers WHERE id = $1',
      [id],
    )
    if (!existing) return c.json({ message: 'Provider not found.' }, 404)

    const set: Record<string, unknown> = {}
    if (body.name !== undefined) set['name'] = str(body.name).trim()
    if (body.description !== undefined) set['description'] = str(body.description).trim()
    if (body.clientId !== undefined) set['client_id'] = str(body.clientId).trim()
    // Empty secret keeps the stored value so the form never leaks or wipes it.
    if (isSecretReplacement(body.clientSecret)) {
      set['client_secret'] = body.clientSecret.trim()
    }
    if (body.authUrl !== undefined) set['auth_url'] = str(body.authUrl).trim()
    if (body.tokenUrl !== undefined) set['token_url'] = str(body.tokenUrl).trim()
    if (body.infoUrl !== undefined) set['info_url'] = str(body.infoUrl).trim()
    if (body.basicAuth !== undefined) set['basic_auth'] = body.basicAuth === true
    if (body.scopes !== undefined) set['scopes'] = str(body.scopes).trim()
    if (body.identifierPath !== undefined) {
      set['identifier_path'] = str(body.identifierPath).trim() || '$.sub'
    }
    if (body.emailPath !== undefined) set['email_path'] = str(body.emailPath).trim()
    if (body.usernamePath !== undefined) set['username_path'] = str(body.usernamePath).trim()
    if (body.firstNamePath !== undefined) set['first_name_path'] = str(body.firstNamePath).trim()
    if (body.lastNamePath !== undefined) set['last_name_path'] = str(body.lastNamePath).trim()
    if (body.avatarUrlTemplate !== undefined) {
      set['avatar_url_template'] = str(body.avatarUrlTemplate).trim()
    }
    if (body.overwriteAvatars !== undefined) set['overwrite_avatars'] = body.overwriteAvatars === true
    if (body.loginOnly !== undefined) set['login_only'] = body.loginOnly === true
    if (body.linkViewable !== undefined) set['link_viewable'] = body.linkViewable !== false
    if (body.userManageable !== undefined) set['user_manageable'] = body.userManageable !== false
    if (body.enabled !== undefined) set['enabled'] = body.enabled !== false

    const keys = Object.keys(set)
    if (keys.length === 0) return c.json(publicOAuthProvider(existing))

    const values = keys.map((k) => set[k])
    values.push(id)
    const updated = await queryOne<OAuthProviderRow>(
      `UPDATE oauth_providers SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}, updated_at = now()
        WHERE id = $${keys.length + 1} RETURNING *`,
      values,
    )

    await logActivity(
      admin.user.id,
      'update_oauth_provider',
      `Updated OAuth provider "${updated!.name}"`,
      clientKey(c),
    )

    return c.json(publicOAuthProvider(updated!))
  })

  app.delete('/api/admin/oauth/providers/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const existing = await queryOne<{ name: string }>(
      'SELECT name FROM oauth_providers WHERE id = $1',
      [id],
    )
    if (!existing) return c.json({ message: 'Provider not found.' }, 404)

    // Links cascade via FK.
    await query('DELETE FROM oauth_providers WHERE id = $1', [id])

    await logActivity(
      admin.user.id,
      'delete_oauth_provider',
      `Deleted OAuth provider "${existing.name}"`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  /*
   * Import a provider definition (.json/.yml/.yaml) in the Calagopus export
   * shape. Credentials are never part of an export, so the provider is
   * created with empty placeholders — the admin sets the real Client ID and
   * Secret on the edit page afterwards.
   */
  app.post('/api/admin/oauth/providers/import', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<any>().catch(() => null)
    const content = typeof body?.content === 'string' ? body.content : ''
    if (!content.trim()) {
      return c.json({ message: 'No file content provided.' }, 400)
    }
    if (content.length > 64 * 1024) {
      return c.json({ message: 'File is too large (max 64 KB).' }, 400)
    }

    let def: Record<string, unknown>
    try {
      def = parseOAuthProviderFile(content)
    } catch (err) {
      return c.json({ message: (err as Error)?.message || 'Could not parse file.' }, 400)
    }

    const asString = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
    const asBool = (value: unknown, fallback: boolean) =>
      typeof value === 'boolean' ? value : fallback
    const scopes = Array.isArray(def['scopes'])
      ? def['scopes'].filter((s): s is string => typeof s === 'string').join(' ')
      : asString(def['scopes'])

    const name = asString(def['name'])
    const authUrl = asString(def['auth_url'])
    const tokenUrl = asString(def['token_url'])
    const infoUrl = asString(def['info_url'])
    if (!name) return c.json({ message: 'Import is missing the provider name.' }, 400)
    for (const [label, value] of [['Auth URL', authUrl], ['Token URL', tokenUrl], ['Info URL', infoUrl]] as const) {
      if (!value) return c.json({ message: `Import is missing the ${label}.` }, 400)
    }

    const row = await queryOne<OAuthProviderRow>(
      `INSERT INTO oauth_providers
         (name, description, client_id, client_secret, auth_url, token_url, info_url,
          basic_auth, scopes, identifier_path, email_path, username_path,
          first_name_path, last_name_path, avatar_url_template, overwrite_avatars,
          login_only, link_viewable, user_manageable, enabled)
       VALUES
         ($1, $2, '', '', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
       RETURNING *`,
      [
        name,
        asString(def['description']),
        authUrl,
        tokenUrl,
        infoUrl,
        asBool(def['basic_auth'], false),
        scopes,
        asString(def['identifier_path']) || '$.sub',
        asString(def['email_path']) || '$.email',
        asString(def['username_path']),
        asString(def['name_first_path']),
        asString(def['name_last_path']),
        asString(def['avatar_url_template']),
        asBool(def['avatar_overwrite'], false),
        asBool(def['login_only'], false),
        asBool(def['link_viewable'], true),
        asBool(def['user_manageable'], true),
        asBool(def['enabled'], true),
      ],
    )

    await logActivity(
      admin.user.id,
      'import_oauth_provider',
      `Imported OAuth provider "${name}"`,
      clientKey(c),
    )

    return c.json({ ...publicOAuthProvider(row!), linkCount: 0 }, 201)
  })

  /* Static oauth routes are registered before `/:id` so Hono never treats
     `providers` or `links` as a provider id. */

  app.get('/api/auth/oauth/links', async (c) => {
    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const rows = await query<{
      id: string
      identifier: string
      created_at: Date | string
      last_used_at: Date | string | null
      provider_id: string
      provider_name: string
      link_viewable: boolean
      user_manageable: boolean
    }>(
      `SELECT l.id, l.identifier, l.created_at, l.last_used_at,
              p.id AS provider_id, p.name AS provider_name,
              p.link_viewable, p.user_manageable
         FROM oauth_links l
         JOIN oauth_providers p ON p.id = l.provider_id
        WHERE l.user_id = $1
        ORDER BY l.created_at DESC`,
      [user.id],
    )

    return c.json({
      links: rows.map((r) => ({
        id: r.id,
        providerId: r.provider_id,
        providerName: r.provider_name,
        identifier: r.link_viewable ? r.identifier : null,
        userManageable: !!r.user_manageable,
        createdAt: toIso(r.created_at),
        lastUsedAt: r.last_used_at ? toIso(r.last_used_at) : null,
      })),
    })
  })

  app.delete('/api/auth/oauth/links/:id', async (c) => {
    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const link = await queryOne<{ user_id: string; user_manageable: boolean }>(
      `SELECT l.user_id, p.user_manageable
         FROM oauth_links l
         JOIN oauth_providers p ON p.id = l.provider_id
        WHERE l.id = $1`,
      [c.req.param('id')],
    )
    if (!link || link.user_id !== user.id) {
      return c.json({ message: 'Link not found.' }, 404)
    }
    // Admins can always detach; otherwise the provider must allow user management.
    const isAdmin = (await queryOne<{ is_admin: boolean }>(
      'SELECT is_admin FROM users WHERE id = $1',
      [user.id],
    ))?.is_admin
    if (!link.user_manageable && !isAdmin) {
      return c.json({ message: 'This provider does not allow removing the link.' }, 403)
    }

    await query('DELETE FROM oauth_links WHERE id = $1', [c.req.param('id')])
    await logActivity(user.id, 'unlink_oauth', 'Removed an OAuth link', clientKey(c))
    return c.json({ ok: true })
  })

  app.get('/api/auth/oauth/:id/start', async (c) => {
    const provider = await queryOne<OAuthProviderRow>(
      'SELECT * FROM oauth_providers WHERE id = $1',
      [c.req.param('id')],
    )
    if (!provider || !provider.enabled) {
      return c.json({ message: 'Unknown OAuth provider.' }, 404)
    }

    const mode = c.req.query('mode') === 'link' ? 'link' : 'login'
    let userId: string | null = null
    if (mode === 'link') {
      const session = await readSession(getCookie(c, SESSION_COOKIE))
      if (!session) return c.json({ message: 'Not signed in.' }, 401)
      userId = session.user_id
    }

    const state = randomBytes(24).toString('base64url')
    const verifier = randomBytes(48).toString('base64url')
    await query('DELETE FROM oauth_states WHERE expires_at < now()')
    await query(
      `INSERT INTO oauth_states (token_hash, provider_id, user_id, mode, code_verifier, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + interval '10 minutes')`,
      [hashSecret(state), provider.id, userId, mode, verifier],
    )

    // The callback must be reachable by the user's browser, so it uses the
    // configured panel URL (DB `app_url`) rather than this process's local
    // origin, which is wrong behind a tunnel or reverse proxy.
    const config = await getSystemSettings()
    const redirectUri = `${publicOrigin(config)}/api/auth/oauth/${provider.id}`
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: provider.client_id,
      redirect_uri: redirectUri,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })
    if (provider.scopes.trim()) params.set('scope', provider.scopes.trim())

    return c.json({ url: `${provider.auth_url}?${params.toString()}` })
  })

  app.get('/api/auth/oauth/:id', async (c) => {
    const providerId = c.req.param('id')
    const config = await getSystemSettings()
    const origin = publicOrigin(config)
    const fail = (message: string) =>
      c.redirect(`${origin}/login?oauth_error=${encodeURIComponent(message)}`, 302)

    const provider = await queryOne<OAuthProviderRow>(
      'SELECT * FROM oauth_providers WHERE id = $1',
      [providerId],
    )
    if (!provider || !provider.enabled) return fail('Unknown OAuth provider.')
    const prov = provider
    if (c.req.query('error')) return fail('Authorization was denied at the provider.')

    const code = c.req.query('code')
    const state = c.req.query('state')
    if (!code || !state) return fail('Invalid OAuth response.')

    // Single-use: consume the state row so a callback URL cannot be replayed.
    const stateRow = await queryOne<{
      provider_id: string
      user_id: string | null
      mode: string
      code_verifier: string
    }>(
      `DELETE FROM oauth_states WHERE token_hash = $1 AND expires_at > now()
       RETURNING provider_id, user_id, mode, code_verifier`,
      [hashSecret(state)],
    )
    if (!stateRow || stateRow.provider_id !== provider.id) {
      return fail('Expired OAuth session. Please try again.')
    }

    // Must match the redirect_uri sent at `start` (configured panel URL).
    const redirectUri = `${publicOrigin(config)}/api/auth/oauth/${provider.id}`

    // Exchange the code for tokens. The verifier pairs with the
    // code_challenge sent at `start`; without it providers reject
    // the exchange with invalid_grant.
    let accessToken: string | null = null
    try {
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: provider.client_id,
        code_verifier: stateRow.code_verifier,
      })
      if (!provider.basic_auth) form.set('client_secret', provider.client_secret)
      const headers: Record<string, string> = {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      }
      if (provider.basic_auth) {
        headers['authorization'] =
          'Basic ' + Buffer.from(`${provider.client_id}:${provider.client_secret}`).toString('base64')
      }
      const tokenRes = await fetch(provider.token_url, { method: 'POST', headers, body: form })
      const tokenText = await tokenRes.text()
      if (!tokenRes.ok) throw new Error(`Token endpoint responded ${tokenRes.status}`)
      try {
        accessToken = (JSON.parse(tokenText) as any).access_token ?? null
      } catch {
        accessToken = new URLSearchParams(tokenText).get('access_token')
      }
    } catch (err) {
      console.error('[oauth] token exchange failed:', (err as Error)?.message)
      return fail('Could not complete sign-in with the provider.')
    }
    if (!accessToken) return fail('Could not complete sign-in with the provider.')

    // Fetch the user profile.
    let info: unknown = null
    try {
      const infoRes = await fetch(provider.info_url, {
        headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
      })
      if (!infoRes.ok) throw new Error(`Info endpoint responded ${infoRes.status}`)
      info = await infoRes.json()
    } catch (err) {
      console.error('[oauth] info fetch failed:', (err as Error)?.message)
      return fail('Could not read your provider profile.')
    }

    const identifier = jsonPathString(info, provider.identifier_path || '$.sub')
    if (!identifier) return fail('Provider profile has no usable identifier.')
    const email = jsonPathString(info, provider.email_path || '$.email')

    async function maybeImportAvatar(user: UserRow) {
      if (!prov.avatar_url_template.trim() || user.is_frozen) return
      if (user.avatar_url && !prov.overwrite_avatars) return
      const avatarUrl = resolveAvatarTemplate(prov.avatar_url_template, info)
      if (!avatarUrl) return
      await query('UPDATE users SET avatar_url = $1 WHERE id = $2', [avatarUrl, user.id])
    }

    async function signIn(user: UserRow) {
      if (user.is_suspended) return fail('This account has been suspended.')
      const session = await createSession(
        user.id,
        SESSION_TTL_LONG_MS,
        c.req.header('user-agent'),
      )
      setSessionCookie(c, session.token, session.expiresAt, true)
      await query('UPDATE oauth_links SET last_used_at = now() WHERE provider_id = $1 AND user_id = $2', [
        prov.id,
        user.id,
      ])
      await logActivity(user.id, 'login', `Signed in with ${prov.name}`, clientKey(c))
      return c.redirect(`${origin}/dashboard`, 302)
    }

    // Link mode: attach the provider identity to the signed-in account.
    if (stateRow.mode === 'link') {
      const session = await readSession(getCookie(c, SESSION_COOKIE))
      if (!session || session.user_id !== stateRow.user_id) return fail('Sign in before linking an account.')
      const me = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [stateRow.user_id])
      if (!me || me.is_suspended) return fail('Account unavailable.')

      const taken = await queryOne<{ user_id: string }>(
        'SELECT user_id FROM oauth_links WHERE provider_id = $1 AND identifier = $2',
        [provider.id, identifier],
      )
      if (taken && taken.user_id !== me.id) {
        return fail('That provider account is already linked to someone else.')
      }
      if (!taken) {
        await query('INSERT INTO oauth_links (provider_id, user_id, identifier) VALUES ($1, $2, $3)', [
          provider.id,
          me.id,
          identifier,
        ])
        await logActivity(me.id, 'link_oauth', `Linked ${provider.name} account`, clientKey(c))
      }
      await maybeImportAvatar(me)
      return c.redirect(`${origin}/account?oauth=linked`, 302)
    }

    // Login mode: existing link wins.
    const link = await queryOne<{ user_id: string }>(
      'SELECT user_id FROM oauth_links WHERE provider_id = $1 AND identifier = $2',
      [provider.id, identifier],
    )
    if (link) {
      const owner = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [link.user_id])
      if (!owner || owner.is_suspended) return fail('Linked account unavailable.')
      await maybeImportAvatar(owner)
      return signIn(owner)
    }

    if (provider.login_only) {
      return fail('No panel account is linked to that provider identity.')
    }

    // The OIDC claim only vouches for the provider's own email field.
    if (extractJsonPath(info, '$.email_verified') !== true || email !== jsonPathString(info, '$.email')) {
      return fail('Sign in with email first, then link this provider in your account.')
    }
    if (email) {
      const byEmail = await findUserByEmail(email)
      if (byEmail) {
        if (byEmail.is_suspended) return fail('This account has been suspended.')
        await query('INSERT INTO oauth_links (provider_id, user_id, identifier) VALUES ($1, $2, $3)', [
          provider.id,
          byEmail.id,
          identifier,
        ])
        await logActivity(byEmail.id, 'link_oauth', `Linked ${provider.name} account on login`, clientKey(c))
        await maybeImportAvatar(byEmail)
        return signIn(byEmail)
      }
    }

    if (config['app_enable_registration'] === 'false') {
      return fail('No account found and registration is disabled.')
    }
    if (!email || !EMAIL_PATTERN.test(email)) {
      return fail('The provider did not supply a usable email address.')
    }

    const firstName = jsonPathString(info, provider.first_name_path || '')
    const lastName = jsonPathString(info, provider.last_name_path || '')
    const username = jsonPathString(info, provider.username_path || '')
    const displayName = `${firstName ?? ''} ${lastName ?? ''}`.trim() || username || email.split('@')[0]

    const created = await queryOne<UserRow>(
      `INSERT INTO users (id, email, name, first_name, last_name, email_verified_at)
       VALUES ($1, $2, $3, $4, $5, now()) RETURNING *`,
      [randomUUID(), email, displayName, firstName, lastName],
    )
    if (!created) return fail('Could not create your panel account.')
    await query('INSERT INTO oauth_links (provider_id, user_id, identifier) VALUES ($1, $2, $3)', [
      provider.id,
      created.id,
      identifier,
    ])
    await logActivity(created.id, 'register', `Registered via ${provider.name}`, clientKey(c))
    await maybeImportAvatar(created)
    return signIn(created)
  })

  app.post('/api/auth/change-email', async (c) => {
    const sysConfig = await getSystemSettings()
    if (process.env.DEMO_MODE === 'true' || sysConfig['app_demo_mode'] === 'true') {
      return c.json({ message: 'Email change is disabled in demo mode.' }, 403)
    }

    const limit = await store.hit(`change-email:${clientKey(c)}`, 5, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)
    if (user.is_frozen) return c.json({ message: 'Account information is frozen.' }, 403)

    const body = await readJson(c)
    const newEmail = str(body.email).trim()

    const fieldErrors: Record<string, string> = {}
    if (!newEmail) fieldErrors.email = 'Enter the new email address.'
    else if (!EMAIL_PATTERN.test(newEmail)) fieldErrors.email = 'Enter a valid email address.'
    else if (newEmail.toLowerCase() === user.email.toLowerCase()) {
      fieldErrors.email = 'That is already the address on this account.'
    }

    if (Object.keys(fieldErrors).length > 0) {
      return c.json({ message: 'Check the highlighted fields.', fieldErrors }, 422)
    }

    const taken = await findUserByEmail(newEmail)
    if (taken && taken.id !== user.id) {
      return c.json({ fieldErrors: { email: 'That address is already in use.' } }, 409)
    }

    const change = await createEmailChange(user.id, newEmail)
    const cancelLink = `${publicOrigin()}/cancel-email-change?token=${encodeURIComponent(change.cancelToken)}`
    const mailConfig = sysConfig

    // Step 1: Send authorization code and warning link to the CURRENT address.
    try {
      const codeMsg = {
        to: user.email,
        ...emailChangeCurrentAuthorizeEmail(
          change.currentCode,
          newEmail,
          cancelLink,
          mailConfig['app_name'] || 'Solstice',
        ),
      }
      const sent = await sendMail(codeMsg, mailConfig)
      await logEmail(user.email, codeMsg.subject, codeMsg.text, user.id)
      console.log(
        sent.filePath
          ? `[change email] authorize ${user.email} -> ${sent.filePath}`
          : `[change email] emailed authorization code to ${user.email}`,
      )
    } catch (error) {
      console.error('[change email] could not send mail', error)
      return c.json({ message: 'Could not send the confirmation email. Try again shortly.' }, 503)
    }

    return c.json({
      pending: {
        email: newEmail,
        stage: 'awaiting_current',
        expiresAt: change.expiresAt,
      },
    })
  })

  app.post('/api/auth/change-email/authorize', async (c) => {
    const sysConfig = await getSystemSettings()
    if (process.env.DEMO_MODE === 'true' || sysConfig['app_demo_mode'] === 'true') {
      return c.json({ message: 'Email change is disabled in demo mode.' }, 403)
    }

    const limit = await store.hit(`change-email-auth:${clientKey(c)}`, 10, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)
    if (user.is_frozen) return c.json({ message: 'Account information is frozen.' }, 403)

    const body = await readJson(c)
    const code = str(body.code).trim()

    if (!isChangeCodeShape(code)) {
      return c.json({ message: `Enter the ${CHANGE_CODE_LENGTH}-digit code from your email.` }, 422)
    }

    const pending = await loadEmailChange(user.id)
    if (!pending) {
      return c.json({ message: 'No address change is waiting. Start again.' }, 400)
    }

    const result = await authorizeEmailChange(user.id, code)
    if (result.outcome === 'too_many') {
      return c.json({ message: 'Too many attempts. Start the change again.' }, 429)
    }
    if (result.outcome === 'expired') {
      return c.json({ message: 'That code has expired. Start the change again.' }, 400)
    }
    if (result.outcome !== 'ok' || !result.newCode) {
      return c.json({ message: 'That code is not correct.' }, 400)
    }

    // Step 2: Code entered from old email is valid. Send verification code to the NEW email.
    try {
      const codeMsg = {
        to: pending.email,
        ...emailChangeCodeEmail(result.newCode, pending.email, sysConfig['app_name'] || 'Solstice'),
      }
      const sent = await sendMail(codeMsg, sysConfig)
      await logEmail(pending.email, codeMsg.subject, codeMsg.text, user.id)
      console.log(
        sent.filePath
          ? `[change email] verify ${pending.email} -> ${sent.filePath}`
          : `[change email] emailed verification code to ${pending.email}`,
      )
    } catch (error) {
      console.error('[change email] could not send verification mail to new address', error)
      return c.json({ message: 'Could not send the verification email to the new address.' }, 503)
    }

    return c.json({
      pending: {
        email: pending.email,
        stage: 'awaiting_new',
        expiresAt: pending.expiresAt,
      },
    })
  })

  app.post('/api/auth/change-email/verify', async (c) => {
    const sysConfig = await getSystemSettings()
    if (process.env.DEMO_MODE === 'true' || sysConfig['app_demo_mode'] === 'true') {
      return c.json({ message: 'Email change is disabled in demo mode.' }, 403)
    }

    const limit = await store.hit(`change-email-verify:${clientKey(c)}`, 10, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)
    if (user.is_frozen) return c.json({ message: 'Account information is frozen.' }, 403)

    const body = await readJson(c)
    const code = str(body.code).trim()

    if (!isChangeCodeShape(code)) {
      return c.json({ message: `Enter the ${CHANGE_CODE_LENGTH}-digit code from your email.` }, 422)
    }

    const pending = await loadEmailChange(user.id)
    if (!pending) {
      return c.json({ message: 'No address change is waiting. Start again.' }, 400)
    }

    const outcome = await consumeEmailChange(user.id, code)

    if (outcome === 'too_many') {
      return c.json({ message: 'Too many attempts. Start the change again.' }, 429)
    }
    if (outcome === 'expired') {
      return c.json({ message: 'That code has expired. Start the change again.' }, 400)
    }
    if (outcome !== 'ok') {
      return c.json({ message: 'That code is not correct.' }, 400)
    }

    // Re-checked because the address could have been claimed by someone else
    // between the request and this moment.
    const taken = await findUserByEmail(pending.email)
    if (taken && taken.id !== user.id) {
      return c.json({ fieldErrors: { email: 'That address is already in use.' } }, 409)
    }

    const claimed = await claimEmailChange(user.id)
    if (!claimed) return c.json({ message: 'That request is no longer pending.' }, 409)

    const previousEmail = user.email
    const updated = await queryOne<UserRow>(
      'UPDATE users SET email = $1, email_verified_at = now() WHERE id = $2 RETURNING *',
      [claimed.newEmail, user.id],
    )
    if (!updated) return c.json({ message: 'Could not change the address.' }, 500)

    // Anyone signed in elsewhere was authenticated against the old address, so
    // they are dropped and only the browser that proved the new one stays in.
    await query('DELETE FROM sessions WHERE user_id = $1', [user.id])
    const session = await createSession(user.id, SESSION_TTL_SHORT_MS, c.req.header('user-agent'))
    setSessionCookie(c, session.token, session.expiresAt, false)

    try {
      const mailConfig = await getSystemSettings()
      const doneMsg = {
        to: previousEmail,
        ...emailChangeDoneEmail(previousEmail, claimed.newEmail, mailConfig['app_name'] || 'Solstice'),
      }
      await sendMail(doneMsg, mailConfig)
      await logEmail(previousEmail, doneMsg.subject, doneMsg.text, user.id)
    } catch (error) {
      console.error('[change email] could not confirm to the old address', error)
    }

    return c.json({ user: publicUser(updated) })
  })

  app.post('/api/auth/change-email/cancel', async (c) => {
    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    await cancelEmailChange(user.id)
    return c.json({ ok: true })
  })

  app.post('/api/auth/change-email/cancel-link', async (c) => {
    const limit = await store.hit(`change-cancel:${clientKey(c)}`, 10, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const body = await readJson(c)
    const token = str(body.token).trim()

    if (!token) return c.json({ message: 'That link is incomplete.' }, 422)

    const cancelled = await cancelEmailChangeByToken(token)
    if (!cancelled) return c.json({ message: 'That link is no longer valid.' }, 400)

    return c.json({ ok: true })
  })

  app.patch('/api/auth/account', async (c) => {
    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)
    if (user.is_frozen) return c.json({ message: 'Account information is frozen.' }, 403)

    const body = await readJson(c)
    const fieldErrors: Record<string, string> = {}

    let nextName = user.name
    if ('name' in body) {
      const name = str(body.name).trim()
      if (!name) {
        fieldErrors.name = 'Enter your name.'
      } else {
        nextName = name
      }
    }

    let nextAvatarUrl: string | null = user.avatar_url ?? null
    if ('avatarUrl' in body) {
      if (body.avatarUrl === null || body.avatarUrl === '') {
        nextAvatarUrl = null
      } else if (typeof body.avatarUrl === 'string') {
        const val = body.avatarUrl.trim()
        if (!val.startsWith('data:image/') && !val.startsWith('https://') && !val.startsWith('http://') && !val.startsWith('/')) {
          fieldErrors.avatarUrl = 'Avatar must be an image data URL or valid link.'
        } else if (val.startsWith('data:image/')) {
          if (val.length > 5_000_000) {
            fieldErrors.avatarUrl = 'Image is too large (max 5 MB).'
          } else {
            const config = await getSystemSettings()
            const storageConfig = parseStorageConfig(config)
            if (storageConfig.driver === 's3') {
              const parsed = parseDataUrl(val)
              if (!parsed) {
                fieldErrors.avatarUrl = 'Invalid avatar image data.'
              } else {
                try {
                  const uploaded = await uploadAsset({
                    folder: 'avatars',
                    filename: `${user.id}.${parsed.extension}`,
                    buffer: parsed.buffer,
                    contentType: parsed.contentType,
                    config: storageConfig,
                    publicOrigin: publicOrigin(config),
                  })
                  nextAvatarUrl = uploaded.url
                } catch (err: any) {
                  return c.json({ message: `S3 avatar upload failed: ${err?.message || 'Storage error'}` }, 500)
                }
              }
            } else {
              nextAvatarUrl = val
            }
          }
        } else {
          nextAvatarUrl = val
        }
      } else {
        fieldErrors.avatarUrl = 'Invalid avatar format.'
      }
    }

    let nextThemeMode = user.theme_mode ?? 'system'
    if ('themeMode' in body) {
      const mode = str(body.themeMode).trim().toLowerCase()
      if (mode !== 'system' && mode !== 'light' && mode !== 'dark') {
        fieldErrors.themeMode = 'Theme mode must be system, light, or dark.'
      } else {
        nextThemeMode = mode
      }
    }

    let nextThemePreset = user.theme_preset ?? ''
    if ('themePreset' in body) {
      const preset = str(body.themePreset).trim().toLowerCase()
      const settings = await getSystemSettings()
      if (settings.theme_allow_user_overrides === 'false' && preset !== nextThemePreset) {
        fieldErrors.themePreset = 'The administrator has locked panel themes.'
      } else if (preset !== '' && !/^[a-z0-9-]{1,32}$/.test(preset)) {
        fieldErrors.themePreset = 'Unknown theme preset.'
      } else {
        nextThemePreset = preset
      }
    }

    if (Object.keys(fieldErrors).length > 0) {
      return c.json({ message: 'Check the highlighted fields.', fieldErrors }, 422)
    }

    const updated = await queryOne<UserRow>(
      'UPDATE users SET name = $1, avatar_url = $2, theme_mode = $3, theme_preset = $4 WHERE id = $5 RETURNING *',
      [nextName, nextAvatarUrl, nextThemeMode, nextThemePreset, user.id],
    )
    if (!updated) return c.json({ message: 'Could not update the account.' }, 500)

    if (nextName !== user.name) {
      await logActivity(user.id, 'update_profile', `Updated name to "${nextName}"`, clientKey(c))
    }
    if (nextAvatarUrl !== user.avatar_url) {
      await logActivity(user.id, 'update_avatar', nextAvatarUrl ? 'Updated avatar photo' : 'Removed avatar photo', clientKey(c))
    }
    if (nextThemeMode !== (user.theme_mode ?? 'system') || nextThemePreset !== (user.theme_preset ?? '')) {
      await logActivity(user.id, 'update_theme', `Updated appearance settings`, clientKey(c))
    }

    return c.json({ user: publicUser(updated) })
  })

  app.get('/api/auth/sessions', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const rows = await listSessions(user.id)
    const currentHash = hashToken(getCookie(c, SESSION_COOKIE) ?? '')

    return c.json({
      sessions: rows.map((row) => ({
        id: row.token_hash,
        isCurrent: row.token_hash === currentHash,
        userAgent: row.user_agent,
        createdAt: toIso(row.created_at),
        expiresAt: toIso(row.expires_at),
      })),
    })
  })

  app.delete('/api/auth/sessions/:id', async (c) => {
    const session = await readSession(getCookie(c, SESSION_COOKIE))
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const tokenHash = c.req.param('id')
    if (tokenHash === session.token_hash) {
      return c.json({ message: 'Cannot revoke the current session here. Sign out instead.' }, 400)
    }

    const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    await destroySessionById(tokenHash)
    await logActivity(user.id, 'revoke_session', 'Revoked device session', clientKey(c))
    return c.json({ ok: true })
  })

  app.post('/api/auth/delete-account/request', async (c) => {
    const sysConfig = await getSystemSettings()
    if (process.env.DEMO_MODE === 'true' || sysConfig['app_demo_mode'] === 'true') {
      return c.json({ message: 'Account deletion is disabled in demo mode.' }, 403)
    }

    const limit = await store.hit(`delete-req:${clientKey(c)}`, 5, 15 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const code = generateNumericCode(CODE_LENGTH)
    const expiresAt = new Date(Date.now() + CODE_TTL_MS)

    await query(
      `INSERT INTO account_deletions (user_id, code_hash, attempts, created_at, expires_at)
       VALUES ($1, $2, 0, now(), $3)
       ON CONFLICT (user_id) DO UPDATE SET
         code_hash = EXCLUDED.code_hash,
         attempts = 0,
         created_at = now(),
         expires_at = EXCLUDED.expires_at`,
      [user.id, hashSecret(code), expiresAt.toISOString()],
    )

    const mailConfig = await getSystemSettings()
    const mailMsg = { to: user.email, ...deletionEmail(code, mailConfig['app_name'] || 'Solstice') }
    try {
      const sent = await sendMail(mailMsg, mailConfig)
      await logEmail(user.email, mailMsg.subject, mailMsg.text, user.id)
      console.log(
        sent.filePath
          ? `[delete account] ${user.email} -> ${sent.filePath}`
          : `[delete account] emailed ${user.email}`,
      )
    } catch (err) {
      console.error('[delete account] failed to send mail', err)
      return c.json({ message: 'Could not send deletion confirmation code.' }, 500)
    }

    return c.json({ ok: true, email: user.email })
  })

  async function deleteEmptyAccount(id: string, eraseLogsFor?: string) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // Block new FK references before checking ownership in a fresh statement.
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [id])
      if ((await client.query('SELECT 1 FROM instances WHERE user_id = $1 LIMIT 1', [id])).rowCount) {
        await client.query('ROLLBACK')
        return false
      }
      if (eraseLogsFor) {
        await client.query('DELETE FROM email_logs WHERE user_id = $1 OR lower(recipient) = lower($2)', [id, eraseLogsFor])
        await client.query('DELETE FROM activity_logs WHERE user_id = $1', [id])
      }
      await client.query('DELETE FROM users WHERE id = $1', [id])
      await client.query('COMMIT')
      return true
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  app.delete('/api/auth/account', async (c) => {
    const sysConfig = await getSystemSettings()
    if (process.env.DEMO_MODE === 'true' || sysConfig['app_demo_mode'] === 'true') {
      return c.json({ message: 'Account deletion is disabled in demo mode.' }, 403)
    }

    const limit = await store.hit(`delete-account:${clientKey(c)}`, 10, 60 * 60 * 1000)
    if (!limit.allowed) {
      return c.json({ message: 'Too many attempts. Try again shortly.' }, 429)
    }

    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const body = (await readJson(c).catch(() => ({}))) as Record<string, unknown>
    const code = str(body.code).trim()
    const confirmation = str(body.confirmation ?? body.confirmText).trim()

    if (confirmation !== 'DELETE') {
      return c.json({ message: 'You must type DELETE in all capitals to confirm.' }, 400)
    }

    if (!code) {
      return c.json({ message: 'Enter the verification code sent to your email.' }, 400)
    }

    const delRow = await queryOne<{
      code_hash: string
      attempts: number
      expires_at: Date
    }>('SELECT code_hash, attempts, expires_at FROM account_deletions WHERE user_id = $1', [user.id])

    if (!delRow) {
      return c.json({ message: 'No deletion request found. Please request a new code.' }, 400)
    }

    if (new Date(delRow.expires_at).getTime() < Date.now()) {
      await query('DELETE FROM account_deletions WHERE user_id = $1', [user.id])
      return c.json({ message: 'That code has expired. Please request a new code.' }, 400)
    }

    if (delRow.attempts >= 5) {
      await query('DELETE FROM account_deletions WHERE user_id = $1', [user.id])
      return c.json({ message: 'Too many incorrect attempts. Request a new code.' }, 400)
    }

    if (!matchesSecret(delRow.code_hash, code)) {
      await query('UPDATE account_deletions SET attempts = attempts + 1 WHERE user_id = $1', [user.id])
      return c.json({ message: 'That verification code is not correct.' }, 400)
    }

    if (!(await deleteEmptyAccount(user.id, user.email))) {
      return c.json({ message: 'Delete or transfer your servers before deleting your account.' }, 409)
    }
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  app.get('/api/auth/activity', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const { limit, offset } = pagination(c, 20)

    const countRow = await queryOne<{ total: string }>(
      'SELECT count(*) AS total FROM activity_logs WHERE user_id = $1',
      [user.id],
    )
    const rows = await query<{
      id: string
      action: string
      details: string
      ip_address: string | null
      created_at: Date
    }>(
      'SELECT id, action, details, ip_address, created_at FROM activity_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3',
      [user.id, limit, offset],
    )

    const isDemo = await checkIsDemo()
    return c.json({
      total: Number(countRow?.total ?? 0),
      activities: rows.map((r) => ({
        id: r.id,
        action: r.action,
        details: r.details,
        ipAddress: isDemo && r.ip_address ? '198.51.100.1' : r.ip_address,
        createdAt: toIso(r.created_at),
      })),
    })
  })

  app.get('/api/auth/emails', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const { limit, offset } = pagination(c, 20)

    const countRow = await queryOne<{ total: string }>(
      'SELECT count(*) AS total FROM email_logs WHERE user_id = $1',
      [user.id],
    )
    const rows = await query<{
      id: string
      recipient: string
      subject: string
      body_text: string
      status: string
      created_at: Date
    }>(
      'SELECT id, recipient, subject, body_text, status, created_at FROM email_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3',
      [user.id, limit, offset],
    )

    return c.json({
      total: Number(countRow?.total ?? 0),
      emails: rows.map((r) => ({
        id: r.id,
        recipient: r.recipient,
        subject: r.subject,
        bodyText: r.body_text,
        status: r.status,
        createdAt: toIso(r.created_at),
      })),
    })
  })

  app.delete('/api/auth/emails', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    await query('DELETE FROM email_logs WHERE user_id = $1', [user.id])
    await logActivity(user.id, 'clear_emails', 'Cleared sent email history', clientKey(c))
    return c.json({ ok: true })
  })

  app.delete('/api/auth/emails/:id', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const emailId = c.req.param('id')
    await query('DELETE FROM email_logs WHERE id = $1 AND user_id = $2', [emailId, user.id])
    return c.json({ ok: true })
  })

  app.get('/api/auth/export-data', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!user) return c.json({ message: 'Not signed in.' }, 401)

    const userPasskeys = await listPasskeys(user.id)
    const userSessions = await listSessions(user.id)
    const userActivities = await query<{ ip_address: string | null }>(
      'SELECT id, action, details, ip_address, created_at FROM activity_logs WHERE user_id = $1 ORDER BY created_at DESC',
      [user.id],
    )
    const userEmails = await query(
      'SELECT id, recipient, subject, body_text, status, created_at FROM email_logs WHERE user_id = $1 ORDER BY created_at DESC',
      [user.id],
    )

    await logActivity(user.id, 'export_data', 'User requested full GDPR data export', clientKey(c))

    if (await checkIsDemo()) {
      for (const activity of userActivities) {
        if (activity.ip_address) activity.ip_address = '198.51.100.1'
      }
    }

    return c.json({
      exportedAt: new Date().toISOString(),
      account: publicUser(user),
      passkeys: userPasskeys.map(publicPasskey),
      sessions: userSessions.map((s) => ({
        userAgent: s.user_agent,
        createdAt: toIso(s.created_at),
        expiresAt: toIso(s.expires_at),
      })),
      activity: userActivities,
      emails: userEmails,
    })
  })

  const OS_MAP: Record<string, { name: string; alias: string }> = {
    'debian-12': { name: 'Debian 12 Bookworm', alias: 'debian/12' },
    'ubuntu-24': { name: 'Ubuntu 24.04 LTS', alias: 'ubuntu/24.04' },
    'alpine-edge': { name: 'Alpine Linux Edge', alias: 'alpine/edge' },
  }

  function formatBytes(bytes: number): string {
    if (!bytes || bytes <= 0) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
    return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`
  }

  function formatMemory(memoryMb: number): string {
    if (memoryMb >= 1024) {
      const gb = memoryMb / 1024
      return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`
    }
    return `${memoryMb} MB`
  }

  /*
   * Incus reports cumulative CPU nanoseconds, so an instantaneous percentage
   * needs two samples. Kept in memory keyed by instance name; the first
   * sample for a name yields null (shown as "—") instead of a fake number.
   */
  const cpuSamples = new Map<string, { usage: number; at: number }>()

  function cpuPercent(name: string, usageNanos: number, cores: number): number | null {
    const now = Date.now()
    const prev = cpuSamples.get(name)
    cpuSamples.set(name, { usage: usageNanos, at: now })
    if (!prev || now <= prev.at || usageNanos < prev.usage) return null
    const elapsedNs = (now - prev.at) * 1e6
    if (elapsedNs <= 0) return null
    return Math.min(100, Math.round((usageNanos - prev.usage) / (elapsedNs * cores) * 100))
  }

  app.get('/api/instances', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    /* Admins may pass ?scope=all to see every user's servers. */
    let ownerClause = 'AND i.user_id = $1'
    let ownerParams: string[] = [session.user_id]
    if (c.req.query('scope') === 'all') {
      const caller = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
      if (!caller?.is_admin) return c.json({ message: 'Only administrators can list all servers.' }, 403)
      ownerClause = ''
      ownerParams = []
    }

    const dbRows = await query<
      InstanceRow & { location_name: string | null; location_code: string | null; location_city: string | null; node_name: string | null; owner_id: string; owner_email: string; owner_name: string }
    >(
      `SELECT i.*,
              l.name AS location_name,
              l.short_code AS location_code,
              l.city AS location_city,
              COALESCE(NULLIF(n.display_name, ''), n.name) AS node_name,
              u.id AS owner_id,
              u.email AS owner_email,
              u.name AS owner_name
         FROM instances i
         LEFT JOIN nodes n ON n.id = i.node_id
         LEFT JOIN locations l ON l.id = n.location_id
         JOIN users u ON u.id = i.user_id
        WHERE ${LOCAL_INSTANCE} ${ownerClause}
        ORDER BY i.created_at DESC`,
      ownerParams,
    )

    let incusMap = new Map<string, IncusInstance>()
    try {
      const incusList = await incus.listInstances()
      incusMap = new Map(incusList.map((i) => [i.name, i]))
    } catch (err) {
      console.error('Failed to list Incus instances:', err)
    }

    const isDemo = await checkIsDemo()

    const instances = dbRows.map((row) => {
      const live = incusMap.get(row.name)
      const liveStatus = live?.status?.toLowerCase() || ''
      const isRunning = liveStatus === 'running'
      const liveFrozen = liveStatus === 'frozen' || liveStatus === 'freezing'
      // Bare servers (no OS installed yet) have no Incus instance — don't let
      // them masquerade as "stopped" servers.
      const displayStatus = !row.os
        ? 'awaiting_os'
        : isRunning ? 'running' : liveFrozen ? 'frozen' : 'stopped'

      let ip4 = '—'
      let ip6 = '—'
      let totalBytes = 0

      if (live?.state?.network) {
        for (const [ifaceName, iface] of Object.entries(live.state.network)) {
          if (ifaceName === 'lo') continue
          totalBytes += (iface.counters?.bytes_received || 0) + (iface.counters?.bytes_sent || 0)
          for (const addr of iface.addresses || []) {
            if (addr.family === 'inet' && addr.scope === 'global' && ip4 === '—') {
              ip4 = addr.address
            } else if (addr.family === 'inet6' && addr.scope === 'global' && ip6 === '—') {
              ip6 = addr.address
            }
          }
        }
      }

      if (isDemo) {
        if (ip4 !== '—') ip4 = mockDemoIp4(row.name || row.id)
        if (ip6 !== '—') ip6 = mockDemoIp6(row.name || row.id)
      }

      const memBytes = live?.state?.memory?.usage || 0
      const totalMemBytes = (row.memory_mb || 1024) * 1024 * 1024
      const ramUsage =
        isRunning && totalMemBytes > 0
          ? Math.min(100, Math.round((memBytes / totalMemBytes) * 100))
          : 0

      const cpuNanos = live?.state?.cpu?.usage ?? 0
      const cores = row.cores || 1
      const cpuUsage = isRunning ? cpuPercent(row.name, cpuNanos, cores) : null

      const diskTotalBytes = (row.disk_gb || 10) * 1024 * 1024 * 1024
      const diskUsedBytes = live?.state?.disk?.root?.usage ?? -1
      const diskUsage =
        isRunning && diskUsedBytes >= 0 && diskTotalBytes > 0
          ? Math.min(100, Math.round((diskUsedBytes / diskTotalBytes) * 100))
          : null

      const region = row.location_code
        ? `${row.location_city || row.location_name || row.location_code} (${row.location_code})`
        : ''

      return {
        id: row.id,
        name: row.name,
        type: row.type as 'kvm' | 'lxc',
        os: row.os,
        status: displayStatus as 'running' | 'stopped' | 'frozen' | 'awaiting_os',
        ip4,
        ip6,
        cores: row.cores,
        memory: formatMemory(row.memory_mb),
        disk: `${row.disk_gb} GB NVMe`,
        diskGb: row.disk_gb,
        diskUsage,
        nodeName: row.node_name,
        uptime: isRunning
          ? `Since ${new Date(toIso(live?.last_used_at ?? row.created_at)).toLocaleDateString()}`
          : !row.os ? 'Not set up' : 'Stopped',
        region,
        cpuUsage,
        ramUsage,
        bandwidth: formatBytes(totalBytes),
        createdAt: toIso(row.created_at),
        suspended: !!row.suspend_reason,
        owner: { id: row.owner_id, email: row.owner_email, name: row.owner_name },
      }
    })

    return c.json({ instances })
  })

  function templateAvailability(row: {
    eol_action?: string | null
    eol_action_days?: number | null
    eol_warning?: string | null
    eol_warning_days?: number | null
    days_until_eol?: number | string | null
  }): { warning?: string } | null {
    const days = row.days_until_eol == null ? null : Number(row.days_until_eol)
    if (days !== null) {
      const action = row.eol_action || 'none'
      const actionDays = row.eol_action_days ?? 60
      if (action === 'on_date' && days <= 0) return null
      if (action === 'before_date' && days <= actionDays) return null
      if (action === 'after_date' && days <= -actionDays) return null
    }
    if (days !== null && row.eol_warning === 'before_date') {
      const warningDays = row.eol_warning_days ?? 90
      if (days >= 0 && days <= warningDays) {
        return {
          warning: days === 0
            ? 'This OS reaches end of life today.'
            : `This OS reaches end of life in ${days} day${days === 1 ? '' : 's'}.`,
        }
      }
    }
    return {}
  }

  /* Resolve an OS image from an available template; admins may use raw aliases. */
  async function resolveOsSource(body: {
    templateId?: string
    imageAlias?: string
    os?: string
  }, allowLegacy = false): Promise<{
    name: string
    alias: string
    uefi?: boolean
    emailExcerpt?: string
    cloudConfigPre?: string
    cloudConfigAll?: string
    cloudConfigPost?: string
    cloudConfigSsh?: string
    cloudConfigPassword?: string
    networkConfigBridge?: string
    networkConfigRouted?: string
  }> {
    if (body.templateId !== undefined) {
      const id = typeof body.templateId === 'string' ? body.templateId.trim() : ''
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
        throw new Error('Selected OS template is not available.')
      }
      const tpl = await queryOne<{
        name: string
        image_alias: string
        uefi: boolean
        email_excerpt: string
        cloud_config_pre: string
        cloud_config_all: string
        cloud_config_post: string
        cloud_config_ssh: string
        cloud_config_password: string
        network_config_bridge: string
        network_config_routed: string
        eol_action: string
        eol_action_days: number
        eol_warning: string
        eol_warning_days: number
        days_until_eol: number | null
      }>(
        `SELECT t.name, t.image_alias, t.uefi, t.email_excerpt, t.cloud_config_pre,
                t.cloud_config_all, t.cloud_config_post, t.cloud_config_ssh,
                t.cloud_config_password, t.network_config_bridge, t.network_config_routed,
                t.eol_action, t.eol_action_days, t.eol_warning, t.eol_warning_days,
                (t.eol_date - CURRENT_DATE)::int AS days_until_eol
           FROM os_templates t
           LEFT JOIN os_groups g ON g.id = t.group_id
          WHERE t.id = $1 AND t.enabled = true
            AND (t.group_id IS NULL OR g.enabled = true)`,
        [id],
      )
      if (!tpl || !templateAvailability(tpl)) throw new Error('Selected OS template is not available.')
      return {
        name: tpl.name,
        alias: tpl.image_alias,
        uefi: !!tpl.uefi,
        emailExcerpt: tpl.email_excerpt || '',
        cloudConfigPre: tpl.cloud_config_pre || '',
        cloudConfigAll: tpl.cloud_config_all || '',
        cloudConfigPost: tpl.cloud_config_post || '',
        cloudConfigSsh: tpl.cloud_config_ssh || '',
        cloudConfigPassword: tpl.cloud_config_password || '',
        networkConfigBridge: tpl.network_config_bridge || '',
        networkConfigRouted: tpl.network_config_routed || '',
      }
    }
    if (!allowLegacy) throw new Error('An OS template is required.')
    if (body.imageAlias && body.imageAlias.trim()) {
      return { name: body.imageAlias.trim(), alias: body.imageAlias.trim() }
    }
    const osKey = body.os || 'debian-12'
    return OS_MAP[osKey] || { name: 'Debian 12 Bookworm', alias: 'debian/12' }
  }

  async function selectedSshKeys(userId: string, selection: unknown): Promise<string[]> {
    if (selection === undefined) {
      const rows = await query<SshKeyRow>('SELECT public_key FROM ssh_keys WHERE user_id = $1', [userId])
      return rows.map(k => k.public_key)
    }
    if (!Array.isArray(selection) || selection.some(id => typeof id !== 'string' ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))) {
      throw new Error('Invalid SSH key selection.')
    }
    const ids = [...new Set(selection as string[])]
    if (!ids.length) return []
    const rows = await query<SshKeyRow>(
      'SELECT id, public_key FROM ssh_keys WHERE user_id = $1 AND id = ANY($2::uuid[])',
      [userId, ids],
    )
    if (rows.length !== ids.length) throw new Error('Unknown SSH key selection.')
    const byId = new Map(rows.map(row => [row.id, row.public_key]))
    return ids.map(id => byId.get(id)!)
  }

  /* Default node for provisioning: prefer the local socket node, else first node. */
  async function defaultNodeId(): Promise<string | null> {
    const row = await queryOne<{ id: string }>(
      `SELECT id FROM nodes WHERE ${LOCAL_NODE}`,
    )
    return row?.id ?? null
  }

  /* A node with direct SSH off (NAT'ed hypervisor) must not hand out SSH forwards. */
  async function nodeAllowsDirectSsh(nodeId: string | null | undefined): Promise<boolean> {
    if (!nodeId) return true
    const row = await queryOne<{ direct_ssh: boolean }>('SELECT direct_ssh FROM nodes WHERE id = $1', [nodeId])
    return row?.direct_ssh !== false
  }

  app.post('/api/instances', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const user = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!user) return c.json({ message: 'Not signed in.' }, 401)
    if (!user.is_admin) return c.json({ message: 'Only administrators can create servers.' }, 403)

    const body = await c.req
      .json<{
        nodeId?: string
        name?: string
        type?: 'kvm' | 'lxc'
        os?: string
        templateId?: string
        imageAlias?: string
        cores?: number
        memoryMb?: number
        diskGb?: number
        hostname?: string
        timezone?: string
        swapMb?: number
        dnsServers?: string[]
        sshKeyIds?: string[]
        directSsh?: boolean
      }>()
      .catch(() => null)

    if (!body || typeof body.name !== 'string') {
      return c.json({ message: 'Instance name is required.' }, 400)
    }

    const nodeId = await defaultNodeId()
    if (!nodeId || (body.nodeId != null && body.nodeId !== nodeId)) {
      return c.json({ message: 'Instances can only be provisioned on the local Incus node.' }, 409)
    }
    const cleanName = body.name.trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(cleanName)) {
      return c.json(
        { message: 'Name must be 3-32 characters, lowercase alphanumeric and hyphens only.' },
        400,
      )
    }

    const type = body.type === 'kvm' ? 'kvm' : 'lxc'
    let osConfig: Awaited<ReturnType<typeof resolveOsSource>>
    try {
      osConfig = await resolveOsSource({ templateId: body.templateId })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Invalid OS selection.' }, 400)
    }
    const cores = Math.max(1, Math.min(8, Number(body.cores) || 1))
    const memoryMb = Math.max(512, Math.min(16384, Number(body.memoryMb) || 1024))
    const diskGb = Math.max(5, Math.min(200, Number(body.diskGb) || 10))
    const hostname = String(body.hostname || '').trim().toLowerCase()
    if (hostname && !/^[a-z0-9][a-z0-9.-]{0,62}[a-z0-9]$/.test(hostname)) {
      return c.json({ message: 'Hostname must be a valid DNS hostname (letters, digits, hyphens, dots).' }, 400)
    }
    const timezone = String(body.timezone || '').trim()
    if (timezone) {
      let validTz = false
      try {
        validTz = (Intl.supportedValuesOf('timeZone') as string[]).includes(timezone)
      } catch {
        validTz = true
      }
      if (!validTz) return c.json({ message: 'Invalid timezone.' }, 400)
    }
    const swapMb = Math.max(0, Math.min(16384, Number(body.swapMb) || 0))
    const dnsServers = Array.isArray(body.dnsServers)
      ? body.dnsServers.map((d) => String(d).trim()).filter((d) => /^\d{1,3}(\.\d{1,3}){3}$/.test(d)).slice(0, 3)
      : []
    const directSsh = body.directSsh === true

    const existing = await queryOne('SELECT id FROM instances WHERE name = $1', [cleanName])
    if (existing) {
      return c.json({ message: 'An instance with this name already exists.' }, 409)
    }

    const instanceId = randomUUID()

    let sshPublicKeys: string[]
    try {
      sshPublicKeys = await selectedSshKeys(user.id, body.sshKeyIds)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Invalid SSH key selection.' }, 400)
    }

    const targetNode = nodeId
      ? await queryOne<{ cpu_model: string; server_limit: number; primary_network: string }>('SELECT cpu_model, server_limit, primary_network FROM nodes WHERE id = $1', [nodeId])
      : null

    if (targetNode && targetNode.server_limit > 0) {
      const countRow = await queryOne<{ count: string }>(
        'SELECT COUNT(*) AS count FROM instances WHERE node_id = $1',
        [nodeId],
      )
      const currentCount = Number(countRow?.count || 0)
      if (currentCount >= targetNode.server_limit) {
        return c.json({ message: `Node capacity reached: maximum server limit of ${targetNode.server_limit} exceeded.` }, 400)
      }
    }

    const rawQemu =
      type === 'kvm' && targetNode?.cpu_model && targetNode.cpu_model !== 'host'
        ? `-cpu ${targetNode.cpu_model}`
        : undefined

    try {
      await incus.createInstance({
        name: cleanName,
        type: type === 'kvm' ? 'virtual-machine' : 'container',
        imageAlias: osConfig.alias,
        cpu: cores,
        memory: `${memoryMb}MiB`,
        disk: `${diskGb}GiB`,
        sshKeys: sshPublicKeys,
        uefi: osConfig.uefi,
        hostname: hostname || undefined,
        timezone: timezone || undefined,
        swapMb,
        dnsServers,
        rawQemu,
        network: targetNode?.primary_network || 'incusbr0',
        cloudConfigPre: osConfig.cloudConfigPre,
        cloudConfigAll: osConfig.cloudConfigAll,
        cloudConfigPost: osConfig.cloudConfigPost,
        cloudConfigSsh: osConfig.cloudConfigSsh,
        cloudConfigPassword: osConfig.cloudConfigPassword,
        networkConfigBridge: osConfig.networkConfigBridge,
        networkConfigRouted: osConfig.networkConfigRouted,
      })

      // Start the newly provisioned instance
      await incus.setInstanceState(cleanName, 'start').catch((e) => {
        console.warn('Failed to start newly created instance:', e)
      })

      await query(
        `INSERT INTO instances (id, user_id, name, type, os, image_alias, cores, memory_mb, disk_gb, node_id, hostname, timezone, swap_mb, dns_servers)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)`,
        [instanceId, user.id, cleanName, type, osConfig.name, osConfig.alias, cores, memoryMb, diskGb, nodeId, hostname, timezone, swapMb, JSON.stringify(dnsServers)],
      )

      // Password fallback: no SSH keys selected -> generate a root password
      // (returned once, never stored) and enable direct SSH when the node allows it.
      let rootPassword: string | null = null
      let sshHostPort: number | null = null
      const directSshAllowed = await nodeAllowsDirectSsh(nodeId)
      if (directSshAllowed && (sshPublicKeys.length === 0 || directSsh)) {
        try {
          let containerIp: string | null = null
          for (let attempt = 0; attempt < 15 && !containerIp; attempt++) {
            const state = await incus.getInstanceState(cleanName).catch(() => null)
            containerIp = containerGlobalIpv4(state)
            if (!containerIp) await new Promise((r) => setTimeout(r, 3000))
          }
          if (containerIp) {
            const config = await getSystemSettings()
            const { start, end } = portForwardRange(config)
            const taken = new Set(
              (await query<{ host_port: number }>(
                'SELECT host_port FROM port_forwards WHERE host_port BETWEEN $1 AND $2',
                [start, end],
              )).map((r) => r.host_port),
            )
            const free: number[] = []
            for (let port = start; port <= end; port++) if (!taken.has(port)) free.push(port)
            if (free.length > 0) {
              sshHostPort = free[Math.floor(Math.random() * free.length)]
              await attachForward(
                cleanName,
                { kind: 'ssh', host_port: sshHostPort, container_port: 22, protocol: 'tcp' },
                containerIp,
              )
              await query(
                `INSERT INTO port_forwards (id, instance_id, kind, host_port, container_port, protocol)
                 VALUES ($1, $2, 'ssh', $3, 22, 'tcp')`,
                [randomUUID(), instanceId, sshHostPort],
              ).catch(() => {})
            }
          }
        } catch (err: any) {
          console.warn('Direct SSH setup warning:', err?.message)
          sshHostPort = null
        }
      }
      if (sshPublicKeys.length === 0) {
        try {
          rootPassword = await issueRootPassword(cleanName)
        } catch (err: any) {
          console.warn('Root password setup warning:', err?.message)
        }
      }

      await logActivity(
        user.id,
        'create_instance',
        `Created ${type.toUpperCase()} instance "${cleanName}" (${osConfig.name})`,
        clientKey(c),
      )

      let passwordEmailed = false
      try {
        const host = await sshHostFor({ name: cleanName } as InstanceRow)
        passwordEmailed = await sendSshAccessEmail({
          user,
          instanceName: cleanName,
          os: osConfig.name,
          sshCmd: sshHostPort ? `ssh -p ${sshHostPort} root@${host}` : null,
          username: 'root',
          password: rootPassword,
          deployed: true,
          keysInjected: sshPublicKeys.length > 0,
          emailExcerpt: osConfig.emailExcerpt,
        })
      } catch (err: any) {
        console.warn('Access email warning:', err?.message)
      }

      return c.json(
        {
          id: instanceId,
          name: cleanName,
          type,
          os: osConfig.name,
          status: 'running',
          cores,
          memoryMb,
          diskGb,
          hostname: hostname || cleanName,
          timezone: timezone || null,
          swapMb,
          dnsServers,
          sshHostPort,
          passwordEmailed,
        },
        201,
      )
    } catch (err: any) {
      console.error('Incus instance creation failed:', err)
      return c.json({ message: err?.message || 'Failed to provision instance.' }, 500)
    }
  })

  // Install an OS on a bare server (created by an admin without a template).
  // The owner picks the OS from the setup page on first access.
  app.post('/api/instances/:id/install-os', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)
    if (instance.os) {
      return c.json({ message: 'This server already has an OS installed.' }, 409)
    }

    const body = await c.req
      .json<{
        templateId?: string
        hostname?: string
        timezone?: string
        swapMb?: number
        dnsServers?: string[]
        sshKeyIds?: string[]
        directSsh?: boolean
      }>()
      .catch(() => null)
    if (!body?.templateId) return c.json({ message: 'An OS template is required.' }, 400)

    let osConfig
    try {
      osConfig = await resolveOsSource({ templateId: body.templateId })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Invalid OS selection.' }, 400)
    }

    const hostname = String(body.hostname || instance.hostname || '').trim().toLowerCase()
    if (hostname && !/^[a-z0-9][a-z0-9.-]{0,62}[a-z0-9]$/.test(hostname)) {
      return c.json({ message: 'Hostname must be a valid DNS hostname.' }, 400)
    }
    const timezone = String(body.timezone || '').trim()
    if (timezone) {
      let validTz = false
      try {
        validTz = (Intl.supportedValuesOf('timeZone') as string[]).includes(timezone)
      } catch {
        validTz = true
      }
      if (!validTz) return c.json({ message: 'Invalid timezone.' }, 400)
    }
    const swapMb = Math.max(0, Math.min(16384, Number(body.swapMb) || 0))
    const dnsServers = Array.isArray(body.dnsServers)
      ? body.dnsServers.map((d) => String(d).trim()).filter((d) => /^\d{1,3}(\.\d{1,3}){3}$/.test(d)).slice(0, 3)
      : []
    const directSsh = body.directSsh === true

    let sshPublicKeys: string[]
    try {
      sshPublicKeys = await selectedSshKeys(session.user_id, body.sshKeyIds)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Invalid SSH key selection.' }, 400)
    }

    const node = instance.node_id
      ? await queryOne<{ primary_network: string }>('SELECT primary_network FROM nodes WHERE id = $1', [instance.node_id])
      : null

    try {
      await incus.createInstance({
        name: instance.name,
        type: instance.type === 'kvm' ? 'virtual-machine' : 'container',
        imageAlias: osConfig.alias,
        cpu: instance.cores,
        memory: `${instance.memory_mb}MiB`,
        disk: `${instance.disk_gb}GiB`,
        sshKeys: sshPublicKeys,
        uefi: osConfig.uefi,
        hostname: hostname || undefined,
        timezone: timezone || undefined,
        swapMb,
        dnsServers,
        network: node?.primary_network || 'incusbr0',
        cloudConfigPre: osConfig.cloudConfigPre,
        cloudConfigAll: osConfig.cloudConfigAll,
        cloudConfigPost: osConfig.cloudConfigPost,
        cloudConfigSsh: osConfig.cloudConfigSsh,
        cloudConfigPassword: osConfig.cloudConfigPassword,
        networkConfigBridge: osConfig.networkConfigBridge,
        networkConfigRouted: osConfig.networkConfigRouted,
      })
      await incus.setInstanceState(instance.name, 'start').catch((e) => {
        console.warn('Failed to start newly installed instance:', e)
      })

      let rootPassword: string | null = null
      let sshHostPort: number | null = null
      const directSshAllowed = await nodeAllowsDirectSsh(instance.node_id)
      if (directSshAllowed && (sshPublicKeys.length === 0 || directSsh)) {
        try {
          let containerIp: string | null = null
          for (let attempt = 0; attempt < 15 && !containerIp; attempt++) {
            const state = await incus.getInstanceState(instance.name).catch(() => null)
            containerIp = containerGlobalIpv4(state)
            if (!containerIp) await new Promise((r) => setTimeout(r, 3000))
          }
          if (containerIp) {
            const config = await getSystemSettings()
            const { start, end } = portForwardRange(config)
            const taken = new Set(
              (await query<{ host_port: number }>(
                'SELECT host_port FROM port_forwards WHERE host_port BETWEEN $1 AND $2',
                [start, end],
              )).map((r) => r.host_port),
            )
            const free: number[] = []
            for (let port = start; port <= end; port++) if (!taken.has(port)) free.push(port)
            if (free.length > 0) {
              sshHostPort = free[Math.floor(Math.random() * free.length)]
              await attachForward(
                instance.name,
                { kind: 'ssh', host_port: sshHostPort, container_port: 22, protocol: 'tcp' },
                containerIp,
              )
              await query(
                `INSERT INTO port_forwards (id, instance_id, kind, host_port, container_port, protocol)
                 VALUES ($1, $2, 'ssh', $3, 22, 'tcp')`,
                [randomUUID(), instance.id, sshHostPort],
              ).catch(() => {})
            }
          }
        } catch (err: any) {
          console.warn('Direct SSH setup warning:', err?.message)
          sshHostPort = null
        }
      }
      if (sshPublicKeys.length === 0) {
        try {
          rootPassword = await issueRootPassword(instance.name)
        } catch (err: any) {
          console.warn('Root password setup warning:', err?.message)
        }
      }

      await query(
        `UPDATE instances SET os = $1, image_alias = $2, hostname = $3, timezone = $4, swap_mb = $5, dns_servers = $6::jsonb
         WHERE id = $7`,
        [osConfig.name, osConfig.alias, hostname, timezone, swapMb, JSON.stringify(dnsServers), instance.id],
      )

      await logActivity(
        session.user_id,
        'install_os',
        `Installed ${osConfig.name} on "${instance.name}"`,
        clientKey(c),
      )

      let passwordEmailed = false
      try {
        const owner2 = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
        const host = await sshHostFor(instance)
        if (owner2) {
          passwordEmailed = await sendSshAccessEmail({
            user: owner2,
            instanceName: instance.name,
            os: osConfig.name,
            sshCmd: sshHostPort ? `ssh -p ${sshHostPort} root@${host}` : null,
            username: 'root',
            password: rootPassword,
            deployed: true,
            keysInjected: sshPublicKeys.length > 0,
            emailExcerpt: osConfig.emailExcerpt,
          })
        }
      } catch (err: any) {
        console.warn('Access email warning:', err?.message)
      }

      return c.json({
        id: instance.id,
        name: instance.name,
        os: osConfig.name,
        sshHostPort,
        passwordEmailed,
      })
    } catch (err: any) {
      console.error('OS install failed:', err)
      await logActivity(
        session.user_id,
        'install_os',
        `Failed to install OS on "${instance.name}": ${err?.message || 'unknown error'}`,
        clientKey(c),
        {
          instanceId: instance.id,
          nodeId: instance.node_id,
          status: 'failure',
          progress: 100,
          durationMs: 5000,
        },
      ).catch(() => {})
      return c.json({ message: err?.message || 'Failed to install OS.' }, 500)
    }
  })

  app.post('/api/instances/:id/rebuild', (c) => replaceSystem(c, false))
  app.post('/api/instances/:id/reinstall', (c) => replaceSystem(c, true))

  async function replaceSystem(c: Context, reinstall: boolean) {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)
    if (!instance.os) {
      return c.json({ message: 'This server has no OS to rebuild — use the setup page.' }, 409)
    }
    const input = await c.req
      .json<{
        name?: string
        templateId?: string
        hostname?: string
        timezone?: string
        swapMb?: number
        dnsServers?: string[]
        sshKeyIds?: string[]
        directSsh?: boolean
      }>()
      .catch(() => null)
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return c.json({ message: 'Expected a JSON object.' }, 400)
    }
    const body = reinstall ? { templateId: input.templateId } as typeof input : input
    if ((!reinstall || body.templateId !== undefined) &&
        (typeof body.templateId !== 'string' || !body.templateId.trim())) {
      return c.json({ message: 'An OS template is required.' }, 400)
    }
    if ([body.name, body.hostname, body.timezone].some(value => value !== undefined && typeof value !== 'string') ||
        (body.directSsh !== undefined && typeof body.directSsh !== 'boolean')) {
      return c.json({ message: 'Invalid server settings.' }, 400)
    }

    let newName = instance.name
    if (body.name !== undefined) {
      const cleanName = String(body.name).trim().toLowerCase()
      if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(cleanName)) {
        return c.json(
          { message: 'Server name must be 3-32 characters, lowercase alphanumeric and hyphens only.' },
          400,
        )
      }
      if (cleanName !== instance.name) {
        const taken = await queryOne('SELECT id FROM instances WHERE name = $1 AND id <> $2', [cleanName, instance.id])
        if (taken) return c.json({ message: 'A server with this name already exists.' }, 409)
        newName = cleanName
      }
    }

    let osConfig: Awaited<ReturnType<typeof resolveOsSource>>
    try {
      const templateId = body.templateId ?? (await queryOne<{ id: string }>(
        'SELECT id FROM os_templates WHERE image_alias = $1 ORDER BY (name = $2) DESC LIMIT 1',
        [instance.image_alias, instance.os],
      ))?.id
      osConfig = templateId ? await resolveOsSource({ templateId }) : { name: instance.os, alias: instance.image_alias }
      if (!osConfig.alias.trim()) throw new Error('Missing image alias.')
    } catch (err: any) {
      return c.json({ message: err?.message || 'Invalid OS selection.' }, 400)
    }

    const hostname = String(body.hostname || instance.hostname || '').trim().toLowerCase()
    if (hostname && !/^[a-z0-9][a-z0-9.-]{0,62}[a-z0-9]$/.test(hostname)) {
      return c.json({ message: 'Hostname must be a valid DNS hostname.' }, 400)
    }
    const timezone = (body.timezone ?? instance.timezone ?? '').trim()
    if (timezone) {
      try {
        new Intl.DateTimeFormat('en', { timeZone: timezone })
      } catch {
        return c.json({ message: 'Invalid timezone.' }, 400)
      }
    }
    const swapMb = body.swapMb === undefined ? instance.swap_mb ?? 0 : body.swapMb
    const dnsServers = body.dnsServers === undefined ? instance.dns_servers ?? [] : body.dnsServers
    if (!Number.isInteger(swapMb) || swapMb < 0 || swapMb > 16384 || !Array.isArray(dnsServers) ||
        dnsServers.length > 3 || dnsServers.some(ip => typeof ip !== 'string' || !isIPv4(ip))) {
      return c.json({ message: 'Invalid swap size or DNS servers.' }, 400)
    }
    let sshPublicKeys: string[]
    try {
      if (reinstall) {
        if (input.sshKeyIds !== undefined) await selectedSshKeys(instance.user_id, input.sshKeyIds)
        sshPublicKeys = await selectedSshKeys(instance.user_id, undefined)
      } else {
        sshPublicKeys = await selectedSshKeys(instance.user_id, body.sshKeyIds)
      }
    } catch (err: any) {
      return c.json({ message: err?.message || 'Invalid SSH key selection.' }, 400)
    }
    const rebuildNode = instance.node_id
      ? await queryOne<{ primary_network: string; cpu_model: string }>('SELECT primary_network, cpu_model FROM nodes WHERE id = $1', [instance.node_id])
      : null
    const forwards = await query<{ kind: string; host_port: number; container_port: number; protocol: string }>(
      'SELECT kind, host_port, container_port, protocol FROM port_forwards WHERE instance_id = $1', [instance.id],
    )
    let sshHostPort = forwards.find(row => row.kind === 'ssh')?.host_port ?? null
    const directSsh = !reinstall && !sshHostPort && (body.directSsh || !sshPublicKeys.length) && await nodeAllowsDirectSsh(instance.node_id)
    // Keep the old disk and snapshots until the replacement and its proxies are working.
    const backup = `previous-${randomUUID()}`
    let stopped = false, renamed = false, created = false
    try {
      const live = await incus.getInstance(instance.name)
      if (live.status !== 'Stopped') {
        await incus.setInstanceState(instance.name, 'stop', true)
        stopped = true
      }
      await incus.renameInstance(instance.name, backup)
      renamed = true
      await incus.createInstance({
        name: newName,
        type: instance.type === 'kvm' ? 'virtual-machine' : 'container',
        imageAlias: osConfig.alias,
        cpu: instance.cores,
        memory: `${instance.memory_mb}MiB`,
        disk: `${instance.disk_gb}GiB`,
        sshKeys: sshPublicKeys,
        uefi: osConfig.uefi,
        rawQemu: instance.type === 'kvm' && rebuildNode?.cpu_model && rebuildNode.cpu_model !== 'host'
          ? `-cpu ${rebuildNode.cpu_model}` : undefined,
        hostname: hostname || undefined,
        timezone: timezone || undefined,
        swapMb,
        dnsServers,
        network: rebuildNode?.primary_network || 'incusbr0',
        cloudConfigPre: osConfig.cloudConfigPre,
        cloudConfigAll: osConfig.cloudConfigAll,
        cloudConfigPost: osConfig.cloudConfigPost,
        cloudConfigSsh: osConfig.cloudConfigSsh,
        cloudConfigPassword: osConfig.cloudConfigPassword,
        networkConfigBridge: osConfig.networkConfigBridge,
        networkConfigRouted: osConfig.networkConfigRouted,
      })
      created = true
      await incus.setInstanceState(newName, 'start')
      let containerIp: string | null = null
      if (forwards.length || directSsh) {
        for (let attempt = 0; attempt < 15 && !containerIp; attempt++) {
          containerIp = containerGlobalIpv4(await incus.getInstanceState(newName).catch(() => null))
          if (!containerIp) await new Promise(resolve => setTimeout(resolve, 3000))
        }
        if (!containerIp && forwards.length) throw new Error('No IPv4 address available to restore port forwards.')
        if (containerIp) {
          for (const row of forwards) await attachForward(newName, row, containerIp)
        }
      }
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const updated = await client.query(
          `UPDATE instances SET name = $1, os = $2, image_alias = $3, hostname = $4, timezone = $5, swap_mb = $6, dns_servers = $7::jsonb
           WHERE id = $8 AND name = $9 AND user_id = $10`,
          [newName, osConfig.name, osConfig.alias, hostname, timezone, swapMb, JSON.stringify(dnsServers), instance.id, instance.name, instance.user_id],
        )
        if (!updated.rowCount) throw new Error('Server changed during replacement.')
        if (forwards.length) await client.query('UPDATE port_forwards SET container_ip = $1 WHERE instance_id = $2', [containerIp, instance.id])
        await incus.deleteInstance(backup)
        renamed = created = stopped = false
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        client.release()
      }
      if (reinstall) {
        await logActivity(session.user_id, 'reinstall_instance', `Reinstalled "${newName}" with ${osConfig.name}`, clientKey(c))
        return c.json({ ok: true, os: osConfig.name })
      }

      let rootPassword: string | null = null
      if (directSsh && containerIp) {
        try {
          const config = await getSystemSettings()
          const { start, end } = portForwardRange(config)
          const taken = new Set(
            (await query<{ host_port: number }>(
              'SELECT host_port FROM port_forwards WHERE host_port BETWEEN $1 AND $2',
              [start, end],
            )).map((r) => r.host_port),
          )
          const free: number[] = []
          for (let port = start; port <= end; port++) if (!taken.has(port)) free.push(port)
          if (free.length > 0) {
            sshHostPort = free[Math.floor(Math.random() * free.length)]
            const id = randomUUID()
            await query(
              `INSERT INTO port_forwards (id, instance_id, kind, host_port, container_port, protocol, container_ip)
               VALUES ($1, $2, 'ssh', $3, 22, 'tcp', $4)`,
              [id, instance.id, sshHostPort, containerIp],
            )
            try {
              await attachForward(newName, { kind: 'ssh', host_port: sshHostPort, container_port: 22, protocol: 'tcp' }, containerIp)
            } catch (error) {
              await query('DELETE FROM port_forwards WHERE id = $1', [id])
              throw error
            }
          }
        } catch (err: any) {
          console.warn('Direct SSH setup warning:', err?.message)
          sshHostPort = null
        }
      }
      if (sshPublicKeys.length === 0) {
        try {
          rootPassword = await issueRootPassword(newName)
        } catch (err: any) {
          console.warn('Root password setup warning:', err?.message)
        }
      }

      await logActivity(
        session.user_id,
        'rebuild_instance',
        `Rebuilt "${newName}" with ${osConfig.name}`,
        clientKey(c),
      )

      let passwordEmailed = false
      try {
        const owner2 = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [instance.user_id])
        const host = await sshHostFor(instance)
        if (owner2) {
          passwordEmailed = await sendSshAccessEmail({
            user: owner2,
            instanceName: newName,
            os: osConfig.name,
            sshCmd: sshHostPort ? `ssh -p ${sshHostPort} root@${host}` : null,
            username: 'root',
            password: rootPassword,
            deployed: true,
            keysInjected: sshPublicKeys.length > 0,
            emailExcerpt: osConfig.emailExcerpt,
          })
        }
      } catch (err: any) {
        console.warn('Access email warning:', err?.message)
      }

      return c.json({
        id: instance.id,
        name: newName,
        os: osConfig.name,
        sshHostPort,
        passwordEmailed,
      })
    } catch (err: any) {
      console.error('System replacement failed:', err)
      try {
        if (created) {
          await incus.setInstanceState(newName, 'stop', true).catch(() => {})
          await incus.deleteInstance(newName).catch((cleanup) => {
            console.error(`Cleanup of failed replacement "${newName}" failed:`, cleanup)
          })
        }
        if (renamed) await incus.renameInstance(backup, instance.name)
        if (stopped) await incus.setInstanceState(instance.name, 'start')
      } catch (cleanup) {
        console.error(`Recovery failed for ${instance.name} (backup ${backup})`, cleanup)
        return c.json({ message: `Recovery failed. Check ${instance.name} and ${backup} in Incus.` }, 500)
      }
      await logActivity(
        session.user_id,
        reinstall ? 'reinstall_instance' : 'rebuild_instance',
        `Failed to replace "${instance.name}": ${err?.message || 'unknown error'}`,
        clientKey(c),
        {
          instanceId: instance.id,
          nodeId: instance.node_id,
          status: 'failure',
          progress: 100,
          durationMs: 5000,
        },
      ).catch(() => {})
      return c.json({ message: err?.message || 'Failed to rebuild. The previous system may be gone.' }, 500)
    }
  }

  app.post('/api/instances/:id/action', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    const body = await c.req.json<{ action?: string; force?: boolean }>().catch(() => null)
    const action = body?.action
    if (action !== 'start' && action !== 'stop' && action !== 'restart' && action !== 'freeze' && action !== 'unfreeze') {
      return c.json({ message: 'Action must be start, stop, restart, freeze, or unfreeze.' }, 400)
    }
    // Freezing is an owner-level pause (keeps RAM, stops CPU). Administrative
    // suspensions carry a reason and override it: owners cannot act until
    // an admin clears it.
    if ((action === 'freeze' || action === 'unfreeze') && instance.suspend_reason) {
      return c.json(
        { message: 'This server was suspended by an administrator. Contact support.' },
        403,
      )
    }

    try {
      await incus.setInstanceState(
        instance.name,
        action,
        body?.force === true && (action === 'stop' || action === 'restart'),
      )

      // When starting or restarting, auto-heal port forwards and proxy rules
      if (action === 'start' || action === 'restart') {
        setTimeout(async () => {
          for (let attempt = 0; attempt < 10; attempt++) {
            await new Promise((r) => setTimeout(r, 2000))
            const liveState = await incus.getInstanceState(instance.name).catch(() => null)
            const liveIp = containerGlobalIpv4(liveState)
            if (liveIp) {
              await healInstanceForwards(instance.id, instance.name).catch(() => {})
              break
            }
          }
        }, 1000)
      }

      await logActivity(
        session.user_id,
        `${action}_instance`,
        `${action.toUpperCase()} action on instance "${instance.name}"`,
        clientKey(c),
      )
      return c.json({ ok: true, action })
    } catch (err: any) {
      console.error(`Failed to ${action} instance:`, err)
      await logActivity(
        session.user_id,
        `${action}_instance`,
        `Failed ${action.toUpperCase()} action on instance "${instance.name}": ${err?.message || 'unknown error'}`,
        clientKey(c),
        {
          instanceId: instance.id,
          nodeId: instance.node_id,
          status: 'failure',
          progress: 100,
          durationMs: 2000,
        },
      ).catch(() => {})
      return c.json({ message: err?.message || `Failed to ${action} instance.` }, 500)
    }
  })

  /* Rename an owned instance (Incus requires it stopped). */
  app.patch('/api/instances/:id', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    const body = await c.req.json<{ name?: string }>().catch(() => null)
    const cleanName = (body?.name || '').trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(cleanName)) {
      return c.json(
        { message: 'Name must be 3-32 characters, lowercase alphanumeric and hyphens only.' },
        400,
      )
    }
    if (cleanName === instance.name) return c.json({ ok: true, name: cleanName })
    const taken = await queryOne('SELECT id FROM instances WHERE name = $1', [cleanName])
    if (taken) return c.json({ message: 'An instance with this name already exists.' }, 409)

    try {
      const live = await incus.getInstance(instance.name).catch(() => null)
      const liveStatus = (live?.status || '').toLowerCase()
      if (liveStatus === 'running' || liveStatus === 'frozen' || liveStatus === 'freezing') {
        return c.json({ message: 'Stop the server before renaming it.' }, 400)
      }
      await incus.renameInstance(instance.name, cleanName)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to rename in Incus.' }, 500)
    }

    await query('UPDATE instances SET name = $1 WHERE id = $2', [cleanName, instance.id])
    await logActivity(
      session.user_id,
      'rename_instance',
      `Renamed "${instance.name}" to "${cleanName}"`,
      clientKey(c),
    )
    return c.json({ ok: true, name: cleanName })
  })

  /* One-time root password via Incus exec. Returned once, never stored. */
  async function issueRootPassword(instanceName: string): Promise<string> {
    const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789!#$%&*-+=?'
    const bytes = randomBytes(20)
    let password = ''
    for (const b of bytes) password += alphabet[b % alphabet.length]

    // Cloud images ship without sshd and with password/root login disabled.
    // Bring the daemon up in a usable state, then set the password.
    const setupScript = [
      `export DEBIAN_FRONTEND=noninteractive`,
      `command -v sshd >/dev/null || (apt-get update -qq && apt-get install -y -qq openssh-server)`,
      `mkdir -p /etc/ssh/sshd_config.d`,
      `rm -f /etc/ssh/sshd_config.d/99-solstice.conf`,
      `printf 'PasswordAuthentication yes\nPermitRootLogin yes\n' > /etc/ssh/sshd_config.d/00-solstice.conf`,
      `grep -q '^Include /etc/ssh/sshd_config.d/\*.conf' /etc/ssh/sshd_config 2>/dev/null || printf 'Include /etc/ssh/sshd_config.d/*.conf\n' | cat - /etc/ssh/sshd_config > /tmp/sshd_config && mv /tmp/sshd_config /etc/ssh/sshd_config`,
      `(systemctl restart ssh 2>/dev/null || systemctl restart sshd 2>/dev/null || service ssh restart 2>/dev/null || true)`,
      `echo 'root:${password}' | chpasswd`,
    ].join(' && ')
    const ok = await incus.execInstance(instanceName, ['bash', '-c', setupScript], 180)
    if (!ok) throw new Error('Exec did not complete.')
    return password
  }

  app.post('/api/instances/:id/ssh-password', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    let live: IncusInstance | null = null
    try {
      live = await incus.getInstance(instance.name)
    } catch {
      return c.json({ message: 'Instance is not reachable.' }, 400)
    }
    if ((live.status || '').toLowerCase() !== 'running') {
      return c.json({ message: 'Start the server first.' }, 400)
    }

    let password: string
    try {
      password = await issueRootPassword(instance.name)
    } catch (err: any) {
      return c.json(
        { message: err?.message || 'Could not set a password (is the instance reachable?).' },
        500,
      )
    }

    await logActivity(
      session.user_id,
      'ssh_password',
      `Generated an SSH password for "${instance.name}"`,
      clientKey(c),
    )
    const pwUser = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    const forward = await queryOne<{ host_port: number }>(
      'SELECT host_port FROM port_forwards WHERE instance_id = $1',
      [instance.id],
    )
    const host = await sshHostFor(instance)
    const sshCmd = forward ? `ssh -p ${forward.host_port} root@${host}` : null
    let emailed = false
    if (pwUser) {
      emailed = await sendSshAccessEmail({
        user: pwUser,
        instanceName: instance.name,
        os: instance.os,
        sshCmd,
        username: 'root',
        password,
        deployed: false,
        keysInjected: false,
      })
    }
    return c.json({ ok: true, username: 'root', emailed })
  })

  /* NAT port forward for direct SSH: random host port from the admin range
     proxied to the container's sshd. Password issued alongside, shown once. */
  function portForwardRange(config: Record<string, string>): { start: number; end: number } {
    const start = Math.floor(Number(config['port_forward_start'])) || 22000
    const end = Math.floor(Number(config['port_forward_end'])) || 22999
    return { start: Math.max(1024, start), end: Math.min(65535, end) }
  }

  /* Max forwards per user. NULL personal value falls back to the default. */
  function portForwardDefaultLimit(config: Record<string, string>): number {
    const raw = Number(config['port_forward_default_limit'])
    if (Number.isFinite(raw) && raw >= 0) return Math.min(1000, Math.floor(raw))
    return 5
  }

  function effectiveForwardLimit(user: UserRow, config: Record<string, string>): number {
    const personal = user.port_forward_limit
    if (personal !== null && personal !== undefined) {
      const n = Number(personal)
      if (Number.isFinite(n) && n >= 0) return Math.min(1000, Math.floor(n))
    }
    return portForwardDefaultLimit(config)
  }

  async function countUserForwards(userId: string): Promise<number> {
    const row = await queryOne<{ count: string }>(
      `SELECT count(*) FROM port_forwards pf
        JOIN instances i ON i.id = pf.instance_id
       WHERE i.user_id = $1`,
      [userId],
    )
    return Number(row?.count ?? 0)
  }

  /* Reachable address for direct SSH: the node's own FQDN/IP. Never the
     panel origin — SSH cannot traverse the HTTP tunnel. Admins should keep
     node records pointed at reachable addresses. */
  async function sshHostFor(instance: InstanceRow): Promise<string> {
    if (await checkIsDemo()) {
      return mockDemoIp4(instance.name || instance.id || 'demo-host')
    }
    const node = instance.node_id
      ? await queryOne<{ fqdn: string; ip_address: string; public_ip: string }>(
          'SELECT fqdn, ip_address, public_ip FROM nodes WHERE id = $1',
          [instance.node_id],
        )
      : null
    if (node?.public_ip?.trim()) return node.public_ip.trim()
    const isLoopback = (v: string | undefined) =>
      !v || v === 'localhost' || v === '127.0.0.1' || v === '::1'
    if (!isLoopback(node?.fqdn?.trim())) return node!.fqdn.trim()
    if (!isLoopback(node?.ip_address?.trim())) return node!.ip_address.trim()
    return 'localhost'
  }

  /* First global IPv4 across non-loopback interfaces, or null. */
  function containerGlobalIpv4(state: IncusInstanceState | null): string | null {
    if (!state?.network) return null
    for (const [ifaceName, iface] of Object.entries(state.network)) {
      if (ifaceName === 'lo') continue
      const hit = iface.addresses?.find((a) => a.family === 'inet' && a.scope === 'global')
      if (hit) return hit.address
    }
    return null
  }

  /* Device names for a forward row. The SSH forward keeps its legacy name. */
  function forwardDeviceNames(kind: string, hostPort: number, protocol: string): Array<{ name: string; proto: 'tcp' | 'udp' }> {
    if (kind === 'ssh') return [{ name: 'solstice-ssh', proto: 'tcp' }]
    if (protocol === 'both') {
      return [
        { name: `solstice-pf-${hostPort}-tcp`, proto: 'tcp' },
        { name: `solstice-pf-${hostPort}-udp`, proto: 'udp' },
      ]
    }
    if (protocol === 'udp') return [{ name: `solstice-pf-${hostPort}-udp`, proto: 'udp' }]
    return [{ name: `solstice-pf-${hostPort}`, proto: 'tcp' }]
  }

  /* NAT proxies need a static address on the managed NIC. */
  async function attachForward(
    instanceName: string,
    row: { kind: string; host_port: number; container_port: number; protocol: string },
    containerIp: string,
  ) {
    await incus.mergeInstanceDevices(instanceName, async (devices, expanded) => {
      const nic = devices.eth0 ?? expanded.eth0
      let network = nic?.network
      if (!network && !nic?.parent) {
        const nets = await incusRequest<any[]>('GET', '/1.0/networks?recursion=1').catch(() => null)
        const prefix = containerIp.split('.').slice(0, 3).join('.') + '.'
        network = nets?.metadata?.find(n => n.config?.['ipv4.address']?.startsWith(prefix))?.name ?? 'incusbr0'
      }
      devices.eth0 = { type: 'nic', name: 'eth0', ...nic, 'ipv4.address': containerIp }
      if (network) devices.eth0.network = network
      for (const dev of forwardDeviceNames(row.kind, row.host_port, row.protocol)) {
        devices[dev.name] = {
          type: 'proxy',
          nat: 'true',
          listen: `${dev.proto}:0.0.0.0:${row.host_port}`,
          connect: `${dev.proto}:${containerIp}:${row.container_port}`,
        }
      }
    })
    return containerIp
  }

  async function detachForward(
    instanceName: string,
    row: { kind: string; host_port: number; protocol: string },
  ) {
    for (const dev of forwardDeviceNames(row.kind, row.host_port, row.protocol)) {
      await incus.deleteInstanceDevice(instanceName, dev.name).catch(() => {})
    }
  }

  /* If the container's DHCP lease changed, repoint every proxy and update rows. */
  async function healInstanceForwards(instanceId: string, instanceName: string) {
    const state = await incus.getInstanceState(instanceName).catch(() => null)
    const liveIp = containerGlobalIpv4(state)
    if (!liveIp) return
    const rows = await query<{ id: string; kind: string; host_port: number; container_port: number; protocol: string; container_ip: string }>(
      'SELECT id, kind, host_port, container_port, protocol, container_ip FROM port_forwards WHERE instance_id = $1',
      [instanceId],
    )
    for (const row of rows) {
      if (row.container_ip === liveIp) continue
      try {
        await detachForward(instanceName, row)
        await attachForward(instanceName, row, liveIp)
        await query('UPDATE port_forwards SET container_ip = $1 WHERE id = $2', [liveIp, row.id])
      } catch (e: any) {
        console.warn('Forward heal warning:', e?.message)
      }
    }
  }

  app.get('/api/instances/:id/ssh-forward', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    const available = await nodeAllowsDirectSsh(instance.node_id)
    const forward = await queryOne<{ host_port: number; container_port: number }>(
      `SELECT host_port, container_port FROM port_forwards
        WHERE instance_id = $1 AND kind = 'ssh'`,
      [instance.id],
    )
    if (!forward) return c.json({ forward: null, available })
    await healInstanceForwards(instance.id, instance.name).catch((e: any) =>
      console.warn('Forward heal warning:', e?.message),
    )
    return c.json({
      forward: {
        host: await sshHostFor(instance),
        hostPort: forward.host_port,
        containerPort: forward.container_port,
        username: 'root',
      },
      available,
    })
  })

  app.post('/api/instances/:id/ssh-forward', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    if (!(await nodeAllowsDirectSsh(instance.node_id))) {
      return c.json(
        { message: 'Direct SSH is disabled on this node. Use the browser console instead.' },
        409,
      )
    }

    let live: IncusInstance | null = null
    try {
      live = await incus.getInstance(instance.name)
    } catch {
      return c.json({ message: 'Instance is not reachable.' }, 400)
    }
    if ((live.status || '').toLowerCase() !== 'running') {
      return c.json({ message: 'Start the server first.' }, 400)
    }

    const existing = await queryOne<{ host_port: number }>(
      `SELECT host_port FROM port_forwards WHERE instance_id = $1 AND kind = 'ssh'`,
      [instance.id],
    )
    if (existing) {
      return c.json({ message: 'Direct SSH is already enabled for this server.' }, 409)
    }

    const config = await getSystemSettings()
    const owner = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (owner && !owner.is_admin) {
      const limit = effectiveForwardLimit(owner, config)
      const usedCount = await countUserForwards(session.user_id)
      if (usedCount >= limit) {
        return c.json(
          { message: `Port forward limit reached (${usedCount}/${limit}). Ask an admin to raise it.` },
          403,
        )
      }
    }
    const { start, end } = portForwardRange(config)
    const taken = new Set(
      (
        await query<{ host_port: number }>(
          'SELECT host_port FROM port_forwards WHERE host_port BETWEEN $1 AND $2',
          [start, end],
        )
      ).map((r) => r.host_port),
    )
    const free: number[] = []
    for (let port = start; port <= end; port++) {
      if (!taken.has(port)) free.push(port)
    }
    if (free.length === 0) {
      return c.json({ message: 'No free ports left in the forwarding range.' }, 409)
    }
    const hostPort = free[Math.floor(Math.random() * free.length)]

    const liveState = await incus.getInstanceState(instance.name).catch(() => null)
    const containerIp = containerGlobalIpv4(liveState)
    if (!containerIp) {
      return c.json({ message: 'No address on the container yet, try again shortly.' }, 400)
    }

    try {
      await attachForward(
        instance.name,
        { kind: 'ssh', host_port: hostPort, container_port: 22, protocol: 'tcp' },
        containerIp,
      )
    } catch (err: any) {
      return c.json({ message: err?.message || 'Could not create the port forward.' }, 500)
    }

    let password: string
    try {
      password = await issueRootPassword(instance.name)
    } catch (err: any) {
      await incus.deleteInstanceDevice(instance.name, 'solstice-ssh').catch(() => {})
      return c.json({ message: err?.message || 'Could not prepare SSH access.' }, 500)
    }

    // Seed the owner's saved keys so key auth works alongside the password.
    try {
      const ownerKeys = await query<SshKeyRow>('SELECT public_key FROM ssh_keys WHERE user_id = $1', [
        session.user_id,
      ])
      const clean = ownerKeys
        .map((k) => k.public_key.trim().split(/\s+/).slice(0, 2).join(' '))
        .filter((k) => /^(ssh-(ed25519|rsa|dss)|ecdsa-sha2-[a-z0-9-]+|sk-ssh-ed25519|sk-ecdsa-sha2-[a-z0-9-]+) [A-Za-z0-9+/=]+$/.test(k))
      if (clean.length > 0) {
        const quoted = clean.map((k) => `'${k}'`).join(' ')
        await incus.execInstance(
          instance.name,
          [
            'bash',
            '-c',
            `mkdir -p /root/.ssh && chmod 700 /root/.ssh && touch /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys && for k in ${quoted}; do grep -qxF "$k" /root/.ssh/authorized_keys || echo "$k" >> /root/.ssh/authorized_keys; done`,
          ],
          60,
        )
      }
    } catch (err: any) {
      console.warn('SSH key seeding warning:', err?.message)
    }

    try {
      await query(
        `INSERT INTO port_forwards (instance_id, host_port, container_port, container_ip, protocol, description, kind)
         VALUES ($1, $2, 22, $3, 'tcp', '', 'ssh')`,
        [instance.id, hostPort, containerIp],
      )
    } catch (err: any) {
      await incus.deleteInstanceDevice(instance.name, 'solstice-ssh').catch(() => {})
      if (err?.code === '23505') {
        return c.json({ message: 'Port was just taken, try again.' }, 409)
      }
      return c.json({ message: err?.message || 'Database error.' }, 500)
    }

    await logActivity(
      session.user_id,
      'ssh_forward_enable',
      `Enabled direct SSH on port ${hostPort} for "${instance.name}"`,
      clientKey(c),
    )
    const host = await sshHostFor(instance)
    let emailed = false
    if (owner) {
      emailed = await sendSshAccessEmail({
        user: owner,
        instanceName: instance.name,
        os: instance.os,
        sshCmd: `ssh -p ${hostPort} root@${host}`,
        username: 'root',
        password,
        deployed: false,
        keysInjected: false,
      })
    }
    return c.json(
      {
        ok: true,
        host,
        hostPort,
        username: 'root',
        emailed,
      },
      201,
    )
  })

  app.delete('/api/instances/:id/ssh-forward', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    const row = await queryOne<{ kind: string; host_port: number; protocol: string }>(
      `SELECT kind, host_port, protocol FROM port_forwards
        WHERE instance_id = $1 AND kind = 'ssh'`,
      [instance.id],
    )
    if (row) await detachForward(instance.name, row).catch(() => {})
    await query(`DELETE FROM port_forwards WHERE instance_id = $1 AND kind = 'ssh'`, [instance.id])
    await logActivity(
      session.user_id,
      'ssh_forward_disable',
      `Disabled direct SSH for "${instance.name}"`,
      clientKey(c),
    )
    return c.json({ ok: true })
  })


  /* The sshx share link grants root shell access. Keep its log private. */
  const sshxLog = '/root/.solstice-sshx.log'
  app.post('/api/instances/:id/ssh-session', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    let live: IncusInstance | null = null
    try {
      live = await incus.getInstance(instance.name)
    } catch {
      return c.json({ message: 'Instance is not reachable.' }, 400)
    }
    if ((live.status || '').toLowerCase() !== 'running') {
      return c.json({ message: 'Start the server first.' }, 400)
    }

    // execInstance doesn't report shell exit codes, so signal missing sshx via the log.
    try {
      const launched = await incus.execInstance(
        instance.name,
        [
          'sh',
          '-c',
          `umask 077
           if ! command -v sshx >/dev/null; then echo missing-sshx > ${sshxLog}; exit; fi
           pkill -x sshx 2>/dev/null
           setsid nohup sshx > ${sshxLog} 2>&1 < /dev/null & sleep 2`,
        ],
        60,
      )
      if (!launched) throw new Error('Could not launch the session.')
    } catch (err: any) {
      return c.json(
        { message: err?.message || 'Could not start a terminal session.' },
        500,
      )
    }

    const linkPattern = /https:\/\/sshx\.io\/s\/[A-Za-z0-9_#=-]+/
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((r) => setTimeout(r, 2000))
      const log = await incus.readInstanceFile(instance.name, sshxLog)
      if (log?.trim() === 'missing-sshx') {
        return c.json({ message: 'Install sshx inside this instance and ensure it is on root’s PATH, then retry.' }, 400)
      }
      const match = log?.match(linkPattern)
      if (match) {
        await logActivity(
          session.user_id,
          'ssh_session',
          `Opened a browser terminal session on "${instance.name}"`,
          clientKey(c),
        )
        return c.json({ ok: true, url: match[0] })
      }
    }
    return c.json(
      { message: 'Session started but no share link appeared. Check outbound network access.' },
      500,
    )
  })

  app.delete('/api/instances/:id/ssh-session', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    await incus
      .execInstance(instance.name, ['sh', '-c', `pkill -x sshx; rm -f ${sshxLog}`], 30)
      .catch(() => {})
    await logActivity(
      session.user_id,
      'ssh_session_end',
      `Closed the browser terminal session on "${instance.name}"`,
      clientKey(c),
    )
    return c.json({ ok: true })
  })

  /* Personal access tokens: long-lived Bearer credentials for scripts.
     Management is session-only; tokens never grant admin. */
  app.get('/api/api-keys', async (c) => {
    const session = await readSession(getCookie(c, SESSION_COOKIE))
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const rows = await query<{
      id: string
      name: string
      prefix: string
      last_used_at: Date | string | null
      expires_at: Date | string | null
      created_at: Date | string
    }>(
      `SELECT id, name, prefix, last_used_at, expires_at, created_at
         FROM api_keys WHERE user_id = $1 ORDER BY created_at DESC`,
      [session.user_id],
    )
    return c.json({
      keys: rows.map((r) => ({
        id: r.id,
        name: r.name,
        prefix: r.prefix,
        lastUsedAt: r.last_used_at ? toIso(r.last_used_at) : null,
        expiresAt: r.expires_at ? toIso(r.expires_at) : null,
        createdAt: toIso(r.created_at),
      })),
    })
  })

  app.post('/api/api-keys', async (c) => {
    const session = await readSession(getCookie(c, SESSION_COOKIE))
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const body = await c.req.json<{ name?: string; expiresInDays?: number }>().catch(() => null)
    const name = (body?.name || '').trim().slice(0, 60) || 'Untitled key'
    let expiresAt: string | null = null
    if (body?.expiresInDays !== undefined) {
      const days = Math.floor(Number(body.expiresInDays))
      if (!Number.isFinite(days) || days < 1 || days > 3650) {
        return c.json({ message: 'Expiry must be 1-3650 days.' }, 400)
      }
      expiresAt = new Date(Date.now() + days * 86400000).toISOString()
    }

    const token = `solstice_${randomBytes(24).toString('base64url')}`
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const created = await queryOne<{ id: string; created_at: Date | string }>(
      `INSERT INTO api_keys (user_id, name, prefix, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`,
      [session.user_id, name, token.slice(0, 16), tokenHash, expiresAt],
    )
    await logActivity(session.user_id, 'api_key_create', `Created API key "${name}"`, clientKey(c))
    return c.json(
      {
        id: created!.id,
        name,
        prefix: token.slice(0, 16),
        token,
        expiresAt,
        createdAt: toIso(created!.created_at),
      },
      201,
    )
  })

  app.delete('/api/api-keys/:id', async (c) => {
    const session = await readSession(getCookie(c, SESSION_COOKIE))
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const row = await queryOne<{ id: string }>(
      'SELECT id FROM api_keys WHERE id = $1 AND user_id = $2',
      [c.req.param('id'), session.user_id],
    )
    if (!row) return c.json({ message: 'API key not found.' }, 404)
    await query('DELETE FROM api_keys WHERE id = $1', [row.id])
    await logActivity(session.user_id, 'api_key_revoke', 'Revoked an API key', clientKey(c))
    return c.json({ ok: true })
  })

  /* All of a user's forwards with pool stats (drives the Network page). */
  app.get('/api/port-forwards', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const config = await getSystemSettings()
    const { start, end } = portForwardRange(config)
    const allocated = Math.max(0, end - start + 1)
    const caller = await queryOne<UserRow>('SELECT is_admin FROM users WHERE id = $1', [session.user_id])

    const rows = await query<{
      id: string
      kind: string
      host_port: number
      container_port: number
      protocol: string
      description: string
      container_ip: string
      created_at: Date | string
      instance_id: string
      instance_name: string
    }>(
      `SELECT pf.id, pf.kind, pf.host_port, pf.container_port, pf.protocol,
              pf.description, pf.container_ip, pf.created_at,
              i.id AS instance_id, i.name AS instance_name
         FROM port_forwards pf
         JOIN instances i ON i.id = pf.instance_id
        WHERE ($1 = TRUE OR i.user_id = $2)
        ORDER BY pf.created_at DESC`,
      [!!caller?.is_admin, session.user_id],
    )

    const used = await queryOne<{ count: string }>(
      'SELECT count(*) FROM port_forwards WHERE host_port BETWEEN $1 AND $2',
      [start, end],
    )

    const host = await (async () => {
      const first = rows[0]
      if (!first) return 'localhost'
      const inst = await queryOne<InstanceRow>(LOCAL_BY_ID, [
        first.instance_id,
      ])
      return inst ? sshHostFor(inst) : 'localhost'
    })()

    const owner = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    const quotaLimit = owner ? effectiveForwardLimit(owner, config) : portForwardDefaultLimit(config)
    // Admins see every forward; their personal quota counts only their own.
    let quotaUsed = rows.length
    if (caller?.is_admin) {
      const own = await queryOne<{ count: string }>(
        `SELECT count(*) FROM port_forwards pf
          JOIN instances i ON i.id = pf.instance_id
         WHERE i.user_id = $1`,
        [session.user_id],
      )
      quotaUsed = Number(own?.count ?? 0)
    }

    return c.json({
      host,
      range: { start, end, allocated },
      used: Number(used?.count ?? 0),
      quota: { used: quotaUsed, limit: quotaLimit },
      forwards: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        instanceId: r.instance_id,
        instanceName: r.instance_name,
        hostPort: r.host_port,
        containerPort: r.container_port,
        protocol: r.protocol,
        description: r.description ?? '',
        createdAt: toIso(r.created_at),
      })),
    })
  })

  /* Custom forward: user picks the container port, host port is allocated. */
  app.post('/api/instances/:id/port-forwards', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    const body = await c.req
      .json<{ containerPort?: number; protocol?: string; description?: string; containerIp?: string }>()
      .catch(() => null)
    const containerPort = Math.floor(Number(body?.containerPort))
    if (!Number.isFinite(containerPort) || containerPort < 1 || containerPort > 65535) {
      return c.json({ message: 'Container port must be 1-65535.' }, 400)
    }
    if (containerPort === 22) {
      return c.json({ message: 'Port 22 is reserved for Direct SSH.' }, 400)
    }
    const protocol = (body?.protocol || 'tcp').toLowerCase()
    if (protocol !== 'tcp' && protocol !== 'udp' && protocol !== 'both') {
      return c.json({ message: 'Protocol must be tcp, udp, or both.' }, 400)
    }
    const description = String(body?.description || '').trim().slice(0, 80)

    let live: IncusInstance | null = null
    try {
      live = await incus.getInstance(instance.name)
    } catch {
      return c.json({ message: 'Instance is not reachable.' }, 400)
    }
    if ((live.status || '').toLowerCase() !== 'running') {
      return c.json({ message: 'Start the server first.' }, 400)
    }
    const liveState = await incus.getInstanceState(instance.name).catch(() => null)

    // Support explicitly targeting a specific network IP when multiple NICs/IPs exist
    let containerIp = String(body?.containerIp || '').trim()
    if (containerIp) {
      // Validate that the requested IP actually belongs to this instance
      let found = false
      if (liveState?.network) {
        for (const iface of Object.values<any>(liveState.network)) {
          if (iface.addresses?.some((a: any) => a.address === containerIp && a.scope === 'global')) {
            found = true
            break
          }
        }
      }
      if (!found) {
        return c.json({ message: `Specified IP "${containerIp}" is not an active global address on this server.` }, 400)
      }
    } else {
      containerIp = containerGlobalIpv4(liveState) || ''
    }

    if (!containerIp) {
      return c.json({ message: 'No address on the container yet, try again shortly.' }, 400)
    }

    const dupe = await queryOne(
      `SELECT id FROM port_forwards
        WHERE instance_id = $1 AND container_port = $2 AND protocol = $3`,
      [instance.id, containerPort, protocol],
    )
    if (dupe) return c.json({ message: 'This port is already forwarded.' }, 409)

    const config = await getSystemSettings()
    const owner = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (owner && !owner.is_admin) {
      const limit = effectiveForwardLimit(owner, config)
      const usedCount = await countUserForwards(session.user_id)
      if (usedCount >= limit) {
        return c.json(
          { message: `Port forward limit reached (${usedCount}/${limit}). Ask an admin to raise it.` },
          403,
        )
      }
    }
    const { start, end } = portForwardRange(config)
    const taken = new Set(
      (
        await query<{ host_port: number }>(
          'SELECT host_port FROM port_forwards WHERE host_port BETWEEN $1 AND $2',
          [start, end],
        )
      ).map((r) => r.host_port),
    )
    const free: number[] = []
    for (let port = start; port <= end; port++) {
      if (!taken.has(port)) free.push(port)
    }
    if (free.length === 0) {
      return c.json({ message: 'No free ports left in the forwarding range.' }, 409)
    }
    const hostPort = free[Math.floor(Math.random() * free.length)]
    const row = { kind: 'custom', host_port: hostPort, container_port: containerPort, protocol }

    try {
      await attachForward(instance.name, row, containerIp)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Could not create the port forward.' }, 500)
    }

    try {
      await query(
        `INSERT INTO port_forwards (instance_id, host_port, container_port, container_ip, protocol, description, kind)
         VALUES ($1, $2, $3, $4, $5, $6, 'custom')`,
        [instance.id, hostPort, containerPort, containerIp, protocol, description],
      )
    } catch (err: any) {
      await detachForward(instance.name, row).catch(() => {})
      if (err?.code === '23505') {
        return c.json({ message: 'Port was just taken, try again.' }, 409)
      }
      return c.json({ message: err?.message || 'Database error.' }, 500)
    }

    await logActivity(
      session.user_id,
      'port_forward_create',
      `Forwarded ${hostPort} to ${containerPort}/${protocol} on "${instance.name}"`,
      clientKey(c),
    )
    return c.json(
      {
        ok: true,
        host: await sshHostFor(instance),
        hostPort,
        containerPort,
        protocol,
        description,
      },
      201,
    )
  })

  app.delete('/api/instances/:id/port-forwards/:forwardId', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    const row = await queryOne<{ kind: string; host_port: number; protocol: string }>(
      `SELECT kind, host_port, protocol FROM port_forwards
        WHERE id = $1 AND instance_id = $2`,
      [c.req.param('forwardId'), instance.id],
    )
    if (!row) return c.json({ message: 'Forward not found.' }, 404)

    await detachForward(instance.name, row).catch(() => {})
    await query('DELETE FROM port_forwards WHERE id = $1', [c.req.param('forwardId')])
    await logActivity(
      session.user_id,
      'port_forward_delete',
      `Removed forward on port ${row.host_port} from "${instance.name}"`,
      clientKey(c),
    )
    return c.json({ ok: true })
  })

  /* Clone a server: snapshot the disk, copy it to a new instance, start it.
     Port forwards are never copied — host ports are globally unique. */
  app.post('/api/instances/:id/clone', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    /* Cloning provisions a new VPS, which only admins can do. */
    const caller = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [session.user_id])
    if (!caller?.is_admin) {
      return c.json({ message: 'Only administrators can clone servers.' }, 403)
    }
    const instance = await queryOne<InstanceRow>(
      LOCAL_BY_ID,
      [c.req.param('id')],
    )
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    const body = await c.req.json<{ name?: string }>().catch(() => null)
    if (!body || typeof body.name !== 'string') {
      return c.json({ message: 'Clone name is required.' }, 400)
    }
    const cleanName = body.name.trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(cleanName)) {
      return c.json(
        { message: 'Name must be 3-32 characters, lowercase alphanumeric and hyphens only.' },
        400,
      )
    }
    const existing = await queryOne('SELECT id FROM instances WHERE name = $1', [cleanName])
    if (existing) {
      return c.json({ message: 'An instance with this name already exists.' }, 409)
    }

    if (!instance.os) return c.json({ message: 'Install an OS before cloning.' }, 409)
    const tmpSnap = `clone-${randomUUID()}`
    try {
      await incus.createSnapshot(instance.name, tmpSnap)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Could not snapshot the source server.' }, 500)
    }

    const cloneId = randomUUID()
    let copied = false
    try {
      await incus.copyInstance(`${instance.name}/${tmpSnap}`, cleanName)
      copied = true
      await incus.mergeInstanceDevices(cleanName, (devices) => {
        for (const [name, device] of Object.entries(devices)) {
          if (device.type === 'proxy') delete devices[name]
          if (device.type === 'nic') {
            delete device['ipv4.address']
            delete device['ipv6.address']
            delete device.hwaddr
          }
        }
      })
      await query(
        `INSERT INTO instances (id, user_id, name, type, os, image_alias, cores, memory_mb, disk_gb, node_id, hostname, timezone, swap_mb, dns_servers)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)`,
        [cloneId, instance.user_id, cleanName, instance.type, instance.os, instance.image_alias,
          instance.cores, instance.memory_mb, instance.disk_gb, instance.node_id, instance.hostname,
          instance.timezone, instance.swap_mb, JSON.stringify(instance.dns_servers)],
      )
      await incus.setInstanceState(cleanName, 'start')
    } catch (err: any) {
      if (copied) {
        let cleanupError: any = null
        try {
          await incus.setInstanceState(cleanName, 'stop', true).catch(() => {})
          await incus.deleteInstance(cleanName)
        } catch (cleanup) {
          cleanupError = cleanup
        }
        // The clone never started, so drop its DB row even if Incus cleanup failed.
        try {
          await query('DELETE FROM instances WHERE id = $1', [cloneId])
        } catch (cleanup) {
          cleanupError = cleanupError ?? cleanup
        }
        if (cleanupError) {
          console.error(`Clone cleanup failed for ${cleanName}`, cleanupError)
          return c.json({ message: `Clone failed. Check "${cleanName}" in Incus before retrying.` }, 500)
        }
      }
      return c.json({ message: err?.message || 'Clone failed.' }, 500)
    } finally {
      await incus.deleteSnapshot(instance.name, tmpSnap).catch((e: any) => {
        console.warn('Clone cleanup warning:', e?.message)
      })
    }
    await logActivity(
      session.user_id,
      'clone_instance',
      `Cloned "${instance.name}" to "${cleanName}"`,
      clientKey(c),
    )
    return c.json({ ok: true, id: cloneId, name: cleanName }, 201)
  })

  /* Firewall: one Incus network ACL per server, attached to eth0. */
  function firewallAclName(instance: InstanceRow): string {
    return `solstice-fw-${instance.id.slice(0, 8)}`
  }

  /* Incus speaks icmp4/icmp6; the UI presents both as icmp. */
  function firewallRuleToUi(
    direction: 'ingress' | 'egress',
    index: number,
    r: Record<string, string>,
  ) {
    const proto = r.protocol || ''
    return {
      direction,
      index,
      action: r.action || 'allow',
      protocol: proto === 'icmp4' || proto === 'icmp6' ? 'icmp' : proto,
      ports: r.destination_port || '',
      remote: direction === 'ingress' ? r.source || '' : r.destination || '',
      state: r.state || 'enabled',
    }
  }

  function nicAcls(nic?: Record<string, string>) {
    return (nic?.['security.acls'] ?? '').split(',').map(name => name.trim()).filter(Boolean)
  }

  async function readFirewallState(instance: InstanceRow) {
    const aclName = firewallAclName(instance)
    const live = await incus.getInstance(instance.name)
    const expanded = (live as IncusInstance & { expanded_devices?: IncusInstance['devices'] }).expanded_devices
    const enabled = nicAcls(live.devices?.eth0 ?? expanded?.eth0).includes(aclName)
    const acl = await incus.getNetworkAcl(aclName).catch(() => null)
    const rules = [
      ...(acl?.ingress || []).map((r, i) => firewallRuleToUi('ingress', i, r)),
      ...(acl?.egress || []).map((r, i) => firewallRuleToUi('egress', i, r)),
    ]
    return { enabled, aclName, rules }
  }

  async function setFirewallAttach(instanceName: string, aclName: string, attach: boolean) {
    await incus.mergeInstanceDevices(instanceName, (devices, expanded) => {
      const nic = devices.eth0 ?? expanded.eth0 ?? { type: 'nic', network: 'incusbr0', name: 'eth0' }
      const acls = new Set(nicAcls(nic))
      if (acls.has(aclName) === attach) return
      if (attach) acls.add(aclName)
      else acls.delete(aclName)
      devices.eth0 = { ...nic }
      if (acls.size) devices.eth0['security.acls'] = [...acls].join(',')
      else delete devices.eth0['security.acls']
    })
  }

  function seedFirewallRules(): {
    egress: Array<Record<string, string>>
    ingress: Array<Record<string, string>>
  } {
    return {
      egress: [{ action: 'allow', state: 'enabled' }],
      ingress: [
        { action: 'allow', protocol: 'icmp4', state: 'enabled' },
        { action: 'allow', protocol: 'icmp6', state: 'enabled' },
        { action: 'allow', protocol: 'tcp', destination_port: '22', state: 'enabled' },
      ],
    }
  }

  app.get('/api/instances/:id/firewall', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const { instance, error, status } = await snapshotOwnerCheck(c, false)
    if (!instance) return c.json({ message: error }, status || 404)
    try {
      const state = await readFirewallState(instance)
      return c.json({ enabled: state.enabled, rules: state.rules })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to read firewall.' }, 500)
    }
  })

  app.post('/api/instances/:id/firewall/toggle', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const { instance, error, status } = await snapshotOwnerCheck(c, false)
    if (!instance) return c.json({ message: error }, status || 404)

    const body = await c.req.json<{ enabled?: boolean }>().catch(() => null)
    const enabled = body?.enabled === true
    const aclName = firewallAclName(instance)
    try {
      if (enabled) {
        const existing = await incus.getNetworkAcl(aclName).catch(() => null)
        if (!existing) await incus.createNetworkAcl(aclName, seedFirewallRules())
        await setFirewallAttach(instance.name, aclName, true)
      } else {
        await setFirewallAttach(instance.name, aclName, false)
      }
      await logActivity(
        session.user_id,
        'firewall_toggle',
        `${enabled ? 'Enabled' : 'Disabled'} firewall on "${instance.name}"`,
        clientKey(c),
      )
      const state = await readFirewallState(instance)
      return c.json({ enabled: state.enabled, rules: state.rules })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to update firewall.' }, 500)
    }
  })

  app.post('/api/instances/:id/firewall/rules', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const { instance, error, status } = await snapshotOwnerCheck(c, false)
    if (!instance) return c.json({ message: error }, status || 404)

    const body = await c.req
      .json<{ direction?: string; action?: string; protocol?: string; ports?: string; remote?: string }>()
      .catch(() => null)
    const direction = body?.direction === 'egress' ? 'egress' : body?.direction === 'ingress' ? 'ingress' : null
    const action = body?.action === 'drop' ? 'drop' : body?.action === 'allow' ? 'allow' : null
    const protocol = (body?.protocol || '').toLowerCase()
    const ports = (body?.ports || '').trim().replace(/\s+/g, '')
    const remote = (body?.remote || '').trim()
    if (!direction) return c.json({ message: 'Direction must be ingress or egress.' }, 400)
    if (!action) return c.json({ message: 'Action must be allow or drop.' }, 400)
    if (protocol && !['tcp', 'udp', 'icmp'].includes(protocol)) {
      return c.json({ message: 'Protocol must be tcp, udp, icmp, or empty.' }, 400)
    }
    if (ports && !/^[0-9,\-]+$/.test(ports)) {
      return c.json({ message: 'Ports must be numbers, commas, or ranges (e.g. 80,443 or 8000-8100).' }, 400)
    }
    if (remote && !/^[0-9a-fA-F:.\/]+$/.test(remote)) {
      return c.json({ message: 'Remote must be an IP or CIDR.' }, 400)
    }

    const aclName = firewallAclName(instance)
    try {
      let acl = await incus.getNetworkAcl(aclName).catch(() => null)
      if (!acl) {
        await incus.createNetworkAcl(aclName, seedFirewallRules())
        acl = await incus.getNetworkAcl(aclName).catch(() => null)
      }
      if (!acl) return c.json({ message: 'Firewall ACL was not created.' }, 500)
      const base: Record<string, string> = { action, state: 'enabled' }
      if (protocol && protocol !== 'icmp') base.protocol = protocol
      if (ports) base.destination_port = ports
      if (remote) base[direction === 'ingress' ? 'source' : 'destination'] = remote
      // One UI rule, one or two Incus rules (icmp covers v4 + v6).
      const toAdd: Array<Record<string, string>> =
        protocol === 'icmp'
          ? [
              { ...base, protocol: 'icmp4' },
              { ...base, protocol: 'icmp6' },
            ]
          : [base]
      const next = { egress: [...(acl.egress || [])], ingress: [...(acl.ingress || [])] }
      next[direction].push(...toAdd)
      await incus.updateNetworkAcl(aclName, next)
      // Adding the first rule arms the firewall.
      await setFirewallAttach(instance.name, aclName, true)
      await logActivity(
        session.user_id,
        'firewall_rule_add',
        `Added firewall rule (${direction} ${action}${protocol ? ` ${protocol}` : ''}${ports ? ` :${ports}` : ''}) on "${instance.name}"`,
        clientKey(c),
      )
      const state = await readFirewallState(instance)
      return c.json({ enabled: state.enabled, rules: state.rules }, 201)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to add firewall rule.' }, 500)
    }
  })

  app.delete('/api/instances/:id/firewall/rules', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const { instance, error, status } = await snapshotOwnerCheck(c, false)
    if (!instance) return c.json({ message: error }, status || 404)

    const body = await c.req.json<{ direction?: string; index?: number }>().catch(() => null)
    const direction = body?.direction === 'egress' ? 'egress' : body?.direction === 'ingress' ? 'ingress' : null
    const index = Math.floor(Number(body?.index))
    if (!direction || !Number.isFinite(index) || index < 0) {
      return c.json({ message: 'Direction and rule index are required.' }, 400)
    }

    const aclName = firewallAclName(instance)
    try {
      const acl = await incus.getNetworkAcl(aclName).catch(() => null)
      if (!acl || index >= (acl[direction] || []).length) {
        return c.json({ message: 'Rule not found.' }, 404)
      }
      const next = { egress: [...(acl.egress || [])], ingress: [...(acl.ingress || [])] }
      next[direction].splice(index, 1)
      await incus.updateNetworkAcl(aclName, next)
      await logActivity(
        session.user_id,
        'firewall_rule_delete',
        `Removed a ${direction} firewall rule from "${instance.name}"`,
        clientKey(c),
      )
      const state = await readFirewallState(instance)
      return c.json({ enabled: state.enabled, rules: state.rules })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to remove firewall rule.' }, 500)
    }
  })

  app.delete('/api/instances/:id', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    try {
      await incus.setInstanceState(instance.name, 'stop', true).catch(() => {})
      await incus.deleteInstance(instance.name)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Incus deletion failed. Server record retained.' }, 502)
    }

    await query('DELETE FROM instances WHERE id = $1', [instance.id])
    await logActivity(
      session.user_id,
      'delete_instance',
      `Deleted instance "${instance.name}"`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.get('/api/instances/stats', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const userInstances = await query<InstanceRow>(
      `SELECT i.cores, i.memory_mb, i.disk_gb FROM instances i WHERE i.user_id = $1 AND ${LOCAL_INSTANCE}`,
      [session.user_id],
    )

    let incusInfo: any = null
    try {
      incusInfo = await incus.getSystemInfo()
    } catch (e) {
      console.error('Failed to get Incus system info:', e)
    }

    const totalCores = userInstances.reduce((acc, i) => acc + i.cores, 0)
    const totalMemoryMb = userInstances.reduce((acc, i) => acc + i.memory_mb, 0)
    const totalDiskGb = userInstances.reduce((acc, i) => acc + i.disk_gb, 0)

    return c.json({
      resources: {
        totalInstances: userInstances.length,
        totalCores,
        totalMemory: formatMemory(totalMemoryMb),
        totalDiskGb,
      },
      node: {
        daemon: incusInfo?.server || 'incus',
        version: incusInfo?.environment?.server_version || '7.4',
        os: `${incusInfo?.environment?.os_name || 'Debian'} ${incusInfo?.environment?.os_version || '13'}`,
        kernel: incusInfo?.environment?.kernel_version || 'Linux',
        driver: incusInfo?.environment?.driver || 'lxc | qemu',
        status: 'online',
      },
    })
  })

  /* Enabled OS templates visible to users (for reinstall choices).
     Registered before `/:id` so "os-templates" is not treated as an id. */
  app.get('/api/instances/os-templates', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const rows = await query<{
      id: string
      name: string
      image_alias: string
      arch: string
      eol_action: string
      eol_action_days: number
      eol_warning: string
      eol_warning_days: number
      days_until_eol: number | null
    }>(
      `SELECT t.id, t.name, t.image_alias, t.arch, t.eol_action, t.eol_action_days,
              t.eol_warning, t.eol_warning_days,
              (t.eol_date - CURRENT_DATE)::int AS days_until_eol
         FROM os_templates t
         LEFT JOIN os_groups g ON g.id = t.group_id
        WHERE t.enabled = true AND (t.group_id IS NULL OR g.enabled = true)
          AND NOT (
            t.slug = '' AND t.group_id IS NULL
            AND t.image_alias IN ('ubuntu/noble/cloud', 'ubuntu/jammy/cloud', 'debian/trixie/cloud', 'almalinux/9/cloud')
          )
        ORDER BY t.name ASC`,
    )
    const templates = rows.flatMap((r) => {
      const availability = templateAvailability(r)
      if (!availability) return []
      return [{
        id: r.id,
        name: r.name,
        imageAlias: r.image_alias,
        arch: r.arch,
        ...(availability.warning ? { warning: availability.warning } : {}),
      }]
    })
    return c.json({ templates })
  })

  /* Recent completed tasks for a server (from the activity log). */
  app.get('/api/instances/:id/activity', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const instance = await resolveInstance(c, session.user_id)
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)
    const me = await queryOne<UserRow>('SELECT is_admin FROM users WHERE id = $1', [session.user_id])
    const rows = await query<{
      id: string
      action: string
      details: string
      ip_address: string | null
      created_at: string
      status: string | null
    }>(
      `SELECT id, action, details, ip_address, created_at, COALESCE(status, 'success') AS status
         FROM activity_logs
        WHERE (instance_id = $1 OR details LIKE $2)
          AND ($3::boolean = true OR user_id = $4)
        ORDER BY created_at DESC
        LIMIT 50`,
      [instance.id, `%"${instance.name}"%`, !!me?.is_admin, session.user_id],
    )
    const isDemo = await checkIsDemo()
    return c.json({
      tasks: rows.map((r) => ({
        ...r,
        ip_address: isDemo && r.ip_address ? '198.51.100.1' : r.ip_address,
      })),
    })
  })

  app.get('/api/instances/:id', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const instanceId = c.req.param('id')
    const me = await queryOne<UserRow>('SELECT is_admin FROM users WHERE id = $1', [session.user_id])
    const row = await queryOne<
      InstanceRow & { node_name: string | null; node_cpu_display: string | null; location_name: string | null; location_code: string | null; location_city: string | null; owner_id: string; owner_email: string; owner_name: string }
    >(
      `SELECT i.*,
              COALESCE(NULLIF(n.display_name, ''), n.name) AS node_name,
              n.cpu_display AS node_cpu_display,
              l.name AS location_name,
              l.short_code AS location_code,
              l.city AS location_city,
              u.id AS owner_id,
              u.email AS owner_email,
              u.name AS owner_name
         FROM instances i
         LEFT JOIN nodes n ON n.id = i.node_id
         LEFT JOIN locations l ON l.id = n.location_id
         JOIN users u ON u.id = i.user_id
        WHERE i.id = $1 AND ${LOCAL_INSTANCE}${me?.is_admin ? '' : ' AND i.user_id = $2'}`,
      me?.is_admin ? [instanceId] : [instanceId, session.user_id],
    )
    if (!row) return c.json({ message: 'Instance not found.' }, 404)

    let live: IncusInstance | null = null
    let state: any = null
    try {
      live = await incus.getInstance(row.name)
      state = await incus.getInstanceState(row.name).catch(() => null)
    } catch (err) {
      console.warn('Could not fetch Incus instance details:', err)
    }

    const liveStatusRaw = ((state?.status || live?.status) || '').toLowerCase()
    const isRunning = liveStatusRaw === 'running'
    const liveStatusOut = isRunning ? 'running' : liveStatusRaw === 'frozen' || liveStatusRaw === 'freezing' ? 'frozen' : 'stopped'

    const isDemo = await checkIsDemo()

    let ip4 = '—'
    let ip6 = '—'
    let totalBytes = 0
    const networkInterfaces: any[] = []

    if (state?.network) {
      for (const [name, iface] of Object.entries<any>(state.network)) {
        if (name === 'lo') continue
        const rx = iface.counters?.bytes_received || 0
        const tx = iface.counters?.bytes_sent || 0
        totalBytes += rx + tx

        const rawIpv4 =
          iface.addresses?.find((a: any) => a.family === 'inet' && a.scope === 'global')?.address ||
          '—'
        const rawIpv6 =
          iface.addresses?.find((a: any) => a.family === 'inet6' && a.scope === 'global')?.address ||
          '—'

        const ifaceIpv4 = isDemo && rawIpv4 !== '—' ? mockDemoIp4((row.name || row.id) + name) : rawIpv4
        const ifaceIpv6 = isDemo && rawIpv6 !== '—' ? mockDemoIp6((row.name || row.id) + name) : rawIpv6

        if (ip4 === '—' && ifaceIpv4 !== '—') ip4 = ifaceIpv4
        if (ip6 === '—' && ifaceIpv6 !== '—') ip6 = ifaceIpv6

        networkInterfaces.push({
          interface: name,
          hwaddr: isDemo ? '52:54:00:12:34:56' : iface.hwaddr,
          state: iface.state,
          ip4: ifaceIpv4,
          ip6: ifaceIpv6,
          rxFormatted: formatBytes(rx),
          txFormatted: formatBytes(tx),
        })
      }
    }

    const memBytes = state?.memory?.usage || 0
    const totalMemBytes = (row.memory_mb || 1024) * 1024 * 1024
    const ramUsage =
      isRunning && totalMemBytes > 0
        ? Math.min(100, Math.round((memBytes / totalMemBytes) * 100))
        : 0

    return c.json({
      instance: {
        id: row.id,
        name: row.name,
        type: row.type,
        os: row.os,
        imageAlias: row.image_alias,
        status: liveStatusOut as 'running' | 'stopped' | 'frozen',
        ip4,
        ip6,
        cores: row.cores,
        memory: formatMemory(row.memory_mb),
        memoryMb: row.memory_mb,
        disk: `${row.disk_gb} GB NVMe`,
        diskGb: row.disk_gb,
        uptime: isRunning ? 'Active' : 'Stopped',
        region: row.location_code
          ? `${row.location_city || row.location_name || row.location_code} (${row.location_code})`
          : '',
        nodeName: row.node_name,
        cpuModel: row.node_cpu_display || null,
        suspendReason: row.suspend_reason ?? null,
        owner: { id: row.owner_id, email: row.owner_email, name: row.owner_name },
        cpuUsage: isRunning ? 5 : 0,
        ramUsage,
        bandwidth: formatBytes(totalBytes),
        networkInterfaces,
        createdAt: toIso(row.created_at),
      },
    })
  })

  function sshFingerprint(publicKey: string): string {
    const parts = publicKey.trim().split(/\s+/)
    if (parts.length >= 2) {
      try {
        const keyBuffer = Buffer.from(parts[1], 'base64')
        const hash = createHash('sha256').update(keyBuffer).digest('base64')
        return `SHA256:${hash.replace(/=+$/, '')}`
      } catch {
        // fallback
      }
    }
    return 'SHA256:invalid'
  }

  function isValidOpenSshPublicKey(publicKey: string): boolean {
    if (!publicKey || /[\r\n]/.test(publicKey)) return false
    const match = publicKey.match(/^(ssh-rsa|ssh-ed25519|ecdsa-sha2-[a-z0-9-]+)[ \t]+([A-Za-z0-9+/]+={0,2})(?:[ \t]+.*)?$/)
    if (!match) return false
    const [, type, blob] = match
    if (blob.length % 4 !== 0) return false
    const buf = Buffer.from(blob, 'base64')
    if (buf.toString('base64') !== blob) return false
    let offset = 0
    const nextString = (): string | null => {
      if (offset + 4 > buf.length) return null
      const len = buf.readUInt32BE(offset)
      offset += 4
      if (len === 0 || offset + len > buf.length) return null
      const value = buf.subarray(offset, offset + len).toString('latin1')
      offset += len
      return value
    }
    if (nextString() !== type) return false
    if (type === 'ssh-ed25519') {
      if (nextString()?.length !== 32) return false
    } else if (type === 'ssh-rsa') {
      if (!nextString() || !nextString()) return false
    } else {
      const suffix = type.slice('ecdsa-sha2-'.length)
      if (nextString() !== suffix || !nextString()) return false
    }
    return offset === buf.length
  }

  app.get('/api/auth/ssh-keys', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const keys = await query<SshKeyRow>(
      'SELECT id, name, public_key, fingerprint, created_at FROM ssh_keys WHERE user_id = $1 ORDER BY created_at DESC',
      [session.user_id],
    )
    return c.json({
      keys: keys.map((k) => ({
        id: k.id,
        name: k.name,
        publicKey: k.public_key,
        fingerprint: k.fingerprint,
        createdAt: toIso(k.created_at),
      })),
    })
  })

  app.post('/api/auth/ssh-keys', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const body = await c.req.json<{ name?: string; publicKey?: string }>().catch(() => null)
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    const publicKey = typeof body?.publicKey === 'string' ? body.publicKey.trim() : ''

    if (!name || name.length > 50) {
      return c.json({ message: 'A descriptive key name (up to 50 chars) is required.' }, 400)
    }

    if (!isValidOpenSshPublicKey(publicKey)) {
      return c.json(
        { message: 'Invalid public SSH key format (expected a single OpenSSH ssh-ed25519, ssh-rsa, or ecdsa key).' },
        400,
      )
    }

    const fingerprint = sshFingerprint(publicKey)
    const keyId = randomUUID()

    await query(
      'INSERT INTO ssh_keys (id, user_id, name, public_key, fingerprint) VALUES ($1, $2, $3, $4, $5)',
      [keyId, session.user_id, name, publicKey, fingerprint],
    )

    await logActivity(
      session.user_id,
      'add_ssh_key',
      `Added public SSH key "${name}" (${fingerprint})`,
      clientKey(c),
    )

    return c.json(
      {
        id: keyId,
        name,
        publicKey,
        fingerprint,
        createdAt: new Date().toISOString(),
      },
      201,
    )
  })

  app.delete('/api/auth/ssh-keys/:id', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const keyId = c.req.param('id')
    const key = await queryOne<SshKeyRow>(
      'SELECT * FROM ssh_keys WHERE id = $1 AND user_id = $2',
      [keyId, session.user_id],
    )
    if (!key) return c.json({ message: 'SSH key not found.' }, 404)

    await query('DELETE FROM ssh_keys WHERE id = $1', [key.id])
    await logActivity(
      session.user_id,
      'delete_ssh_key',
      `Deleted public SSH key "${key.name}"`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.get('/api/health', async (c) => {
    await purgeExpiredSessions()
    const version = await queryOne<{ server_version: string }>('SHOW server_version')
    const config = await getSystemSettings()
    return c.json({
      ok: true,
      service: 'solstice-api',
      database: `postgres ${version?.server_version}`,
      mail: mailTransportName(config),
    })
  })

  /*
   * Development only, and explicitly opt-in. Reset links travel by mail and the
   * file transport has no inbox, so this exposes what was written. It stays off
   * unless DEV_MAILBOX=1, because gating it on NODE_ENV alone would hand out
   * live reset tokens to any deployment that forgot to set NODE_ENV=production.
   */
  if (process.env.DEV_MAILBOX === '1') {
    app.get('/api/dev/mailbox', async (c) => {
      const { limit } = pagination(c, 20)
      const transport = mailTransportName()

      // Nothing is written to the mailbox when a real relay is configured, and
      // listing leftover files would present an expired reset link as current.
      return c.json({
        transport,
        directory: transport === 'file' ? mailboxDir() : null,
        messages: transport === 'file' ? await listMailbox(limit) : [],
      })
    })
  }

  /* ── Admin panel ─────────────────────────────────────────────────────── */

  /* Every port forward on the panel, with owner + server (admin overview). */
  app.get('/api/admin/port-forwards', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const rows = await query<{
      id: string
      kind: string
      host_port: number
      container_port: number
      protocol: string
      description: string
      created_at: Date | string
      instance_id: string
      instance_name: string
      instance_type: string
      owner_id: string
      owner_email: string
      owner_name: string
    }>(
      `SELECT pf.id, pf.kind, pf.host_port, pf.container_port, pf.protocol,
              pf.description, pf.created_at,
              i.id AS instance_id, i.name AS instance_name, i.type AS instance_type,
              u.id AS owner_id, u.email AS owner_email, u.name AS owner_name
         FROM port_forwards pf
         JOIN instances i ON i.id = pf.instance_id
         JOIN users u ON u.id = i.user_id
        ORDER BY pf.created_at DESC`,
    )

    const forwards: Array<Record<string, unknown>> = []
    for (const r of rows) {
      const inst = await queryOne<InstanceRow>(LOCAL_BY_ID, [
        r.instance_id,
      ])
      forwards.push({
        id: r.id,
        kind: r.kind,
        host: inst ? await sshHostFor(inst) : 'localhost',
        hostPort: r.host_port,
        containerPort: r.container_port,
        protocol: r.protocol,
        description: r.description ?? '',
        createdAt: toIso(r.created_at),
        instance: { id: r.instance_id, name: r.instance_name, type: r.instance_type },
        owner: { id: r.owner_id, email: r.owner_email, name: r.owner_name },
      })
    }

    return c.json({ forwards })
  })

  /* Remove any forward (abuse/misuse cleanup). Detaches the Incus device too. */
  app.delete('/api/admin/port-forwards/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const row = await queryOne<{
      kind: string
      host_port: number
      protocol: string
      instance_id: string
      instance_name: string
    }>(
      `SELECT pf.kind, pf.host_port, pf.protocol, i.id AS instance_id, i.name AS instance_name
         FROM port_forwards pf
         JOIN instances i ON i.id = pf.instance_id
        WHERE pf.id = $1 AND ${LOCAL_INSTANCE}`,
      [c.req.param('id')],
    )
    if (!row) return c.json({ message: 'Forward not found.' }, 404)

    await detachForward(row.instance_name, row).catch(() => {})
    await query('DELETE FROM port_forwards WHERE id = $1', [c.req.param('id')])
    await logActivity(
      admin.user.id,
      'admin_port_forward_delete',
      `Removed forward on port ${row.host_port} from "${row.instance_name}"`,
      clientKey(c),
    )
    return c.json({ ok: true })
  })

  app.get('/api/admin/users', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const rows = await query<
      UserRow & { instance_count: number; ssh_key_count: number; passkey_count: number }
    >(
      `SELECT u.*,
              (SELECT COUNT(*)::int FROM instances i WHERE i.user_id = u.id) AS instance_count,
              (SELECT COUNT(*)::int FROM ssh_keys k WHERE k.user_id = u.id) AS ssh_key_count,
              (SELECT COUNT(*)::int FROM passkeys p WHERE p.user_id = u.id) AS passkey_count
         FROM users u
        ORDER BY u.created_at ASC`,
    )

    return c.json(
      rows.map((u) => ({
        ...publicUser(u),
        instanceCount: u.instance_count,
        sshKeyCount: u.ssh_key_count,
        passkeyCount: u.passkey_count,
      })),
    )
  })

  app.post('/api/admin/users', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await readJson(c)
    const email = str(body.email).trim()
    const name = str(body.name || body.displayName).trim()
    const externalId = str(body.externalId).trim()
    const isAdmin = body.isAdmin === true
    const isFrozen = body.isFrozen === true
    const isSuspended = body.isSuspended === true
    const emailVerified = body.emailVerified !== false

    if (!email || !EMAIL_PATTERN.test(email)) {
      return c.json({ message: 'Enter a valid email address.' }, 400)
    }
    if (!name) {
      return c.json({ message: 'Enter a display name.' }, 400)
    }

    const taken = await findUserByEmail(email)
    if (taken) {
      return c.json({ message: 'That email is already registered.' }, 409)
    }

    const [derivedFirst, ...derivedRest] = name.split(/\s+/)
    const id = randomUUID()
    try {
      const created = await queryOne<UserRow>(
        `INSERT INTO users (id, email, name, first_name, last_name, external_id, is_admin, is_frozen, is_suspended, email_verified_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          id,
          email,
          name,
          derivedFirst || null,
          derivedRest.join(' ') || null,
          externalId || null,
          isAdmin,
          isFrozen,
          isSuspended,
          emailVerified ? new Date().toISOString() : null,
        ],
      )
      if (!created) return c.json({ message: 'Could not create the account.' }, 500)

      await logActivity(
        admin.user.id,
        'create_user',
        `Created user ${created.email}`,
        clientKey(c),
      )

      const config = await getSystemSettings()
      try {
        if (emailVerified) {
          const appName = config['app_name'] || 'Solstice'
          const origin = publicOrigin(config)
          const mailMsg = {
            to: created.email,
            ...accountCreatedEmail(created.name, origin, appName),
          }
          const sent = await sendMail(mailMsg, config)
          await logEmail(created.email, mailMsg.subject, mailMsg.text, created.id)
          console.log(
            sent.filePath
              ? `[admin create] ${created.email} -> ${sent.filePath}`
              : `[admin create] emailed ${created.email}`,
          )
        } else {
          await sendVerificationCode(created, config)
        }
      } catch (error) {
        console.error('[admin create] could not send mail', error)
      }

      return c.json({ ...publicUser(created), instanceCount: 0, sshKeyCount: 0, passkeyCount: 0 }, 201)
    } catch (err: any) {
      if (err?.code === '23505') {
        return c.json({ message: 'That email is already registered.' }, 409)
      }
      return c.json({ message: err?.message || 'Database error' }, 500)
    }
  })

  app.get('/api/admin/users/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const targetId = c.req.param('id')
    const row = await queryOne<UserRow & { instance_count: number; ssh_key_count: number; passkey_count: number; forward_count: number }>(
      `SELECT u.*,
              (SELECT COUNT(*)::int FROM instances i WHERE i.user_id = u.id) AS instance_count,
              (SELECT COUNT(*)::int FROM ssh_keys k WHERE k.user_id = u.id) AS ssh_key_count,
              (SELECT COUNT(*)::int FROM passkeys p WHERE p.user_id = u.id) AS passkey_count,
              (SELECT COUNT(*)::int FROM port_forwards pf JOIN instances i ON i.id = pf.instance_id WHERE i.user_id = u.id) AS forward_count
         FROM users u
        WHERE u.id = $1`,
      [targetId],
    )
    if (!row) return c.json({ message: 'User not found.' }, 404)

    return c.json({
      ...publicUser(row),
      instanceCount: row.instance_count,
      sshKeyCount: row.ssh_key_count,
      passkeyCount: row.passkey_count,
      forwardCount: row.forward_count,
    })
  })

  app.get('/api/admin/users/:id/activity', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const targetId = c.req.param('id')
    const target = await queryOne<UserRow>('SELECT id FROM users WHERE id = $1', [targetId])
    if (!target) return c.json({ message: 'User not found.' }, 404)

    const { limit, offset } = pagination(c, 50)

    const countRow = await queryOne<{ total: string }>(
      'SELECT count(*) AS total FROM activity_logs WHERE user_id = $1',
      [targetId],
    )
    const rows = await query<{
      id: string
      action: string
      details: string
      ip_address: string | null
      created_at: Date
    }>(
      'SELECT id, action, details, ip_address, created_at FROM activity_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3',
      [targetId, limit, offset],
    )

    const isDemo = await checkIsDemo()
    return c.json({
      total: Number(countRow?.total ?? 0),
      activities: rows.map((r) => ({
        id: r.id,
        action: r.action,
        details: r.details,
        ipAddress: isDemo && r.ip_address ? '198.51.100.1' : r.ip_address,
        createdAt: toIso(r.created_at),
      })),
    })
  })

  /* Panel-wide activity log: every user's actions, searchable and filterable. */
  app.get('/api/admin/activity', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const { limit, offset } = pagination(c, 25)
    const search = (c.req.query('q') ?? '').trim()
    const userId = (c.req.query('userId') ?? '').trim()
    const isDemo = await checkIsDemo()

    const conditions: string[] = []
    const values: unknown[] = []
    let idx = 1

    if (userId) {
      conditions.push(`a.user_id = $${idx++}`)
      values.push(userId)
    }
    if (search) {
      conditions.push(
        `(u.email ILIKE $${idx} OR u.name ILIKE $${idx} OR a.action ILIKE $${idx} OR a.details ILIKE $${idx}${isDemo ? '' : ` OR a.ip_address ILIKE $${idx}`})`,
      )
      values.push(`%${search}%`)
      idx++
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

    const countRow = await queryOne<{ total: string }>(
      `SELECT count(*) AS total FROM activity_logs a LEFT JOIN users u ON u.id = a.user_id ${where}`,
      values,
    )
    const rows = await query<{
      id: string
      action: string
      details: string
      ip_address: string | null
      created_at: Date | string
      user_id: string
      user_name: string | null
      user_email: string | null
      user_avatar: string | null
    }>(
      `SELECT a.id, a.action, a.details, a.ip_address, a.created_at, a.user_id,
              u.name AS user_name, u.email AS user_email, u.avatar_url AS user_avatar
         FROM activity_logs a
         LEFT JOIN users u ON u.id = a.user_id
        ${where}
        ORDER BY a.created_at DESC
        LIMIT $${idx++} OFFSET $${idx++}`,
      [...values, limit, offset],
    )

    return c.json({
      total: Number(countRow?.total ?? 0),
      activities: rows.map((r) => ({
        id: r.id,
        action: r.action,
        details: r.details,
        ipAddress: isDemo && r.ip_address ? '198.51.100.1' : r.ip_address,
        createdAt: toIso(r.created_at),
        user: r.user_id
          ? {
              id: r.user_id,
              name: r.user_name ?? 'Deleted user',
              email: r.user_email ?? '',
              avatarUrl: r.user_avatar ?? null,
            }
          : null,
      })),
    })
  })

  app.post('/api/admin/users/:id/disable-2fa', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const targetId = c.req.param('id')
    const target = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [targetId])
    if (!target) return c.json({ message: 'User not found.' }, 404)

    const deleted = await query<{ id: string }>('DELETE FROM passkeys WHERE user_id = $1 RETURNING id', [targetId])

    await logActivity(
      admin.user.id,
      'disable_user_2fa',
      `Disabled two-factor for ${target.email} (${deleted.length} passkey(s) removed)`,
      clientKey(c),
    )

    return c.json({ ok: true, removed: deleted.length })
  })

  app.get('/api/admin/users/:id/oauth-links', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const targetId = c.req.param('id')
    const target = await queryOne<UserRow>('SELECT id FROM users WHERE id = $1', [targetId])
    if (!target) return c.json({ message: 'User not found.' }, 404)

    const rows = await query<{
      id: string
      identifier: string
      created_at: Date | string
      last_used_at: Date | string | null
      provider_id: string
      provider_name: string
    }>(
      `SELECT l.id, l.identifier, l.created_at, l.last_used_at,
              p.id AS provider_id, p.name AS provider_name
         FROM oauth_links l
         JOIN oauth_providers p ON p.id = l.provider_id
        WHERE l.user_id = $1
        ORDER BY l.created_at DESC`,
      [targetId],
    )

    return c.json({
      links: rows.map((r) => ({
        id: r.id,
        providerId: r.provider_id,
        providerName: r.provider_name,
        identifier: r.identifier,
        createdAt: toIso(r.created_at),
        lastUsedAt: r.last_used_at ? toIso(r.last_used_at) : null,
      })),
    })
  })

  app.post('/api/admin/users/:id/oauth-links', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const targetId = c.req.param('id')
    const target = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [targetId])
    if (!target) return c.json({ message: 'User not found.' }, 404)

    const body = await c.req.json<any>().catch(() => null)
    const providerId = str(body?.providerId).trim()
    const identifier = str(body?.identifier).trim()
    if (!providerId || !identifier) {
      return c.json({ message: 'Provider and identifier are required.' }, 400)
    }

    const provider = await queryOne<OAuthProviderRow>(
      'SELECT * FROM oauth_providers WHERE id = $1',
      [providerId],
    )
    if (!provider) return c.json({ message: 'Provider not found.' }, 404)

    const taken = await queryOne<{ user_id: string }>(
      'SELECT user_id FROM oauth_links WHERE provider_id = $1 AND identifier = $2',
      [providerId, identifier],
    )
    if (taken) {
      return c.json({ message: 'That provider account is already linked to a user.' }, 409)
    }

    await query('INSERT INTO oauth_links (provider_id, user_id, identifier) VALUES ($1, $2, $3)', [
      providerId,
      targetId,
      identifier,
    ])
    await logActivity(
      admin.user.id,
      'link_oauth',
      `Linked ${provider.name} account (${identifier}) to ${target.email}`,
      clientKey(c),
    )

    return c.json({ ok: true }, 201)
  })

  app.delete('/api/admin/users/:id/oauth-links/:linkId', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const targetId = c.req.param('id')
    const link = await queryOne<{ id: string }>(
      'SELECT id FROM oauth_links WHERE id = $1 AND user_id = $2',
      [c.req.param('linkId'), targetId],
    )
    if (!link) return c.json({ message: 'Link not found.' }, 404)

    await query('DELETE FROM oauth_links WHERE id = $1', [c.req.param('linkId')])
    await logActivity(
      admin.user.id,
      'unlink_oauth',
      `Removed an OAuth link from user ${targetId}`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.patch('/api/admin/users/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const targetId = c.req.param('id')
    const body = await c.req.json<{
      isAdmin?: boolean
      username?: string | null
      name?: string
      firstName?: string | null
      lastName?: string | null
      language?: string
      externalId?: string | null
      isFrozen?: boolean
      isSuspended?: boolean
      emailVerified?: boolean
      portForwardLimit?: number | null
    }>().catch(() => null)
    if (!body) return c.json({ message: 'Invalid body.' }, 400)

    // Never let an operator strip their own rights and lock everyone out.
    if (body.isSuspended !== undefined && typeof body.isSuspended !== 'boolean') {
      return c.json({ message: 'Invalid suspension flag.' }, 400)
    }
    const self = targetId.toLowerCase().replace(/[{}-]/g, '') === admin.user.id.replaceAll('-', '')
    if (self && body.isSuspended) {
      return c.json({ message: 'You cannot suspend your own account.' }, 400)
    }
    if (self && body.isAdmin === false) {
      return c.json({ message: 'You cannot revoke your own admin access.' }, 400)
    }

    const fields: string[] = []
    const values: any[] = []
    let idx = 1

    if (body.isAdmin !== undefined) {
      fields.push(`is_admin = $${idx++}`)
      values.push(Boolean(body.isAdmin))
    }
    if (body.username !== undefined) {
      fields.push(`username = $${idx++}`)
      values.push(body.username ? String(body.username).trim() : null)
    }
    if (body.name !== undefined) {
      fields.push(`name = $${idx++}`)
      values.push(String(body.name).trim())
    }
    if (body.firstName !== undefined) {
      fields.push(`first_name = $${idx++}`)
      values.push(body.firstName ? String(body.firstName).trim() : null)
    }
    if (body.lastName !== undefined) {
      fields.push(`last_name = $${idx++}`)
      values.push(body.lastName ? String(body.lastName).trim() : null)
    }
    if (body.language !== undefined) {
      fields.push(`language = $${idx++}`)
      values.push(String(body.language).trim())
    }
    if (body.externalId !== undefined) {
      fields.push(`external_id = $${idx++}`)
      values.push(body.externalId ? String(body.externalId).trim() : null)
    }
    if (body.isFrozen !== undefined) {
      fields.push(`is_frozen = $${idx++}`)
      values.push(Boolean(body.isFrozen))
    }
    if (body.isSuspended !== undefined) {
      fields.push(`is_suspended = $${idx++}`)
      values.push(Boolean(body.isSuspended))
    }
    if (body.portForwardLimit !== undefined) {
      if (body.portForwardLimit === null) {
        fields.push(`port_forward_limit = $${idx++}`)
        values.push(null)
      } else {
        const n = Math.floor(Number(body.portForwardLimit))
        if (!Number.isFinite(n) || n < 0 || n > 1000) {
          return c.json({ message: 'Port forward limit must be 0-1000 or null.' }, 400)
        }
        fields.push(`port_forward_limit = $${idx++}`)
        values.push(n)
      }
    }
    if (body.emailVerified !== undefined) {
      if (body.emailVerified) {
        fields.push(`email_verified_at = COALESCE(email_verified_at, now())`)
      } else {
        fields.push(`email_verified_at = NULL`)
      }
    }

    if (fields.length === 0) {
      return c.json({ message: 'No fields provided.' }, 400)
    }

    values.push(targetId)
    const updated = await queryOne<UserRow>(
      `WITH updated AS (
         UPDATE users SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *
       ), revoked AS (
         DELETE FROM sessions USING updated WHERE sessions.user_id = updated.id AND updated.is_suspended
       ) SELECT * FROM updated`,
      values,
    )
    if (!updated) return c.json({ message: 'User not found.' }, 404)

    await logActivity(
      admin.user.id,
      'update_user',
      `Updated user ${updated.email}`,
      clientKey(c),
    )

    return c.json(publicUser(updated))
  })

  app.delete('/api/admin/users/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const targetId = c.req.param('id')
    if (targetId === admin.user.id) {
      return c.json({ message: 'You cannot delete your own account here.' }, 400)
    }

    const target = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [targetId])
    if (!target) return c.json({ message: 'User not found.' }, 404)

    if (!(await deleteEmptyAccount(targetId))) {
      return c.json({ message: 'Delete or transfer this user’s servers before deleting their account.' }, 409)
    }

    await logActivity(
      admin.user.id,
      'delete_user',
      `Deleted user ${target.email}`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  /* Announcements API */
  app.get('/api/announcements', async (c) => {
    const rows = await query<{
      id: string
      type: string
      title: string
      content: string
      dismissible: boolean
      enabled: boolean
      enabled_start: Date | null
      enabled_end: Date | null
      dismissible_end: Date | null
      created_at: Date
    }>(
      `SELECT * FROM announcements
        WHERE enabled = true
          AND (enabled_start IS NULL OR enabled_start <= now())
          AND (enabled_end IS NULL OR enabled_end > now())
        ORDER BY created_at DESC`,
    )
    return c.json({
      announcements: rows.map((r) => ({
        id: r.id,
        type: r.type,
        title: r.title,
        content: r.content,
        dismissible: r.dismissible,
        enabled: r.enabled,
        enabledStart: r.enabled_start ? toIso(r.enabled_start) : null,
        enabledEnd: r.enabled_end ? toIso(r.enabled_end) : null,
        dismissibleEnd: r.dismissible_end ? toIso(r.dismissible_end) : null,
        createdAt: toIso(r.created_at),
      })),
    })
  })

  app.get('/api/admin/announcements', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const rows = await query<{
      id: string
      type: string
      title: string
      content: string
      enabled: boolean
      dismissible: boolean
      enabled_start: Date | null
      enabled_end: Date | null
      dismissible_end: Date | null
      created_at: Date
      updated_at: Date
    }>('SELECT * FROM announcements ORDER BY created_at DESC')

    return c.json({
      announcements: rows.map((r) => ({
        id: r.id,
        type: r.type,
        title: r.title,
        content: r.content,
        enabled: r.enabled,
        dismissible: r.dismissible,
        enabledStart: r.enabled_start ? toIso(r.enabled_start) : null,
        enabledEnd: r.enabled_end ? toIso(r.enabled_end) : null,
        dismissibleEnd: r.dismissible_end ? toIso(r.dismissible_end) : null,
        createdAt: toIso(r.created_at),
        updatedAt: toIso(r.updated_at),
      })),
    })
  })

  app.get('/api/admin/announcements/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const row = await queryOne<{
      id: string
      type: string
      title: string
      content: string
      enabled: boolean
      dismissible: boolean
      enabled_start: Date | null
      enabled_end: Date | null
      dismissible_end: Date | null
      created_at: Date
      updated_at: Date
    }>('SELECT * FROM announcements WHERE id = $1', [c.req.param('id')])

    if (!row) return c.json({ message: 'Announcement not found.' }, 404)

    return c.json({
      announcement: {
        id: row.id,
        type: row.type,
        title: row.title,
        content: row.content,
        enabled: row.enabled,
        dismissible: row.dismissible,
        enabledStart: row.enabled_start ? toIso(row.enabled_start) : null,
        enabledEnd: row.enabled_end ? toIso(row.enabled_end) : null,
        dismissibleEnd: row.dismissible_end ? toIso(row.dismissible_end) : null,
        createdAt: toIso(row.created_at),
        updatedAt: toIso(row.updated_at),
      },
    })
  })

  function validAnnouncementDates(body: Record<string, unknown>) {
    return ['enabledStart', 'enabledEnd', 'dismissibleEnd'].every((key) => {
      const value = body[key]
      return value == null || value === '' ||
        (typeof value === 'string' && Number.isFinite(Date.parse(value)))
    })
  }

  app.post('/api/admin/announcements', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<any>().catch(() => null)
    if (!body || typeof body !== 'object') {
      return c.json({ message: 'Invalid payload.' }, 400)
    }

    const title = str(body.title).trim()
    const content = str(body.content).trim()
    const type = str(body.type).trim() || 'info'
    const enabled = body.enabled !== false
    if (!validAnnouncementDates(body)) return c.json({ message: 'Invalid announcement date.' }, 400)
    const dismissible = Boolean(body.dismissible)
    const enabledStart = body.enabledStart ? new Date(body.enabledStart).toISOString() : null
    const enabledEnd = body.enabledEnd ? new Date(body.enabledEnd).toISOString() : null
    const dismissibleEnd = body.dismissibleEnd ? new Date(body.dismissibleEnd).toISOString() : null

    if (!title) return c.json({ message: 'Title is required.' }, 400)
    if (!content) return c.json({ message: 'Content is required.' }, 400)

    const id = randomUUID()
    const created = await queryOne<{
      id: string
      type: string
      title: string
      content: string
      enabled: boolean
      dismissible: boolean
      enabled_start: Date | null
      enabled_end: Date | null
      dismissible_end: Date | null
      created_at: Date
      updated_at: Date
    }>(
      `INSERT INTO announcements (id, type, title, content, enabled, dismissible, enabled_start, enabled_end, dismissible_end)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [id, type, title, content, enabled, dismissible, enabledStart, enabledEnd, dismissibleEnd],
    )

    await logActivity(
      admin.user.id,
      'create_announcement',
      `Created announcement "${title}"`,
      clientKey(c),
    )

    return c.json(
      {
        announcement: {
          id: created!.id,
          type: created!.type,
          title: created!.title,
          content: created!.content,
          enabled: created!.enabled,
          dismissible: created!.dismissible,
          enabledStart: created!.enabled_start ? toIso(created!.enabled_start) : null,
          enabledEnd: created!.enabled_end ? toIso(created!.enabled_end) : null,
          dismissibleEnd: created!.dismissible_end ? toIso(created!.dismissible_end) : null,
          createdAt: toIso(created!.created_at),
          updatedAt: toIso(created!.updated_at),
        },
      },
      201,
    )
  })

  app.patch('/api/admin/announcements/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const body = await c.req.json<any>().catch(() => null)
    if (!body || typeof body !== 'object') {
      return c.json({ message: 'Invalid payload.' }, 400)
    }

    if (!validAnnouncementDates(body)) return c.json({ message: 'Invalid announcement date.' }, 400)
    const existing = await queryOne('SELECT * FROM announcements WHERE id = $1', [id])
    if (!existing) return c.json({ message: 'Announcement not found.' }, 404)

    const updates: string[] = []
    const values: any[] = []
    let idx = 1

    if ('title' in body) {
      const title = str(body.title).trim()
      if (!title) return c.json({ message: 'Title cannot be empty.' }, 400)
      updates.push(`title = $${idx++}`)
      values.push(title)
    }

    if ('content' in body) {
      const content = str(body.content).trim()
      if (!content) return c.json({ message: 'Content cannot be empty.' }, 400)
      updates.push(`content = $${idx++}`)
      values.push(content)
    }

    if ('type' in body) {
      updates.push(`type = $${idx++}`)
      values.push(str(body.type).trim() || 'info')
    }

    if ('enabled' in body) {
      updates.push(`enabled = $${idx++}`)
      values.push(Boolean(body.enabled))
    }

    if ('dismissible' in body) {
      updates.push(`dismissible = $${idx++}`)
      values.push(Boolean(body.dismissible))
    }

    if ('enabledStart' in body) {
      updates.push(`enabled_start = $${idx++}`)
      values.push(body.enabledStart ? new Date(body.enabledStart).toISOString() : null)
    }

    if ('enabledEnd' in body) {
      updates.push(`enabled_end = $${idx++}`)
      values.push(body.enabledEnd ? new Date(body.enabledEnd).toISOString() : null)
    }

    if ('dismissibleEnd' in body) {
      updates.push(`dismissible_end = $${idx++}`)
      values.push(body.dismissibleEnd ? new Date(body.dismissibleEnd).toISOString() : null)
    }

    if (updates.length === 0) {
      return c.json({ message: 'No updates provided.' }, 400)
    }

    updates.push(`updated_at = now()`)
    values.push(id)

    const updated = await queryOne<{
      id: string
      type: string
      title: string
      content: string
      enabled: boolean
      dismissible: boolean
      enabled_start: Date | null
      enabled_end: Date | null
      dismissible_end: Date | null
      created_at: Date
      updated_at: Date
    }>(
      `UPDATE announcements SET ${updates.join(', ')} WHERE id = $${idx} RETURNING *`,
      values,
    )

    await logActivity(
      admin.user.id,
      'update_announcement',
      `Updated announcement "${updated!.title}"`,
      clientKey(c),
    )

    return c.json({
      announcement: {
        id: updated!.id,
        type: updated!.type,
        title: updated!.title,
        content: updated!.content,
        enabled: updated!.enabled,
        dismissible: updated!.dismissible,
        enabledStart: updated!.enabled_start ? toIso(updated!.enabled_start) : null,
        enabledEnd: updated!.enabled_end ? toIso(updated!.enabled_end) : null,
        dismissibleEnd: updated!.dismissible_end ? toIso(updated!.dismissible_end) : null,
        createdAt: toIso(updated!.created_at),
        updatedAt: toIso(updated!.updated_at),
      },
    })
  })

  app.delete('/api/admin/announcements/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const existing = await queryOne<{ title: string }>('SELECT title FROM announcements WHERE id = $1', [id])
    if (!existing) return c.json({ message: 'Announcement not found.' }, 404)

    await query('DELETE FROM announcements WHERE id = $1', [id])

    await logActivity(
      admin.user.id,
      'delete_announcement',
      `Deleted announcement "${existing.title}"`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  /* Assets API */
  const assetLimit = (maxSize: number) => bodyLimit({
    maxSize,
    onError: c => c.json({ message: 'Upload request too large.' }, 413),
  })
  const uploadLimit = assetLimit(14 * 1024 * 1024)
  app.get('/api/admin/assets', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const rawPath = c.req.query('path') || 'assets'
    const config = await getSystemSettings()
    const storageConfig = parseStorageConfig(config)

    try {
      const result = await listAssets({
        prefix: rawPath,
        config: storageConfig,
        publicOrigin: publicOrigin(config),
      })
      return c.json({
        items: result.items,
        currentPath: result.currentPath,
        driver: storageConfig.driver,
      })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to list assets.' }, 500)
    }
  })

  app.post('/api/admin/assets/directory', assetLimit(8192), async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<any>().catch(() => null)
    if (typeof body?.name !== 'string' || !body.name) {
      return c.json({ message: 'Directory name is required.' }, 400)
    }

    const parentPath = typeof body.path === 'string' ? body.path : 'assets'
    const config = await getSystemSettings()
    const storageConfig = parseStorageConfig(config)

    try {
      const result = await createAssetDirectory({
        path: parentPath,
        name: body.name,
        config: storageConfig,
      })

      await logActivity(
        admin.user.id,
        'create_asset_directory',
        `Created directory "${result.path}"`,
        clientKey(c),
      )

      return c.json(result, 201)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to create directory.' }, 400)
    }
  })

  app.post('/api/admin/assets/upload', uploadLimit, async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const contentType = c.req.header('content-type') || ''
    const config = await getSystemSettings()
    const storageConfig = parseStorageConfig(config)
    const origin = publicOrigin(config)

    const uploadedFiles: Array<{ name: string; url: string; key: string }> = []

    try {
      if (contentType.includes('multipart/form-data')) {
        const body = await c.req.parseBody({ all: true }).catch(() => null)
        if (!body) return c.json({ message: 'Invalid multipart body.' }, 400)
        const targetPath = typeof body['path'] === 'string' ? body['path'] : 'assets'
        if (targetPath !== 'assets' && !targetPath.startsWith('assets/')) return c.json({ message: 'Invalid asset path.' }, 400)
        const rawFiles = body['files'] || body['file']
        const fileList = Array.isArray(rawFiles) ? rawFiles : [rawFiles]
        if (fileList.length > 32 || fileList.some(file => file instanceof File && file.size > ASSET_BYTES)) {
          return c.json({ message: 'Maximum 32 files, 10 MiB each.' }, 413)
        }

        for (const file of fileList) {
          if (file instanceof File) {
            const buffer = Buffer.from(await file.arrayBuffer())
            const mime = file.type || 'application/octet-stream'
            const res = await uploadAsset({
              folder: targetPath,
              filename: file.name,
              buffer,
              contentType: mime,
              config: storageConfig,
              publicOrigin: origin,
            })
            uploadedFiles.push({ name: file.name, url: res.url, key: res.key })
          }
        }
      } else {
        const body = await c.req.json<any>().catch(() => null)
        if (!body || !body.dataUrl) {
          return c.json({ message: 'No file provided.' }, 400)
        }
        const targetPath = typeof body.path === 'string' ? body.path : 'assets'
        if (targetPath !== 'assets' && !targetPath.startsWith('assets/')) return c.json({ message: 'Invalid asset path.' }, 400)
        const parsed = parseDataUrl(body.dataUrl, true)
        if (!parsed) return c.json({ message: 'Invalid data URL.' }, 422)

        const res = await uploadAsset({
          folder: targetPath,
          filename: typeof body.filename === 'string' ? body.filename : `${randomUUID()}.${parsed.extension}`,
          buffer: parsed.buffer,
          contentType: parsed.contentType,
          config: storageConfig,
          publicOrigin: origin,
        })
        uploadedFiles.push({ name: body.filename || res.key, url: res.url, key: res.key })
      }

      if (uploadedFiles.length === 0) {
        return c.json({ message: 'No files were uploaded.' }, 400)
      }

      await logActivity(
        admin.user.id,
        'upload_asset',
        `Uploaded ${uploadedFiles.length} file(s) to assets`,
        clientKey(c),
      )

      return c.json({ ok: true, files: uploadedFiles }, 201)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to upload file(s).' }, 500)
    }
  })

  app.delete('/api/admin/assets', assetLimit(64 * 1024), async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<any>().catch(() => null)
    const pathsToDelete: string[] = []

    if (body) {
      if (Array.isArray(body.paths)) {
        pathsToDelete.push(...body.paths.filter((p: any) => typeof p === 'string'))
      } else if (typeof body.path === 'string') {
        pathsToDelete.push(body.path)
      }
    }

    if (pathsToDelete.length === 0) {
      const qPath = c.req.query('path')
      if (qPath) pathsToDelete.push(qPath)
    }

    if (pathsToDelete.length === 0) {
      return c.json({ message: 'Path to delete is required.' }, 400)
    }

    const config = await getSystemSettings()
    const storageConfig = parseStorageConfig(config)

    for (const p of pathsToDelete) {
      try {
        await deleteAsset({ path: p, config: storageConfig })
      } catch (err: any) {
        return c.json({ message: err?.message || `Failed to delete ${p}.` }, 400)
      }
    }

    await logActivity(
      admin.user.id,
      'delete_asset',
      `Deleted ${pathsToDelete.length} asset(s)`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  /* Infrastructure: Locations */
  app.get('/api/admin/locations', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const locations = await query<any>(
      `SELECT l.id,
              l.short_code AS "shortCode",
              l.name,
              l.description,
              l.country_code AS "countryCode",
              l.city,
              l.created_at AS "createdAt",
              l.updated_at AS "updatedAt",
              COALESCE(count(n.id), 0)::int AS "nodeCount",
              COALESCE(json_agg(json_build_object(
                'id', n.id,
                'name', n.name,
                'fqdn', n.fqdn,
                'ipAddress', n.ip_address,
                'maintenance', n.maintenance,
                'cpuCores', n.cpu_cores,
                'memoryMb', n.memory_limit_mb,
                'diskGb', n.disk_limit_gb
              )) FILTER (WHERE n.id IS NOT NULL), '[]'::json) AS nodes
         FROM locations l
         LEFT JOIN nodes n ON n.location_id = l.id
        GROUP BY l.id
        ORDER BY l.created_at ASC`,
    )

    const unassignedNodes = await query<any>(
      `SELECT id, name, fqdn, ip_address AS "ipAddress", maintenance, cpu_cores AS "cpuCores", memory_limit_mb AS "memoryMb", disk_limit_gb AS "diskGb"
         FROM nodes
        WHERE location_id IS NULL
        ORDER BY name ASC`,
    )

    if (await checkIsDemo()) {
      for (const loc of locations) {
        if (Array.isArray(loc.nodes)) {
          loc.nodes.forEach(maskDemoNode)
        }
      }
      unassignedNodes.forEach(maskDemoNode)
    }

    return c.json({ locations, unassignedNodes })
  })

  app.post('/api/admin/locations', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<any>().catch(() => null)
    if (!body || !body.shortCode || !body.name) {
      return c.json({ message: 'Short code and name are required.' }, 400)
    }

    const shortCode = String(body.shortCode).trim().toLowerCase()
    const name = String(body.name).trim()
    const description = String(body.description || '').trim()
    const countryCode = String(body.countryCode || 'US').trim().toUpperCase()
    const city = String(body.city || '').trim()

    try {
      const row = await queryOne<{ id: string }>(
        `INSERT INTO locations (short_code, name, description, country_code, city)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [shortCode, name, description, countryCode, city],
      )

      if (!row) return c.json({ message: 'Failed to create location.' }, 500)

      if (Array.isArray(body.nodeIds) && body.nodeIds.length > 0) {
        await query(
          `UPDATE nodes SET location_id = $1, updated_at = now() WHERE id = ANY($2)`,
          [row.id, body.nodeIds],
        )
      }

      await logActivity(
        admin.user.id,
        'create_location',
        `Created location "${shortCode}" (${name})`,
        clientKey(c),
      )

      return c.json({ ok: true, id: row.id }, 201)
    } catch (err: any) {
      if (err?.code === '23505') {
        return c.json({ message: 'A location with this short code already exists.' }, 409)
      }
      return c.json({ message: err?.message || 'Database error' }, 500)
    }
  })

  app.patch('/api/admin/locations/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const body = await c.req.json<any>().catch(() => null)
    if (!body) return c.json({ message: 'Invalid payload.' }, 400)

    const existing = await queryOne<{ id: string; name: string }>('SELECT id, name FROM locations WHERE id = $1', [id])
    if (!existing) return c.json({ message: 'Location not found.' }, 404)

    const fields: string[] = []
    const values: any[] = []
    let idx = 1

    if (body.shortCode !== undefined) {
      fields.push(`short_code = $${idx++}`)
      values.push(String(body.shortCode).trim().toLowerCase())
    }
    if (body.name !== undefined) {
      fields.push(`name = $${idx++}`)
      values.push(String(body.name).trim())
    }
    if (body.description !== undefined) {
      fields.push(`description = $${idx++}`)
      values.push(String(body.description).trim())
    }
    if (body.countryCode !== undefined) {
      fields.push(`country_code = $${idx++}`)
      values.push(String(body.countryCode).trim().toUpperCase())
    }
    if (body.city !== undefined) {
      fields.push(`city = $${idx++}`)
      values.push(String(body.city).trim())
    }

    if (fields.length > 0) {
      fields.push(`updated_at = now()`)
      values.push(id)
      await query(`UPDATE locations SET ${fields.join(', ')} WHERE id = $${idx}`, values)
    }

    if (Array.isArray(body.nodeIds)) {
      await query(
        `UPDATE nodes SET location_id = NULL, updated_at = now() WHERE location_id = $1 AND NOT (id = ANY($2))`,
        [id, body.nodeIds],
      )
      if (body.nodeIds.length > 0) {
        await query(
          `UPDATE nodes SET location_id = $1, updated_at = now() WHERE id = ANY($2)`,
          [id, body.nodeIds],
        )
      }
    }

    await logActivity(
      admin.user.id,
      'update_location',
      `Updated location "${existing.name}"`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.delete('/api/admin/locations/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const existing = await queryOne<{ name: string }>('SELECT name FROM locations WHERE id = $1', [id])
    if (!existing) return c.json({ message: 'Location not found.' }, 404)

    await query('DELETE FROM locations WHERE id = $1', [id])

    await logActivity(
      admin.user.id,
      'delete_location',
      `Deleted location "${existing.name}"`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  /* Infrastructure: Nodes */
  app.get('/api/admin/nodes', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const nodes = await query<any>(
      `SELECT n.id, n.id IN (SELECT id FROM nodes WHERE ${LOCAL_NODE}) AS "isLocal",
              n.name,
              n.display_name AS "displayName",
              n.cpu_model AS "cpuModel",
              n.cpu_display AS "cpuDisplay",
              n.fqdn,
              n.ip_address AS "ipAddress",
              n.public_ip AS "publicIp",
              n.port,
              n.location_id AS "locationId",
              n.is_public AS "isPublic",
              n.maintenance,
              n.memory_limit_mb AS "memoryLimitMb",
              n.disk_limit_gb AS "diskLimitGb",
              n.server_limit AS "serverLimit",
              n.storage_enabled AS "storageEnabled",
              n.direct_ssh AS "directSsh",
              n.cpu_cores AS "cpuCores",
              n.created_at AS "createdAt",
              l.short_code AS "locationShortCode",
              l.name AS "locationName",
              l.country_code AS "locationCountryCode",
              l.city AS "locationCity"
         FROM nodes n
         LEFT JOIN locations l ON l.id = n.location_id
        ORDER BY n.name ASC`,
    )

    let systemDefaults = {
      cpuCores: os.cpus().length || 4,
      memoryLimitMb: Math.round(os.totalmem() / (1024 * 1024)) || 4096,
      diskLimitGb: 100,
    }
    try {
      const stats = statfsSync('/')
      systemDefaults.diskLimitGb = Math.round((stats.blocks * stats.bsize) / (1024 * 1024 * 1024)) || 100
    } catch {
      // fallback
    }

    if (await checkIsDemo()) {
      nodes.forEach(maskDemoNode)
    }

    return c.json({ nodes, systemDefaults })
  })

  app.post('/api/admin/nodes', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<any>().catch(() => null)
    if (!body || !body.name || !body.fqdn) {
      return c.json({ message: 'Node name and FQDN are required.' }, 400)
    }

    if (String(body.name).trim() === 'local-incus') {
      return c.json({ message: 'The local-incus name is reserved.' }, 409)
    }

    try {
      const row = await queryOne<{ id: string }>(
        `INSERT INTO nodes (name, display_name, cpu_model, cpu_display, fqdn, ip_address, public_ip, port, location_id, is_public, maintenance, memory_limit_mb, disk_limit_gb, cpu_cores, server_limit, direct_ssh)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         RETURNING id`,
        [
          String(body.name).trim(),
          String(body.displayName || '').trim(),
          String(body.cpuModel || '').trim(),
          String(body.cpuDisplay || '').trim(),
          String(body.fqdn).trim(),
          String(body.ipAddress || body.fqdn).trim(),
          String(body.publicIp || '').trim(),
          Number(body.port) || 8443,
          body.locationId || null,
          body.isPublic !== false,
          body.maintenance === true,
          Number(body.memoryLimitMb) || 16384,
          Number(body.diskLimitGb) || 250,
          Number(body.cpuCores) || 8,
          Number(body.serverLimit) || 0,
          body.directSsh !== false,
        ],
      )

      await logActivity(
        admin.user.id,
        'create_node',
        `Created node "${body.name}"`,
        clientKey(c),
      )

      return c.json({ ok: true, id: row?.id }, 201)
    } catch (err: any) {
      if (err?.code === '23505') {
        return c.json({ message: 'A node with this name already exists.' }, 409)
      }
      return c.json({ message: err?.message || 'Database error' }, 500)
    }
  })

  app.patch('/api/admin/nodes/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const body = await c.req.json<any>().catch(() => null)
    if (!body) return c.json({ message: 'Invalid payload.' }, 400)

    const existing = await queryOne<{ name: string; fqdn: string }>('SELECT name, fqdn FROM nodes WHERE id = $1', [id])
    if (!existing) return c.json({ message: 'Node not found.' }, 404)

    const isDefaultLocal = existing.name === 'local-incus'
    if (body.name !== undefined && (String(body.name).trim() === 'local-incus') !== isDefaultLocal) {
      return c.json({ message: 'The local-incus name is reserved. Change the display name instead.' }, 409)
    }

    const fields: string[] = []
    const values: any[] = []
    let idx = 1

    if (body.name !== undefined) {
      fields.push(`name = $${idx++}`)
      values.push(String(body.name).trim())
    }
    if (body.displayName !== undefined) {
      fields.push(`display_name = $${idx++}`)
      values.push(String(body.displayName).trim())
    }
    if (body.cpuModel !== undefined) {
      fields.push(`cpu_model = $${idx++}`)
      values.push(String(body.cpuModel).trim())
    }
    if (body.cpuDisplay !== undefined) {
      fields.push(`cpu_display = $${idx++}`)
      values.push(String(body.cpuDisplay).trim())
    }
    if (body.fqdn !== undefined && !isDefaultLocal) {
      fields.push(`fqdn = $${idx++}`)
      values.push(String(body.fqdn).trim())
    }
    if (body.ipAddress !== undefined && !isDefaultLocal) {
      fields.push(`ip_address = $${idx++}`)
      values.push(String(body.ipAddress).trim())
    }
    if (body.port !== undefined && !isDefaultLocal) {
      fields.push(`port = $${idx++}`)
      values.push(Number(body.port) || 8443)
    }
    if (body.publicIp !== undefined) {
      fields.push(`public_ip = $${idx++}`)
      values.push(String(body.publicIp).trim())
    }
    if (body.locationId !== undefined) {
      fields.push(`location_id = $${idx++}`)
      values.push(body.locationId || null)
    }
    if (body.isPublic !== undefined) {
      fields.push(`is_public = $${idx++}`)
      values.push(Boolean(body.isPublic))
    }
    if (body.maintenance !== undefined) {
      fields.push(`maintenance = $${idx++}`)
      values.push(Boolean(body.maintenance))
    }
    if (body.memoryLimitMb !== undefined) {
      fields.push(`memory_limit_mb = $${idx++}`)
      values.push(Number(body.memoryLimitMb) || 16384)
    }
    if (body.diskLimitGb !== undefined) {
      fields.push(`disk_limit_gb = $${idx++}`)
      values.push(Number(body.diskLimitGb) || 250)
    }
    if (body.serverLimit !== undefined) {
      fields.push(`server_limit = $${idx++}`)
      values.push(Number(body.serverLimit) || 0)
    }
    if (body.storageEnabled !== undefined) {
      fields.push(`storage_enabled = $${idx++}`)
      values.push(Boolean(body.storageEnabled))
    }
    if (body.directSsh !== undefined) {
      fields.push(`direct_ssh = $${idx++}`)
      values.push(Boolean(body.directSsh))
    }
    if (body.cpuCores !== undefined) {
      fields.push(`cpu_cores = $${idx++}`)
      values.push(Number(body.cpuCores) || 8)
    }
    if (body.primaryNetwork !== undefined) {
      fields.push(`primary_network = $${idx++}`)
      values.push(String(body.primaryNetwork).trim() || 'incusbr0')
    }

    if (fields.length > 0) {
      fields.push(`updated_at = now()`)
      values.push(id)
      await query(`UPDATE nodes SET ${fields.join(', ')} WHERE id = $${idx}`, values)
    }

    await logActivity(
      admin.user.id,
      'update_node',
      `Updated node "${existing.name}"`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  async function incusNode(id: string) {
    return queryOne<{
      id: string; name: string; fqdn: string; ip_address: string; port: number; public_ip: string
      primary_network: string; disk_limit_gb: number; storage_enabled: boolean; isLocal: boolean; host: string
    }>(`SELECT *, (${LOCAL_NODE}) AS "isLocal", COALESCE(NULLIF(ip_address, ''), fqdn) AS host
          FROM nodes WHERE id = $1`, [id])
  }

  // Node rows only know their connection target via name/fqdn/ip; the local
  // node is the seeded one (see LOCAL_NODE in nodes.ts).
  function incusNodeOpts(node: { name?: string; fqdn?: string; ip_address?: string; port?: number } | null) {
    if (!node) return undefined
    const isLocal = node.name === 'local-incus'
    return { host: node.ip_address || node.fqdn, port: node.port || 8443, isLocal }
  }

  app.get('/api/admin/nodes/:id/network', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const node = await incusNode(id)
    if (!node) return c.json({ message: 'Node not found.' }, 404)

    let networks: any[] = []
    try {
      const res = await incusRequest<any[]>('GET', '/1.0/networks?recursion=1', undefined, 15000, incusNodeOpts(node))
      const raw = res?.metadata ?? res
      if (Array.isArray(raw)) {
        networks = raw.filter((n) => n.managed || ['bridge', 'physical'].includes(n.type))
      }
    } catch {
      return c.json({ message: 'Failed to query Incus networks.' }, 502)
    }

    const config = await getSystemSettings()

    // Node overview statistics
    const statsRow = await queryOne<{
      total_instances: string
      suspended_instances: string
    }>(
      `SELECT
         COUNT(*)::text AS total_instances,
         COUNT(*) FILTER (WHERE suspend_reason IS NOT NULL AND suspend_reason <> '')::text AS suspended_instances
       FROM instances
       WHERE node_id = $1`,
      [id],
    )

    const totalInstances = Number(statsRow?.total_instances || 0)
    const suspendedInstances = Number(statsRow?.suspended_instances || 0)
    const activeInstances = Math.max(0, totalInstances - suspendedInstances)

    const pfRow = await queryOne<{
      used_ports: string
    }>(
      `SELECT COUNT(*)::text AS used_ports
       FROM port_forwards pf
       JOIN instances i ON i.id = pf.instance_id
       WHERE i.node_id = $1`,
      [id],
    )

    const portRangeStart = Number(config['port_forward_start']) || 22000
    const portRangeEnd = Number(config['port_forward_end']) || 22999
    const totalPorts = Math.max(0, portRangeEnd - portRangeStart + 1)
    const usedPorts = Number(pfRow?.used_ports || 0)
    const availablePorts = Math.max(0, totalPorts - usedPorts)

    const isDemo = await checkIsDemo()

    return c.json({
      node: {
        id: node.id,
        name: node.name,
        fqdn: isDemo && node.fqdn ? 'node.example.test' : node.fqdn,
        ipAddress: isDemo && node.ip_address ? mockDemoIp4(node.name || 'node-ip') : node.ip_address,
        publicIp: isDemo && node.public_ip ? mockDemoIp4((node.name || 'node') + '-pub') : node.public_ip,
        primaryNetwork: node.primary_network || 'incusbr0',
      },
      stats: {
        servers: {
          total: totalInstances,
          active: activeInstances,
          suspended: suspendedInstances,
          awaitingSetup: 0,
        },
        ports: {
          total: totalPorts,
          available: availablePorts,
          inUse: usedPorts,
        },
      },
      portForwardRange: {
        start: portRangeStart,
        end: portRangeEnd,
      },
      networks: isDemo ? networks.map(({ name, type, managed, config, used_by }) => ({
        name, type, managed,
        used_by: used_by?.map(() => ''),
        config: {
          'bridge.mtu': config?.['bridge.mtu'],
          'ipv4.nat': config?.['ipv4.nat'],
          'ipv4.address': config?.['ipv4.address'] && config['ipv4.address'] !== 'none' ? '198.51.100.1/24' : 'none',
          'ipv6.address': config?.['ipv6.address'] && config['ipv6.address'] !== 'none' ? '2001:db8::1/64' : 'none',
        },
      })) : networks,
    })
  })

  /* Create new Incus network bridge on the node */
  app.post('/api/admin/nodes/:id/networks', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const node = await incusNode(id)
    if (!node) return c.json({ message: 'Node not found.' }, 404)

    const body = await c.req.json<any>().catch(() => null)
    const name = String(body?.name ?? '').trim().toLowerCase()
    if (!name || !/^[a-z0-9_-]{2,32}$/.test(name)) {
      return c.json({ message: 'Network name must be 2-32 lowercase alphanumeric characters.' }, 400)
    }

    const mtu = Math.floor(Number(body?.mtu)) || 1372
    const nat = body?.nat !== false
    const ipv4 = String(body?.ipv4 ?? '').trim() || 'auto'
    const ipv6 = String(body?.ipv6 ?? '').trim() || 'auto'

    const config: Record<string, string> = {
      'bridge.mtu': String(mtu),
      'ipv4.address': ipv4,
      'ipv4.nat': nat ? 'true' : 'false',
      'ipv6.address': ipv6,
      'ipv6.nat': nat ? 'true' : 'false',
    }

    try {
      await incusRequest<any>('POST', '/1.0/networks', {
        name,
        type: 'bridge',
        config,
      }, 15000, node)
      await logActivity(
        admin.user.id,
        'create_network',
        `Created network bridge "${name}" on node "${node.name}"`,
        clientKey(c),
      )
      return c.json({ ok: true, name })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to create network.' }, 502)
    }
  })

  /* Update Incus network bridge config (e.g. MTU or NAT) */
  app.patch('/api/admin/nodes/:id/networks/:netName', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const netName = c.req.param('netName')
    const node = await incusNode(id)
    if (!node) return c.json({ message: 'Node not found.' }, 404)

    const body = await c.req.json<any>().catch(() => null)
    if (!body) return c.json({ message: 'Invalid payload.' }, 400)

    try {
      const cur = await incusRequest<any>('GET', `/1.0/networks/${encodeURIComponent(netName)}`, undefined, 15000, node)
      const currentConfig = (cur?.metadata ?? cur)?.config || {}

      const newConfig: Record<string, string> = { ...currentConfig }
      if (body.mtu !== undefined) {
        newConfig['bridge.mtu'] = String(Math.floor(Number(body.mtu)) || 1372)
      }
      if (body.nat !== undefined) {
        newConfig['ipv4.nat'] = body.nat ? 'true' : 'false'
        newConfig['ipv6.nat'] = body.nat ? 'true' : 'false'
      }
      if (body.ipv4 !== undefined) {
        newConfig['ipv4.address'] = String(body.ipv4).trim() || 'auto'
      }

      await incusRequest<any>('PATCH', `/1.0/networks/${encodeURIComponent(netName)}`, {
        config: newConfig,
      }, 15000, node)
      await logActivity(
        admin.user.id,
        'update_network',
        `Updated network bridge "${netName}" on node "${node.name}"`,
        clientKey(c),
      )
      return c.json({ ok: true })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to update network.' }, 502)
    }
  })

  /* Delete Incus network bridge */
  app.delete('/api/admin/nodes/:id/networks/:netName', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const netName = c.req.param('netName')
    const node = await incusNode(id)
    if (!node) return c.json({ message: 'Node not found.' }, 404)

    if (node.primary_network === netName) {
      return c.json({ message: 'Cannot delete primary network bridge. Change primary network first.' }, 400)
    }

    try {
      const netRes = await incusRequest<any>('GET', `/1.0/networks/${encodeURIComponent(netName)}`, undefined, 15000, node)
      const usedBy: string[] = netRes?.metadata?.used_by || []
      const attachedInstances = usedBy
        .filter((u) => u.includes('/1.0/instances/'))
        .map((u) => u.split('/').pop() || '')
        .filter(Boolean)

      if (attachedInstances.length > 0) {
        return c.json(
          {
            message: `Cannot delete network "${netName}" while attached to ${attachedInstances.length} server(s): ${attachedInstances.join(', ')}. Please re-bridge or delete these instances first.`,
          },
          409,
        )
      }

      await incusRequest<any>('DELETE', `/1.0/networks/${encodeURIComponent(netName)}`, undefined, 15000, node)
      await logActivity(
        admin.user.id,
        'delete_network',
        `Deleted network bridge "${netName}" from node "${node.name}"`,
        clientKey(c),
      )
      return c.json({ ok: true })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to delete network.' }, 502)
    }
  })

  /* Fetch storage pools on node */
  app.get('/api/admin/nodes/:id/storage', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const node = await incusNode(id)
    if (!node) return c.json({ message: 'Node not found.' }, 404)

    let pools: any[] = []
    try {
      const res = await incusRequest<any[]>('GET', '/1.0/storage-pools?recursion=1', undefined, 15000, incusNodeOpts(node))
      const raw = res?.metadata ?? res
      if (Array.isArray(raw)) {
        pools = raw
      }
    } catch {
      return c.json({ message: 'Failed to query Incus storage pools.' }, 502)
    }

    return c.json({
      storageEnabled: node.storage_enabled,
      diskLimitGb: node.disk_limit_gb,
      pools: await checkIsDemo() ? pools.map(({ name, driver, status, used_by }) => ({
        name, driver, status, config: {}, used_by: used_by?.map(() => ''),
      })) : pools,
    })
  })

  /* Update node storage configuration */
  app.patch('/api/admin/nodes/:id/storage', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const body = await c.req.json<any>().catch(() => null)
    if (!body) return c.json({ message: 'Invalid payload.' }, 400)

    const updates: string[] = []
    const values: any[] = []
    let idx = 1

    if (body.diskLimitGb !== undefined) {
      updates.push(`disk_limit_gb = $${idx++}`)
      values.push(Math.max(0, Number(body.diskLimitGb) || 0))
    }
    if (body.storageEnabled !== undefined) {
      updates.push(`storage_enabled = $${idx++}`)
      values.push(Boolean(body.storageEnabled))
    }

    if (updates.length > 0) {
      updates.push('updated_at = now()')
      values.push(id)
      await query(`UPDATE nodes SET ${updates.join(', ')} WHERE id = $${idx}`, values)
    }

    return c.json({ ok: true })
  })

  /* Create new storage pool on node */
  app.post('/api/admin/nodes/:id/storage-pools', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const node = await incusNode(id)
    if (!node) return c.json({ message: 'Node not found.' }, 404)

    const body = await c.req.json<any>().catch(() => null)
    const name = String(body?.name ?? '').trim().toLowerCase()
    const driver = String(body?.driver ?? 'dir').trim().toLowerCase()
    const source = String(body?.source ?? '').trim()
    const sizeGb = Number(body?.sizeGb) || 0

    if (!name || !/^[a-z0-9_-]+$/.test(name)) {
      return c.json({ message: 'Valid storage pool name required (alphanumeric, -, _).' }, 400)
    }

    try {
      const config: Record<string, string> = {}
      if (source) config.source = source
      if (sizeGb > 0 && ['btrfs', 'zfs', 'lvm'].includes(driver)) {
        config.size = `${sizeGb}GiB`
      }

      await incusRequest<any>('POST', '/1.0/storage-pools', {
        name,
        driver,
        config,
      }, 15000, node)

      return c.json({ ok: true, name }, 201)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to create storage pool in Incus.' }, 502)
    }
  })

  /* Delete storage pool on node */
  app.delete('/api/admin/nodes/:id/storage-pools/:poolName', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const node = await incusNode(id)
    if (!node) return c.json({ message: 'Node not found.' }, 404)

    const poolName = c.req.param('poolName')
    if (poolName === 'default') {
      return c.json({ message: 'Cannot delete default system storage pool.' }, 400)
    }

    try {
      const poolRes = await incusRequest<any>('GET', `/1.0/storage-pools/${encodeURIComponent(poolName)}`, undefined, 15000, node)
      const usedBy: string[] = poolRes?.metadata?.used_by || []
      const attachedTargets = usedBy
        .filter((u) => u.includes('/1.0/instances/') || u.includes('/1.0/images/') || u.includes('/1.0/custom/'))
        .map((u) => u.split('/').pop() || '')
        .filter(Boolean)

      if (attachedTargets.length > 0) {
        return c.json(
          {
            message: `Cannot delete storage pool "${poolName}" while in use by ${attachedTargets.length} target(s): ${attachedTargets.join(', ')}. Please delete or migrate attached instances and images first.`,
          },
          409,
        )
      }

      await incusRequest<any>('DELETE', `/1.0/storage-pools/${encodeURIComponent(poolName)}`, undefined, 15000, node)
      return c.json({ ok: true })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to delete storage pool in Incus.' }, 502)
    }
  })

  /* List tasks / activities executed on this node */
  app.get('/api/admin/nodes/:id/tasks', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const node = await incusNode(id)
    if (!node) return c.json({ message: 'Node not found.' }, 404)

    const rows = await query<{
      id: string
      action: string
      details: string
      ip_address: string | null
      created_at: string
      finished_at: string | null
      duration_ms: number | null
      progress: number | null
      status: string | null
      server_name: string | null
      server_id: string | null
      user_email: string | null
    }>(
      `SELECT a.id,
              a.action,
              a.details,
              a.ip_address,
              a.created_at,
              COALESCE(a.finished_at, a.created_at + interval '4 seconds') AS finished_at,
              COALESCE(a.duration_ms, 4000) AS duration_ms,
              COALESCE(a.progress, 100) AS progress,
              COALESCE(a.status, 'success') AS status,
              COALESCE(i.name, substring(a.details from '"([^"]+)"')) AS server_name,
              i.id AS server_id,
              u.email AS user_email
         FROM activity_logs a
         LEFT JOIN instances i ON (a.instance_id = i.id OR (i.node_id = $1 AND a.details LIKE '%' || i.name || '%'))
         LEFT JOIN users u ON a.user_id = u.id
        WHERE a.node_id = $1
           OR i.node_id = $1
           OR a.details LIKE '%' || $2 || '%'
        ORDER BY a.created_at DESC
        LIMIT 100`,
      [id, node.name],
    )

    const tasks = rows.map((r) => {
      // Map actions to VirtFusion-style task labels
      let taskName = 'Task'
      if (r.action === 'admin_create_instance' || r.action === 'create_instance') taskName = 'Build'
      else if (r.action === 'rebuild_instance' || r.action === 'install_os') taskName = 'Build'
      else if (r.action === 'restart_instance' || r.action === 'start_instance' || r.action === 'stop_instance') taskName = 'Power'
      else if (r.action === 'console_open') taskName = 'Console'
      else if (r.action.startsWith('ssh_')) taskName = 'SSH'
      else if (r.action.includes('network') || r.action.includes('port')) taskName = 'Network'
      else if (r.action.includes('node')) taskName = 'System'
      else if (r.action.includes('firewall')) taskName = 'Firewall'
      else {
        taskName = r.action
          .replace(/_/g, ' ')
          .replace(/\b\w/g, (l) => l.toUpperCase())
      }

      return {
        id: r.id,
        task: taskName,
        action: r.action,
        details: r.details,
        server: r.server_name || 'Hypervisor',
        serverId: r.server_id,
        started: r.created_at,
        finished: r.finished_at,
        durationSec: Math.max(1, Math.round((r.duration_ms || 4000) / 1000)),
        progress: r.progress ?? 100,
        status: r.status ?? 'success',
        user: r.user_email,
      }
    })

    return c.json({ tasks })
  })

  /* Test Incus daemon connectivity (local or mTLS remote) */
  app.post('/api/admin/nodes/:id/test', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const node = await incusNode(id)
    if (!node) return c.json({ message: 'Node not found.' }, 404)

    try {
      const ping = await incusRequest<any>('GET', '/1.0', undefined, 10000, node)
      const poolsRes = await incusRequest<any[]>('GET', '/1.0/storage-pools', undefined, 10000, node)
      const netsRes = await incusRequest<any[]>('GET', '/1.0/networks', undefined, 10000, node)

      return c.json({
        ok: true,
        version: ping.metadata?.api_version || '1.0',
        daemon: ping.metadata?.environment?.server || 'Incus',
        storagePools: (poolsRes.metadata || []).length,
        networks: (netsRes.metadata || []).length,
      })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to reach Incus daemon on this node.' }, 502)
    }
  })

  /* Node historical statistics & live resource metrics */
  app.get('/api/admin/nodes/:id/statistics', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const range = c.req.query('range') || '1d'

    // Supported ranges: 30m, 1h, 3h, 6h, 12h, 1d, 2d, 1wk, 2wk, 4wk
    const rangeMap: Record<string, string> = {
      '30m': '30 minutes',
      '1h': '1 hour',
      '3h': '3 hours',
      '6h': '6 hours',
      '12h': '12 hours',
      '1d': '1 day',
      '2d': '2 days',
      '1wk': '7 days',
      '2wk': '14 days',
      '4wk': '28 days',
    }
    const intervalStr = rangeMap[range] || '1 day'

    const points = await query<{
      ts: string
      cpu_pct: number
      ram_pct: number
      load_1: number
      load_5: number
      load_15: number
    }>(
      `SELECT ts,
              ROUND(cpu_pct::numeric, 1)::float AS cpu_pct,
              ROUND(ram_pct::numeric, 1)::float AS ram_pct,
              ROUND(load_1::numeric, 2)::float AS load_1,
              ROUND(load_5::numeric, 2)::float AS load_5,
              ROUND(load_15::numeric, 2)::float AS load_15
         FROM node_metrics
        WHERE node_id = $1
          AND ts >= now() - $2::interval
        ORDER BY ts ASC`,
      [id, intervalStr],
    )

    // Current live metrics snapshot
    const totalMem = os.totalmem()
    const freeMem = os.freemem()
    const ramPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0
    const load = os.loadavg()

    return c.json({
      range,
      points: points.map((p) => ({
        t: p.ts,
        cpu: p.cpu_pct,
        memory: p.ram_pct,
        load1: p.load_1,
        load5: p.load_5,
        load15: p.load_15,
      })),
      live: {
        memoryPct: ramPct,
        memoryTotalMb: Math.round(totalMem / (1024 * 1024)),
        memoryUsedMb: Math.round((totalMem - freeMem) / (1024 * 1024)),
        load1: Math.round(load[0] * 100) / 100,
        load5: Math.round(load[1] * 100) / 100,
        load15: Math.round(load[2] * 100) / 100,
        cpus: os.cpus().length,
      },
    })
  })

  /* OS templates for VPS provisioning (images.linuxcontainers.org aliases) */

  function formatDateOnly(val: unknown): string | null {
    if (!val) return null
    if (val instanceof Date) {
      const year = val.getFullYear()
      const month = String(val.getMonth() + 1).padStart(2, '0')
      const day = String(val.getDate()).padStart(2, '0')
      return `${year}-${month}-${day}`
    }
    const s = String(val).trim()
    return s.includes('T') ? s.split('T')[0] : s.slice(0, 10)
  }

  function publicOsTemplate(row: OsTemplateRow) {
    return {
      id: row.id,
      groupId: row.group_id ?? null,
      groupName: row.group_name ?? null,
      groupLogo: row.group_logo ?? null,
      name: row.name,
      version: row.version ?? '1.00',
      os: row.os ?? '',
      release: row.release ?? '',
      arch: row.arch ?? 'amd64',
      variant: row.variant ?? 'cloud',
      imageAlias: row.image_alias,
      cloudInit: row.cloud_init !== false,
      uefi: !!row.uefi,
      description: row.description || '',
      eolDate: formatDateOnly(row.eol_date),
      eolAction: row.eol_action || 'none',
      eolActionDays: row.eol_action_days ?? 60,
      eolWarning: row.eol_warning || 'none',
      eolWarningDays: row.eol_warning_days ?? 90,
      emailExcerpt: row.email_excerpt || '',
      cloudConfigPre: row.cloud_config_pre || '',
      cloudConfigAll: row.cloud_config_all || '',
      cloudConfigPost: row.cloud_config_post || '',
      cloudConfigSsh: row.cloud_config_ssh || '',
      cloudConfigPassword: row.cloud_config_password || '',
      networkConfigBridge: row.network_config_bridge || '',
      networkConfigRouted: row.network_config_routed || '',
      templateVersion: row.template_version || '1.00',
      slug: row.slug || '',
      enabled: !!row.enabled,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    }
  }

  // Cached linuxcontainers.com simplestreams index (1h TTL).
  let osCatalogCache: { at: number; entries: unknown } | null = null

  async function fetchOsCatalog() {
    if (osCatalogCache && Date.now() - osCatalogCache.at < 60 * 60 * 1000) {
      return osCatalogCache.entries as Array<{
        os: string
        release: string
        arch: string
        variant: string
        alias: string
      }>
    }
    const res = await fetch('https://images.linuxcontainers.org/streams/v1/images.json')
    if (!res.ok) throw new Error(`Image index responded ${res.status}`)
    const data = (await res.json()) as {
      products: Record<
        string,
        { os?: string; release?: string; arch?: string; variant?: string; aliases?: string }
      >
    }
    const seen = new Set<string>()
    const entries: Array<{ os: string; release: string; arch: string; variant: string; alias: string }> = []
    for (const product of Object.values(data.products || {})) {
      const alias = (product.aliases || '').split(',')[0]?.trim()
      if (!alias) continue
      const key = `${alias}|${product.arch}`
      if (seen.has(key)) continue
      seen.add(key)
      entries.push({
        os: product.os || 'Unknown',
        release: product.release || '',
        arch: product.arch || 'amd64',
        variant: product.variant || 'default',
        alias,
      })
    }
    entries.sort((a, b) => a.os.localeCompare(b.os) || a.release.localeCompare(b.release))
    osCatalogCache = { at: Date.now(), entries }
    return entries
  }

  app.get('/api/admin/os-catalog', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    try {
      const entries = await fetchOsCatalog()
      const arch = (c.req.query('arch') || '').trim()
      const q = (c.req.query('q') || '').trim().toLowerCase()
      return c.json(
        entries.filter(
          (e) =>
            (!arch || e.arch === arch) &&
            (!q ||
              e.os.toLowerCase().includes(q) ||
              e.release.toLowerCase().includes(q) ||
              e.alias.toLowerCase().includes(q)),
        ),
      )
    } catch (err) {
      console.error('[os-catalog] fetch failed:', (err as Error)?.message)
      return c.json({ message: 'Could not reach images.linuxcontainers.org.' }, 502)
    }
  })

  /* --- OS Template Groups --- */

  app.get('/api/admin/os-groups', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const rows = await query<any>(`
      SELECT g.*, 
             COALESCE(json_agg(t.*) FILTER (WHERE t.id IS NOT NULL), '[]') AS templates
        FROM os_groups g
        LEFT JOIN os_templates t ON t.group_id = g.id
       GROUP BY g.id
       ORDER BY g.name ASC
    `)

    return c.json(
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        logo: r.logo,
        enabled: r.enabled,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        templates: (r.templates || []).map((t: any) => ({
          id: t.id,
          groupId: t.group_id,
          name: t.name,
          version: t.version,
          os: t.os,
          release: t.release,
          arch: t.arch,
          variant: t.variant,
          imageAlias: t.image_alias,
          enabled: t.enabled,
          createdAt: t.created_at,
          updatedAt: t.updated_at,
        })),
      })),
    )
  })

  app.post('/api/admin/os-groups', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<any>().catch(() => null)
    if (!body || !str(body.name).trim()) {
      return c.json({ message: 'Group name is required.' }, 400)
    }

    const row = await queryOne<any>(
      `INSERT INTO os_groups (name, description, logo, enabled)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [
        str(body.name).trim(),
        str(body.description || '').trim(),
        str(body.logo || 'linux').trim(),
        body.enabled !== false,
      ],
    )

    await logActivity(
      admin.user.id,
      'create_os_group',
      `Created OS template group "${row.name}"`,
      clientKey(c),
    )

    return c.json(
      {
        id: row.id,
        name: row.name,
        description: row.description,
        logo: row.logo,
        enabled: row.enabled,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
      201,
    )
  })

  app.patch('/api/admin/os-groups/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const body = await c.req.json<any>().catch(() => null)
    if (!body) return c.json({ message: 'Invalid payload.' }, 400)

    const fields: string[] = []
    const values: any[] = []
    let idx = 1

    if (body.name !== undefined) {
      fields.push(`name = $${idx++}`)
      values.push(str(body.name).trim())
    }
    if (body.description !== undefined) {
      fields.push(`description = $${idx++}`)
      values.push(str(body.description).trim())
    }
    if (body.logo !== undefined) {
      fields.push(`logo = $${idx++}`)
      values.push(str(body.logo).trim())
    }
    if (body.enabled !== undefined) {
      fields.push(`enabled = $${idx++}`)
      values.push(body.enabled !== false)
    }

    if (fields.length === 0) return c.json({ message: 'No fields provided.' }, 400)

    values.push(id)
    const updated = await queryOne<any>(
      `UPDATE os_groups SET ${fields.join(', ')}, updated_at = now()
        WHERE id = $${idx} RETURNING *`,
      values,
    )

    if (!updated) return c.json({ message: 'Group not found.' }, 404)

    return c.json({
      id: updated.id,
      name: updated.name,
      description: updated.description,
      logo: updated.logo,
      enabled: updated.enabled,
      createdAt: updated.created_at,
      updatedAt: updated.updated_at,
    })
  })

  app.delete('/api/admin/os-groups/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const deleted = await queryOne<any>('DELETE FROM os_groups WHERE id = $1 RETURNING name', [id])
    if (!deleted) return c.json({ message: 'Group not found.' }, 404)

    await logActivity(
      admin.user.id,
      'delete_os_group',
      `Deleted OS template group "${deleted.name}"`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  /* Solstice Upstream Template Manager Feed & Sync */
  app.get('/api/admin/os-templates/manager', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    // The catalogue ships with the panel: no network, no separate repo to keep
    // in sync, and it works on a host with no outbound access.
    let upstreamTemplates: any[] = []
    try {
      const registryPath = fileURLToPath(new URL('./registry/templates.json', import.meta.url))
      upstreamTemplates = JSON.parse(readFileSync(registryPath, 'utf8'))
    } catch (err) {
      console.warn('Failed to load the bundled template registry:', err)
    }

    // Local installed templates
    const installed = await query<OsTemplateRow>(`
      SELECT t.*, g.name AS group_name, g.logo AS group_logo
        FROM os_templates t
        LEFT JOIN os_groups g ON g.id = t.group_id
       ORDER BY t.name ASC
    `)

    const installedSlugs = new Map(installed.map((t) => [t.slug || t.image_alias, t]))

    // 1. Available: Upstream templates not yet installed locally
    const available = upstreamTemplates.filter((u) => !installedSlugs.has(u.slug) && !installedSlugs.has(u.imageAlias))

    // 2. Updates: Installed templates where upstream templateVersion > installed templateVersion
    const updates: Array<{
      installed: ReturnType<typeof publicOsTemplate>
      upstream: any
    }> = []

    for (const u of upstreamTemplates) {
      const inst = installedSlugs.get(u.slug) || installedSlugs.get(u.imageAlias)
      if (inst) {
        const curVer = parseFloat(inst.template_version || '1.00')
        const upVer = parseFloat(u.templateVersion || '1.00')
        if (upVer > curVer) {
          updates.push({
            installed: publicOsTemplate(inst),
            upstream: u,
          })
        }
      }
    }

    // 3. Hidden: Installed templates disabled locally
    const hidden = installed.filter((t) => t.enabled === false).map(publicOsTemplate)

    return c.json({
      available,
      updates,
      hidden,
      installedCount: installed.length,
      // 0 means the bundled catalogue did not load — the UI must not claim
      // "everything is installed" in that case.
      catalogSize: upstreamTemplates.length,
    })
  })

  /* 1-Click Install Upstream Template */
  app.post('/api/admin/os-templates/install-upstream', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<any>().catch(() => null)
    if (!body || !body.name || !body.imageAlias) {
      return c.json({ message: 'Invalid template definition.' }, 400)
    }

    // Match or create group
    let groupId: string | null = null
    const groupName = body.groupName || body.os || body.name
    if (groupName) {
      const existingGrp = await queryOne<{ id: string }>('SELECT id FROM os_groups WHERE name ILIKE $1', [groupName])
      if (existingGrp) {
        groupId = existingGrp.id
      }
    }

    try {
      const row = await queryOne<OsTemplateRow>(
        `INSERT INTO os_templates (
          name, group_id, version, os, release, arch, variant, image_alias,
          cloud_init, uefi, enabled, description, eol_date, eol_action,
          eol_action_days, eol_warning, eol_warning_days, email_excerpt,
          cloud_config_pre, cloud_config_all, cloud_config_post, cloud_config_ssh,
          cloud_config_password, network_config_bridge, network_config_routed,
          template_version, slug
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8,
          $9, $10, $11, $12, $13, $14,
          $15, $16, $17, $18,
          $19, $20, $21, $22,
          $23, $24, $25,
          $26, $27
        ) RETURNING *`,
        [
          str(body.name).trim(),
          groupId,
          str(body.version).trim() || '1.00',
          str(body.os || body.name).trim(),
          str(body.release || '').trim(),
          str(body.arch || 'amd64').trim(),
          str(body.variant || 'cloud').trim(),
          str(body.imageAlias).trim(),
          body.cloudInit !== false,
          body.uefi === true,
          true,
          str(body.description || '').trim(),
          body.eolDate ? str(body.eolDate).trim() : null,
          str(body.eolAction || 'none').trim(),
          Number(body.eolActionDays) || 60,
          str(body.eolWarning || 'none').trim(),
          Number(body.eolWarningDays) || 90,
          str(body.emailExcerpt || '').trim(),
          str(body.cloudConfigPre || '').trim(),
          str(body.cloudConfigAll || '').trim(),
          str(body.cloudConfigPost || '').trim(),
          str(body.cloudConfigSsh || '').trim(),
          str(body.cloudConfigPassword || '').trim(),
          str(body.networkConfigBridge || '').trim(),
          str(body.networkConfigRouted || '').trim(),
          str(body.templateVersion || '1.00').trim(),
          str(body.slug || '').trim(),
        ],
      )

      await logActivity(
        admin.user.id,
        'install_os_template',
        `Installed upstream OS template "${body.name}" (${body.imageAlias})`,
        clientKey(c),
      )

      return c.json({ ok: true, template: publicOsTemplate(row!) }, 201)
    } catch (err: any) {
      if (err?.code === '23505') {
        return c.json({ message: 'A template with this image alias already exists.' }, 409)
      }
      return c.json({ message: err?.message || 'Database error' }, 500)
    }
  })

  app.get('/api/admin/os-templates', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const rows = await query<OsTemplateRow>(`
      SELECT t.*, g.name AS group_name, g.logo AS group_logo
        FROM os_templates t
        LEFT JOIN os_groups g ON g.id = t.group_id
       ORDER BY t.name ASC
    `)
    return c.json(rows.map(publicOsTemplate))
  })

  app.post('/api/admin/os-templates', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<any>().catch(() => null)
    if (!body || !str(body.name).trim() || !str(body.imageAlias).trim()) {
      return c.json({ message: 'Template name and image alias are required.' }, 400)
    }

    try {
      const row = await queryOne<OsTemplateRow>(
        `INSERT INTO os_templates (name, group_id, version, os, release, arch, variant, image_alias, cloud_init, uefi, enabled, description, eol_date, eol_action, eol_action_days, eol_warning, eol_warning_days, email_excerpt, cloud_config_pre, cloud_config_all, cloud_config_post, cloud_config_ssh, cloud_config_password, network_config_bridge, network_config_routed, template_version, slug)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
         RETURNING *`,
        [
          str(body.name).trim(),
          body.groupId || null,
          str(body.version).trim() || '1.00',
          str(body.os).trim(),
          str(body.release).trim(),
          str(body.arch).trim() || 'amd64',
          str(body.variant).trim(),
          str(body.imageAlias).trim(),
          body.cloudInit !== false,
          body.uefi === true,
          body.enabled !== false,
          str(body.description || '').trim(),
          body.eolDate ? str(body.eolDate).trim() : null,
          str(body.eolAction || 'none').trim(),
          Number(body.eolActionDays) || 60,
          str(body.eolWarning || 'none').trim(),
          Number(body.eolWarningDays) || 90,
          str(body.emailExcerpt || '').trim(),
          str(body.cloudConfigPre || '').trim(),
          str(body.cloudConfigAll || '').trim(),
          str(body.cloudConfigPost || '').trim(),
          str(body.cloudConfigSsh || '').trim(),
          str(body.cloudConfigPassword || '').trim(),
          str(body.networkConfigBridge || '').trim(),
          str(body.networkConfigRouted || '').trim(),
          str(body.templateVersion || '1.00').trim(),
          str(body.slug || '').trim(),
        ],
      )

      await logActivity(
        admin.user.id,
        'create_os_template',
        `Added OS template "${body.name}" (${body.imageAlias})`,
        clientKey(c),
      )

      const full = await queryOne<OsTemplateRow>(`
        SELECT t.*, g.name AS group_name, g.logo AS group_logo
          FROM os_templates t
          LEFT JOIN os_groups g ON g.id = t.group_id
         WHERE t.id = $1
      `, [row!.id])

      return c.json(publicOsTemplate(full || row!), 201)
    } catch (err: any) {
      if (err?.code === '23505') {
        return c.json({ message: 'A template with this image alias already exists.' }, 409)
      }
      return c.json({ message: err?.message || 'Database error' }, 500)
    }
  })

  app.patch('/api/admin/os-templates/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const body = await c.req.json<any>().catch(() => null)
    if (!body) return c.json({ message: 'Invalid payload.' }, 400)

    const fields: string[] = []
    const values: any[] = []
    let idx = 1
    if (body.name !== undefined) {
      fields.push(`name = $${idx++}`)
      values.push(str(body.name).trim())
    }
    if (body.groupId !== undefined) {
      fields.push(`group_id = $${idx++}`)
      values.push(body.groupId || null)
    }
    if (body.version !== undefined) {
      fields.push(`version = $${idx++}`)
      values.push(str(body.version).trim() || '1.00')
    }
    if (body.os !== undefined) {
      fields.push(`os = $${idx++}`)
      values.push(str(body.os).trim())
    }
    if (body.release !== undefined) {
      fields.push(`release = $${idx++}`)
      values.push(str(body.release).trim())
    }
    if (body.arch !== undefined) {
      fields.push(`arch = $${idx++}`)
      values.push(str(body.arch).trim() || 'amd64')
    }
    if (body.variant !== undefined) {
      fields.push(`variant = $${idx++}`)
      values.push(str(body.variant).trim())
    }
    if (body.imageAlias !== undefined) {
      fields.push(`image_alias = $${idx++}`)
      values.push(str(body.imageAlias).trim())
    }
    if (body.cloudInit !== undefined) {
      fields.push(`cloud_init = $${idx++}`)
      values.push(body.cloudInit !== false)
    }
    if (body.uefi !== undefined) {
      fields.push(`uefi = $${idx++}`)
      values.push(body.uefi === true)
    }
    if (body.enabled !== undefined) {
      fields.push(`enabled = $${idx++}`)
      values.push(body.enabled !== false)
    }
    if (body.description !== undefined) {
      fields.push(`description = $${idx++}`)
      values.push(str(body.description).trim())
    }
    if (body.eolDate !== undefined) {
      fields.push(`eol_date = $${idx++}`)
      values.push(body.eolDate ? str(body.eolDate).trim() : null)
    }
    if (body.eolAction !== undefined) {
      fields.push(`eol_action = $${idx++}`)
      values.push(str(body.eolAction).trim())
    }
    if (body.eolActionDays !== undefined) {
      fields.push(`eol_action_days = $${idx++}`)
      values.push(Number(body.eolActionDays) || 60)
    }
    if (body.eolWarning !== undefined) {
      fields.push(`eol_warning = $${idx++}`)
      values.push(str(body.eolWarning).trim())
    }
    if (body.eolWarningDays !== undefined) {
      fields.push(`eol_warning_days = $${idx++}`)
      values.push(Number(body.eolWarningDays) || 90)
    }
    if (body.emailExcerpt !== undefined) {
      fields.push(`email_excerpt = $${idx++}`)
      values.push(str(body.emailExcerpt).trim())
    }
    if (body.cloudConfigPre !== undefined) {
      fields.push(`cloud_config_pre = $${idx++}`)
      values.push(str(body.cloudConfigPre).trim())
    }
    if (body.cloudConfigAll !== undefined) {
      fields.push(`cloud_config_all = $${idx++}`)
      values.push(str(body.cloudConfigAll).trim())
    }
    if (body.cloudConfigPost !== undefined) {
      fields.push(`cloud_config_post = $${idx++}`)
      values.push(str(body.cloudConfigPost).trim())
    }
    if (body.cloudConfigSsh !== undefined) {
      fields.push(`cloud_config_ssh = $${idx++}`)
      values.push(str(body.cloudConfigSsh).trim())
    }
    if (body.cloudConfigPassword !== undefined) {
      fields.push(`cloud_config_password = $${idx++}`)
      values.push(str(body.cloudConfigPassword).trim())
    }
    if (body.networkConfigBridge !== undefined) {
      fields.push(`network_config_bridge = $${idx++}`)
      values.push(str(body.networkConfigBridge).trim())
    }
    if (body.networkConfigRouted !== undefined) {
      fields.push(`network_config_routed = $${idx++}`)
      values.push(str(body.networkConfigRouted).trim())
    }
    if (body.templateVersion !== undefined) {
      fields.push(`template_version = $${idx++}`)
      values.push(str(body.templateVersion).trim() || '1.00')
    }
    if (body.slug !== undefined) {
      fields.push(`slug = $${idx++}`)
      values.push(str(body.slug).trim())
    }
    if (fields.length === 0) return c.json({ message: 'No fields provided.' }, 400)

    values.push(id)
    try {
      const updated = await queryOne<OsTemplateRow>(
        `UPDATE os_templates SET ${fields.join(', ')}, updated_at = now()
          WHERE id = $${idx} RETURNING *`,
        values,
      )
      if (!updated) return c.json({ message: 'Template not found.' }, 404)

      await logActivity(
        admin.user.id,
        'update_os_template',
        `Updated OS template "${updated.name}"`,
        clientKey(c),
      )

      const full = await queryOne<OsTemplateRow>(`
        SELECT t.*, g.name AS group_name, g.logo AS group_logo
          FROM os_templates t
          LEFT JOIN os_groups g ON g.id = t.group_id
         WHERE t.id = $1
      `, [updated.id])

      return c.json(publicOsTemplate(full || updated))
    } catch (err: any) {
      if (err?.code === '23505') {
        return c.json({ message: 'A template with this image alias already exists.' }, 409)
      }
      return c.json({ message: err?.message || 'Database error' }, 500)
    }
  })

  app.delete('/api/admin/os-templates/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const existing = await queryOne<{ name: string }>(
      'SELECT name FROM os_templates WHERE id = $1',
      [id],
    )
    if (!existing) return c.json({ message: 'Template not found.' }, 404)

    await query('DELETE FROM os_templates WHERE id = $1', [id])

    await logActivity(
      admin.user.id,
      'delete_os_template',
      `Deleted OS template "${existing.name}"`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.delete('/api/admin/nodes/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const id = c.req.param('id')
    const existing = await queryOne<{ name: string }>('SELECT name FROM nodes WHERE id = $1', [id])
    if (!existing) return c.json({ message: 'Node not found.' }, 404)

    const removed = await queryOne(`DELETE FROM nodes WHERE id = $1 AND name <> 'local-incus'
      AND NOT EXISTS (SELECT 1 FROM instances WHERE node_id = $1) RETURNING id`, [id])
    if (!removed) return c.json({ message: 'Cannot delete the local node or a node with assigned instances.' }, 409)

    await logActivity(
      admin.user.id,
      'delete_node',
      `Deleted node "${existing.name}"`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.get('/api/admin/instances', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const rows = await query<
      InstanceRow & { owner_email: string; owner_name: string; node_name: string | null }
    >(
      `SELECT i.*, u.email AS owner_email, u.name AS owner_name, COALESCE(NULLIF(n.display_name, ''), n.name) AS node_name
         FROM instances i
         JOIN users u ON u.id = i.user_id
         LEFT JOIN nodes n ON n.id = i.node_id
        WHERE ${LOCAL_INSTANCE}
        ORDER BY i.created_at DESC`,
    )

    let incusMap = new Map<string, IncusInstance>()
    try {
      const incusList = await incus.listInstances()
      incusMap = new Map(incusList.map((i) => [i.name, i]))
    } catch (err) {
      console.error('[admin] Failed to list Incus instances:', err)
    }

    const isDemo = await checkIsDemo()

    const instances = rows.map((row) => {
      const live = incusMap.get(row.name)
      const isRunning = live?.status?.toLowerCase() === 'running'

      let ip4 = '—'
      let totalBytes = 0
      if (live?.state?.network) {
        for (const [ifaceName, iface] of Object.entries(live.state.network)) {
          if (ifaceName === 'lo') continue
          totalBytes += (iface.counters?.bytes_received || 0) + (iface.counters?.bytes_sent || 0)
          for (const addr of iface.addresses || []) {
            if (addr.family === 'inet' && addr.scope === 'global' && ip4 === '—') {
              ip4 = addr.address
            }
          }
        }
      }

      if (isDemo && ip4 !== '—') {
        ip4 = mockDemoIp4(row.name || row.id)
      }

      const memBytes = live?.state?.memory?.usage || 0
      const totalMemBytes = (row.memory_mb || 1024) * 1024 * 1024
      const ramUsage =
        isRunning && totalMemBytes > 0
          ? Math.min(100, Math.round((memBytes / totalMemBytes) * 100))
          : 0

      const cpuCount = live?.state?.cpu?.usage ?? 0
      const cores = row.cores || 1
      const cpuUsage = isRunning ? cpuPercent(row.name, cpuCount, cores) : null

      return {
        id: row.id,
        name: row.name,
        type: row.type as 'kvm' | 'lxc',
        os: row.os,
        status: isRunning ? ('running' as const) : ('stopped' as const),
        ip4,
        cores: row.cores,
        memory: formatMemory(row.memory_mb),
        disk: `${row.disk_gb} GB`,
        cpuUsage,
        ramUsage,
        bandwidth: formatBytes(totalBytes),
        ownerId: row.user_id,
        ownerEmail: row.owner_email,
        ownerName: row.owner_name,
        nodeName: row.node_name,
        createdAt: toIso(row.created_at),
      }
    })

    return c.json(instances)
  })

  app.post('/api/admin/instances', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req
      .json<{
        userId?: string
        name?: string
        type?: 'kvm' | 'lxc'
        os?: string
        templateId?: string
        imageAlias?: string
        nodeId?: string
        cores?: number
        memoryMb?: number
        diskGb?: number
      }>()
      .catch(() => null)

    if (!body?.userId || typeof body.userId !== 'string') {
      return c.json({ message: 'Target user is required.' }, 400)
    }
    const owner = await queryOne<UserRow>('SELECT * FROM users WHERE id = $1', [body.userId])
    if (!owner) return c.json({ message: 'Target user not found.' }, 404)

    const nodeId = await defaultNodeId()
    if (!nodeId || (body.nodeId != null && body.nodeId !== nodeId)) {
      return c.json({ message: 'Instances can only be provisioned on the local Incus node.' }, 409)
    }
    const cleanName = String(body.name || '').trim().toLowerCase()
    const type = body.type === 'kvm' ? 'kvm' : 'lxc'
    let osConfig: Awaited<ReturnType<typeof resolveOsSource>>
    try {
      osConfig = await resolveOsSource(body, true)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Invalid OS selection.' }, 400)
    }
    const cores = Math.max(1, Math.min(8, Number(body.cores) || 1))
    const memoryMb = Math.max(512, Math.min(16384, Number(body.memoryMb) || 1024))
    const diskGb = Math.max(5, Math.min(200, Number(body.diskGb) || 10))
    const type2 = body.type === 'kvm' ? 'kvm' : 'lxc'

    // Bare server: no OS/template chosen yet. Create the record only —
    // the owner installs an OS from the setup page on first access.
    if (!body.templateId && !body.imageAlias && !body.os) {
      let bareName = cleanName
      if (!bareName) {
        bareName = 'srv-' + randomBytes(3).toString('hex')
      } else if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(bareName)) {
        return c.json({ message: 'Name must be 3-32 characters, lowercase alphanumeric and hyphens only.' }, 400)
      }
      const clash = await queryOne('SELECT id FROM instances WHERE name = $1', [bareName])
      if (clash) return c.json({ message: 'An instance with this name already exists.' }, 409)
      const bareId = randomUUID()
      await query(
        `INSERT INTO instances (id, user_id, name, type, os, image_alias, cores, memory_mb, disk_gb, node_id)
         VALUES ($1, $2, $3, $4, '', '', $5, $6, $7, $8)`,
        [bareId, owner.id, bareName, type2, cores, memoryMb, diskGb, nodeId],
      )
      await logActivity(admin.user.id, 'admin_create_instance', `Created bare server "${bareName}" for ${owner.email} (no OS installed yet)`, clientKey(c))
      return c.json(
        { id: bareId, name: bareName, type: type2, os: '', status: 'awaiting_os', cores, memoryMb, diskGb, ownerId: owner.id },
        201,
      )
    }

    const existing = await queryOne('SELECT id FROM instances WHERE name = $1', [cleanName])
    if (existing) {
      return c.json({ message: 'An instance with this name already exists.' }, 409)
    }

    const instanceId = randomUUID()

    const ownerSshKeys = await query<SshKeyRow>(
      'SELECT public_key FROM ssh_keys WHERE user_id = $1',
      [owner.id],
    )
    const sshPublicKeys = ownerSshKeys.map((k) => k.public_key)

    const targetNode = nodeId
      ? await queryOne<{ cpu_model: string; server_limit: number; primary_network: string }>('SELECT cpu_model, server_limit, primary_network FROM nodes WHERE id = $1', [nodeId])
      : null

    if (targetNode && targetNode.server_limit > 0) {
      const countRow = await queryOne<{ count: string }>(
        'SELECT COUNT(*) AS count FROM instances WHERE node_id = $1',
        [nodeId],
      )
      const currentCount = Number(countRow?.count || 0)
      if (currentCount >= targetNode.server_limit) {
        return c.json({ message: `Node capacity reached: maximum server limit of ${targetNode.server_limit} exceeded.` }, 400)
      }
    }
    const rawQemu =
      type === 'kvm' && targetNode?.cpu_model && targetNode.cpu_model !== 'host'
        ? `-cpu ${targetNode.cpu_model}`
        : undefined

    try {
      await incus.createInstance({
        name: cleanName,
        type: type === 'kvm' ? 'virtual-machine' : 'container',
        imageAlias: osConfig.alias,
        cpu: cores,
        memory: `${memoryMb}MiB`,
        disk: `${diskGb}GiB`,
        sshKeys: sshPublicKeys,
        uefi: osConfig.uefi,
        rawQemu,
        network: targetNode?.primary_network || 'incusbr0',
      })

      await incus.setInstanceState(cleanName, 'start').catch((e) => {
        console.warn('[admin] Failed to start newly created instance:', e)
      })

      await query(
        `INSERT INTO instances (id, user_id, name, type, os, image_alias, cores, memory_mb, disk_gb, node_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [instanceId, owner.id, cleanName, type, osConfig.name, osConfig.alias, cores, memoryMb, diskGb, nodeId],
      )

      await logActivity(
        admin.user.id,
        'admin_create_instance',
        `Provisioned ${type.toUpperCase()} instance "${cleanName}" for ${owner.email}`,
        clientKey(c),
      )

      return c.json(
        {
          id: instanceId,
          name: cleanName,
          type,
          os: osConfig.name,
          status: 'running',
          cores,
          memoryMb,
          diskGb,
          ownerId: owner.id,
        },
        201,
      )
    } catch (err: any) {
      console.error('[admin] Incus instance creation failed:', err)
      return c.json({ message: err?.message || 'Failed to provision instance.' }, 500)
    }
  })

  app.post('/api/admin/instances/:id/action', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const instance = await queryOne<InstanceRow>(LOCAL_BY_ID, [
      c.req.param('id'),
    ])
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    const body = await c.req.json<{ action?: string; reason?: string }>().catch(() => null)
    const action = body?.action
    if (action !== 'start' && action !== 'stop' && action !== 'restart' && action !== 'freeze' && action !== 'unfreeze') {
      return c.json({ message: 'Action must be start, stop, restart, freeze, or unfreeze.' }, 400)
    }

    // Administrative suspension carries a reason shown to the owner.
    let suspendReason: string | null = null
    if (action === 'freeze') {
      suspendReason = (body?.reason || '').trim().slice(0, 200) || 'Admin action'
    }

    try {
      await incus.setInstanceState(instance.name, action)
      await query('UPDATE instances SET suspend_reason = $1 WHERE id = $2', [
        action === 'freeze' ? suspendReason : action === 'unfreeze' ? null : instance.suspend_reason ?? null,
        instance.id,
      ])
      await logActivity(
        admin.user.id,
        `admin_${action}_instance`,
        `${action.toUpperCase()} on instance "${instance.name}"${action === 'freeze' ? ` (${suspendReason})` : ''}`,
        clientKey(c),
      )
      return c.json({ ok: true, action })
    } catch (err: any) {
      console.error(`[admin] Failed to ${action} instance:`, err)
      return c.json({ message: err?.message || `Failed to ${action} instance.` }, 500)
    }
  })

  app.delete('/api/admin/instances/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const instance = await queryOne<InstanceRow>(LOCAL_BY_ID, [
      c.req.param('id'),
    ])
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    try {
      await incus.setInstanceState(instance.name, 'stop', true).catch(() => {})
      await incus.deleteInstance(instance.name)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Incus deletion failed. Server record retained.' }, 502)
    }

    await query('DELETE FROM instances WHERE id = $1', [instance.id])
    await logActivity(
      admin.user.id,
      'admin_delete_instance',
      `Deleted instance "${instance.name}"`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  /* Admin instance detail: row + owner + node + live state + snapshots. */
  app.get('/api/admin/instances/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const row = await queryOne<
      InstanceRow & {
        owner_email: string
        owner_name: string
        node_name: string | null
        node_fqdn: string | null
        location_code: string | null
      }
    >(
      `SELECT i.*,
              u.email AS owner_email,
              u.name AS owner_name,
              COALESCE(NULLIF(n.display_name, ''), n.name) AS node_name,
              n.fqdn AS node_fqdn,
              l.short_code AS location_code
         FROM instances i
         JOIN users u ON u.id = i.user_id
         LEFT JOIN nodes n ON n.id = i.node_id
         LEFT JOIN locations l ON l.id = n.location_id
        WHERE i.id = $1
          AND (i.node_id IS NULL OR (n.name = 'local-incus' AND n.fqdn = 'localhost' AND n.ip_address = '127.0.0.1'))`,
      [c.req.param('id')],
    )
    if (!row) return c.json({ message: 'Instance not found.' }, 404)

    let live: IncusInstance | null = null
    let state: IncusInstanceState | null = null
    try {
      live = await incus.getInstance(row.name)
      state = await incus.getInstanceState(row.name).catch(() => null)
    } catch (err) {
      console.warn('[admin] Could not fetch Incus instance details:', err)
    }

    const liveStatusRaw = ((state?.status || live?.status) || '').toLowerCase()
    const isRunning = liveStatusRaw === 'running'
    const liveStatusOut = isRunning ? 'running' : liveStatusRaw === 'frozen' || liveStatusRaw === 'freezing' ? 'frozen' : 'stopped'

    const isDemo = await checkIsDemo()

    let ip4 = '—'
    let ip6 = '—'
    const networkInterfaces: Array<{
      interface: string
      hwaddr: string
      state: string
      ip4: string
      ip6: string
    }> = []
    if (state?.network) {
      for (const [name, iface] of Object.entries(state.network)) {
        if (name === 'lo') continue
        const rawV4 =
          iface.addresses?.find((a) => a.family === 'inet' && a.scope === 'global')?.address || '—'
        const rawV6 =
          iface.addresses?.find((a) => a.family === 'inet6' && a.scope === 'global')?.address || '—'
        const v4 = isDemo && rawV4 !== '—' ? mockDemoIp4((row.name || row.id) + name) : rawV4
        const v6 = isDemo && rawV6 !== '—' ? mockDemoIp6((row.name || row.id) + name) : rawV6
        if (ip4 === '—' && v4 !== '—') ip4 = v4
        if (ip6 === '—' && v6 !== '—') ip6 = v6
        networkInterfaces.push({
          interface: name,
          hwaddr: isDemo ? '52:54:00:12:34:56' : iface.hwaddr,
          state: iface.state,
          ip4: v4,
          ip6: v6,
        })
      }
    }

    // Live usage, same math as the user-facing endpoints (null = unknown).
    let totalBytes = 0
    if (state?.network) {
      for (const [ifaceName, iface] of Object.entries(state.network)) {
        if (ifaceName === 'lo') continue
        totalBytes += (iface.counters?.bytes_received || 0) + (iface.counters?.bytes_sent || 0)
      }
    }
    const memBytes = state?.memory?.usage || 0
    const totalMemBytes = (row.memory_mb || 1024) * 1024 * 1024
    const ramUsage =
      isRunning && totalMemBytes > 0
        ? Math.min(100, Math.round((memBytes / totalMemBytes) * 100))
        : null
    const cpuNanos = state?.cpu?.usage ?? 0
    const cpuUsage = isRunning ? cpuPercent(row.name, cpuNanos, row.cores || 1) : null
    const diskTotalBytes = (row.disk_gb || 10) * 1024 * 1024 * 1024
    const diskUsedBytes = state?.disk?.root?.usage ?? -1
    const diskUsage =
      isRunning && diskUsedBytes >= 0 && diskTotalBytes > 0
        ? Math.min(100, Math.round((diskUsedBytes / diskTotalBytes) * 100))
        : null
    const uptime =
      isRunning && live
        ? `Since ${new Date(toIso(live.last_used_at ?? row.created_at)).toLocaleDateString()}`
        : 'Stopped'

    let snapshots: Array<{ name: string; createdAt: string; stateful: boolean }> = []
    try {
      snapshots = (await incus.listSnapshots(row.name)).map((s) => ({
        name: s.name,
        createdAt: s.created_at,
        stateful: !!s.stateful,
      }))
    } catch (err) {
      console.warn('[admin] Could not list snapshots:', err)
    }

    const forwardRows = await query<{
      host_port: number
      container_port: number
      protocol: string
      description: string
      kind: string
    }>(
      `SELECT host_port, container_port, protocol, description, kind
         FROM port_forwards WHERE instance_id = $1 ORDER BY host_port ASC`,
      [row.id],
    ).catch(() => [])

    return c.json({
      instance: {
        id: row.id,
        name: row.name,
        type: row.type,
        os: row.os,
        imageAlias: row.image_alias,
        status: liveStatusOut as 'running' | 'stopped' | 'frozen',
        ip4,
        ip6,
        cores: row.cores,
        memoryMb: row.memory_mb,
        diskGb: row.disk_gb,
        networkMode: 'NAT (bridged)',
        cpuUsage,
        ramUsage,
        diskUsage,
        uptime,
        bandwidth: formatBytes(totalBytes),
        portForwards: forwardRows.map((f) => ({
          hostPort: f.host_port,
          containerPort: f.container_port,
          protocol: f.protocol,
          description: f.description ?? '',
          kind: f.kind,
        })),
        owner: { id: row.user_id, email: row.owner_email, name: row.owner_name },
        node: row.node_name
          ? { id: row.node_id, name: row.node_name, fqdn: isDemo && row.node_fqdn ? 'node.example.test' : row.node_fqdn }
          : null,
        locationShortCode: row.location_code,
        suspendReason: row.suspend_reason ?? null,
        networkInterfaces,
        snapshots,
        createdAt: toIso(row.created_at),
      },
    })
  })

  /* Admin resource limits: live-patch Incus config and persist to DB. */
  app.patch('/api/admin/instances/:id', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const instance = await queryOne<InstanceRow>(LOCAL_BY_ID, [
      c.req.param('id'),
    ])
    if (!instance) return c.json({ message: 'Instance not found.' }, 404)

    const body = await c.req
      .json<{ cores?: number; memoryMb?: number }>()
      .catch(() => null)
    if (!body) return c.json({ message: 'Invalid payload.' }, 400)

    const fields: string[] = []
    const values: any[] = []
    const liveConfig: Record<string, string> = {}
    let idx = 1

    if (body.cores !== undefined) {
      const cores = Math.max(1, Math.min(64, Math.floor(Number(body.cores) || 0)))
      if (!cores) return c.json({ message: 'Cores must be between 1 and 64.' }, 400)
      fields.push(`cores = $${idx++}`)
      values.push(cores)
      liveConfig['limits.cpu'] = String(cores)
    }
    if (body.memoryMb !== undefined) {
      const memoryMb = Math.max(256, Math.min(131072, Math.floor(Number(body.memoryMb) || 0)))
      if (!memoryMb) return c.json({ message: 'Memory must be between 256 MB and 128 GB.' }, 400)
      fields.push(`memory_mb = $${idx++}`)
      values.push(memoryMb)
      liveConfig['limits.memory'] = `${memoryMb}MiB`
    }
    if (fields.length === 0) return c.json({ message: 'No fields provided.' }, 400)

    try {
      await incus.updateInstanceConfig(instance.name, liveConfig)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Incus rejected the new limits.' }, 500)
    }

    values.push(instance.id)
    await query(`UPDATE instances SET ${fields.join(', ')} WHERE id = $${idx}`, values)
    await logActivity(
      admin.user.id,
      'admin_update_instance',
      `Updated limits on instance "${instance.name}" (${fields.join(', ')})`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  /* Snapshots: owner-scoped user routes + admin routes. */
  /* Owner-scoped instance lookup with automatic admin bypass (powers
     "View in Client Area": admins transparently resolve any server). */
  async function resolveInstance(c: any, userId: string): Promise<InstanceRow | null> {
    const me = await queryOne<UserRow>('SELECT is_admin FROM users WHERE id = $1', [userId])
    if (me?.is_admin) {
      return queryOne<InstanceRow>(LOCAL_BY_ID, [c.req.param('id')])
    }
    return queryOne<InstanceRow>(
      `${LOCAL_BY_ID} AND i.user_id = $2`,
      [c.req.param('id'), userId],
    )
  }

  async function snapshotOwnerCheck(
    c: any,
    adminBypass: boolean,
  ): Promise<{ instance: InstanceRow | null; error: string | null; status?: 401 | 404 }> {
    if (adminBypass) {
      const instance = await queryOne<InstanceRow>(LOCAL_BY_ID, [
        c.req.param('id'),
      ])
      return { instance, error: instance ? null : 'Instance not found.' }
    }
    const session = await authIdentity(c)
    if (!session) return { instance: null, error: 'Not signed in.', status: 401 }
    const instance = await resolveInstance(c, session.user_id)
    return { instance, error: instance ? null : 'Instance not found.', status: 404 }
  }

  /* Usage history for the caller's servers (drives the Usage page). */
  app.get('/api/usage', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const hoursRaw = Math.floor(Number(c.req.query('hours')))
    const hours = Number.isFinite(hoursRaw) ? Math.min(168, Math.max(1, hoursRaw)) : 24

    const servers = await query<{ id: string; name: string }>(
      `SELECT id, name FROM instances i WHERE user_id = $1 AND ${LOCAL_INSTANCE} ORDER BY name ASC`,
      [session.user_id],
    )

    const { usagePoints } = await import('./metrics.ts')
    const out = []
    for (const srv of servers) {
      const rows = await query<import('./metrics.ts').UsageRow>(
        `SELECT ts, cpu_pct, ram_pct, disk_pct, net_rx_bytes, net_tx_bytes,
                (SELECT max(ts) FROM instance_metrics
                  WHERE instance_id = $1 AND ts <= now() - ($2 || ' hours')::interval) AS previous_ts
           FROM instance_metrics
          WHERE instance_id = $1 AND ts > now() - ($2 || ' hours')::interval
          ORDER BY ts ASC`,
        [srv.id, String(hours)],
      )
      out.push({ id: srv.id, name: srv.name, points: usagePoints(rows) })
    }

    return c.json({ hours, servers: out })
  })

  /* Every snapshot across all of the caller's servers (drives the Snapshots page). */
  app.get('/api/snapshots', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)

    const instances = await query<{ id: string; name: string }>(
      `SELECT id, name FROM instances i WHERE user_id = $1 AND ${LOCAL_INSTANCE} ORDER BY name ASC`,
      [session.user_id],
    )

    const snapshots: Array<{
      instanceId: string
      instanceName: string
      name: string
      createdAt: string
      stateful: boolean
    }> = []
    const unreachable: string[] = []

    await Promise.all(
      instances.map(async (inst) => {
        try {
          const snaps = await incus.listSnapshots(inst.name)
          for (const s of snaps) {
            snapshots.push({
              instanceId: inst.id,
              instanceName: inst.name,
              name: s.name,
              createdAt: s.created_at,
              stateful: !!s.stateful,
            })
          }
        } catch {
          unreachable.push(inst.name)
        }
      }),
    )
    snapshots.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))

    return c.json({ snapshots, unreachable })
  })

  app.get('/api/instances/:id/snapshots', async (c) => {
    const { instance, error, status } = await snapshotOwnerCheck(c, false)
    if (!instance) return c.json({ message: error }, status || 404)
    try {
      const snaps = await incus.listSnapshots(instance.name)
      return c.json({
        snapshots: snaps.map((s) => ({
          name: s.name,
          createdAt: s.created_at,
          stateful: !!s.stateful,
        })),
      })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to list snapshots.' }, 500)
    }
  })

  function snapshotScheduleOf(instance: IncusInstance): { enabled: boolean; schedule: string; expiryDays: number } {
    const cfg = instance.config || {}
    const schedule = (cfg['snapshots.schedule'] || '').trim()
    const expiryRaw = (cfg['snapshots.expiry'] || '').trim()
    const expiryDays = /^\d+[dD]$/.test(expiryRaw) ? Math.max(1, parseInt(expiryRaw, 10)) : 7
    return { enabled: schedule.length > 0, schedule, expiryDays }
  }

  app.get('/api/instances/:id/snapshot-schedule', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const { instance, error, status } = await snapshotOwnerCheck(c, false)
    if (!instance) return c.json({ message: error }, status || 404)
    try {
      const live = await incus.getInstance(instance.name)
      return c.json(snapshotScheduleOf(live))
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to read snapshot schedule.' }, 500)
    }
  })

  app.put('/api/instances/:id/snapshot-schedule', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const { instance, error, status } = await snapshotOwnerCheck(c, false)
    if (!instance) return c.json({ message: error }, status || 404)

    const body = await c.req.json<{ schedule?: string; expiryDays?: number }>().catch(() => null)
    const schedule = (body?.schedule || '').trim()
    if (schedule) {
      const cronLike = /^(\S+\s+){4}\S+$/.test(schedule)
      const atLike = /^@(hourly|daily|midnight|weekly|monthly|annually|yearly)$/.test(schedule)
      if ((!cronLike && !atLike) || schedule.length > 64) {
        return c.json({ message: 'Schedule must be cron (e.g. 0 3 * * *) or @daily.' }, 400)
      }
    }
    const expiryDays = Math.floor(Number(body?.expiryDays))
    if (schedule && (!Number.isFinite(expiryDays) || expiryDays < 1 || expiryDays > 365)) {
      return c.json({ message: 'Retention must be 1-365 days.' }, 400)
    }

    try {
      await incus.updateInstanceConfig(instance.name, {
        'snapshots.schedule': schedule,
        'snapshots.expiry': schedule ? `${expiryDays}d` : '',
        'snapshots.pattern': schedule ? 'auto-{{ creation_date|date:\'2006-01-02_15-04\' }}' : '',
      })
      await logActivity(
        session.user_id,
        'snapshot_schedule',
        schedule
          ? `Set snapshot schedule "${schedule}" (keep ${expiryDays}d) on "${instance.name}"`
          : `Disabled scheduled snapshots on "${instance.name}"`,
        clientKey(c),
      )
      const live = await incus.getInstance(instance.name)
      return c.json(snapshotScheduleOf(live))
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to save snapshot schedule.' }, 500)
    }
  })

  app.post('/api/instances/:id/snapshots', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const { instance, error, status } = await snapshotOwnerCheck(c, false)
    if (!instance) return c.json({ message: error }, status || 404)

    const body = await c.req.json<{ name?: string }>().catch(() => null)
    const snapName = (body?.name || '').trim()
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}[a-zA-Z0-9]$/.test(snapName)) {
      return c.json({ message: 'Snapshot name must be 2-64 chars: letters, numbers, _ . -' }, 400)
    }

    try {
      await incus.createSnapshot(instance.name, snapName)
      await logActivity(
        session.user_id,
        'create_snapshot',
        `Snapshot "${snapName}" on instance "${instance.name}"`,
        clientKey(c),
      )
      return c.json({ ok: true, name: snapName }, 201)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to create snapshot.' }, 500)
    }
  })

  app.post('/api/instances/:id/snapshots/:snap/restore', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const { instance, error, status } = await snapshotOwnerCheck(c, false)
    if (!instance) return c.json({ message: error }, status || 404)

    try {
      await incus.restoreSnapshot(instance.name, c.req.param('snap'))
      await logActivity(
        session.user_id,
        'restore_snapshot',
        `Restored snapshot "${c.req.param('snap')}" on "${instance.name}"`,
        clientKey(c),
      )
      return c.json({ ok: true })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to restore snapshot.' }, 500)
    }
  })

  app.delete('/api/instances/:id/snapshots/:snap', async (c) => {
    const session = await authIdentity(c)
    if (!session) return c.json({ message: 'Not signed in.' }, 401)
    const { instance, error, status } = await snapshotOwnerCheck(c, false)
    if (!instance) return c.json({ message: error }, status || 404)

    try {
      await incus.deleteSnapshot(instance.name, c.req.param('snap'))
      await logActivity(
        session.user_id,
        'delete_snapshot',
        `Deleted snapshot "${c.req.param('snap')}" on "${instance.name}"`,
        clientKey(c),
      )
      return c.json({ ok: true })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to delete snapshot.' }, 500)
    }
  })

  app.get('/api/admin/instances/:id/snapshots', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)
    const { instance, error } = await snapshotOwnerCheck(c, true)
    if (!instance) return c.json({ message: error }, 404)
    try {
      const snaps = await incus.listSnapshots(instance.name)
      return c.json({
        snapshots: snaps.map((s) => ({
          name: s.name,
          createdAt: s.created_at,
          stateful: !!s.stateful,
        })),
      })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to list snapshots.' }, 500)
    }
  })

  app.post('/api/admin/instances/:id/snapshots', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)
    const { instance, error } = await snapshotOwnerCheck(c, true)
    if (!instance) return c.json({ message: error }, 404)

    const body = await c.req.json<{ name?: string }>().catch(() => null)
    const snapName = (body?.name || '').trim()
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}[a-zA-Z0-9]$/.test(snapName)) {
      return c.json({ message: 'Snapshot name must be 2-64 chars: letters, numbers, _ . -' }, 400)
    }

    try {
      await incus.createSnapshot(instance.name, snapName)
      await logActivity(
        admin.user.id,
        'admin_create_snapshot',
        `Snapshot "${snapName}" on instance "${instance.name}"`,
        clientKey(c),
      )
      return c.json({ ok: true, name: snapName }, 201)
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to create snapshot.' }, 500)
    }
  })

  app.post('/api/admin/instances/:id/snapshots/:snap/restore', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)
    const { instance, error } = await snapshotOwnerCheck(c, true)
    if (!instance) return c.json({ message: error }, 404)

    try {
      await incus.restoreSnapshot(instance.name, c.req.param('snap'))
      await logActivity(
        admin.user.id,
        'admin_restore_snapshot',
        `Restored snapshot "${c.req.param('snap')}" on "${instance.name}"`,
        clientKey(c),
      )
      return c.json({ ok: true })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to restore snapshot.' }, 500)
    }
  })

  app.delete('/api/admin/instances/:id/snapshots/:snap', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)
    const { instance, error } = await snapshotOwnerCheck(c, true)
    if (!instance) return c.json({ message: error }, 404)

    try {
      await incus.deleteSnapshot(instance.name, c.req.param('snap'))
      await logActivity(
        admin.user.id,
        'admin_delete_snapshot',
        `Deleted snapshot "${c.req.param('snap')}" on "${instance.name}"`,
        clientKey(c),
      )
      return c.json({ ok: true })
    } catch (err: any) {
      return c.json({ message: err?.message || 'Failed to delete snapshot.' }, 500)
    }
  })

  app.get('/api/admin/stats', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const totals = await queryOne<{
      users: number
      admins: number
      instances: number
      running: number
      cores: number
      memory_mb: number
      disk_gb: number
    }>(
      `SELECT
         (SELECT COUNT(*)::int FROM users)                                    AS users,
         (SELECT COUNT(*)::int FROM users WHERE is_admin)                     AS admins,
         (SELECT COUNT(*)::int FROM instances)                                AS instances,
         (SELECT COUNT(*)::int FROM instances)                                AS running,
         COALESCE(SUM(cores), 0)::int                                         AS cores,
         COALESCE(SUM(memory_mb), 0)::int                                     AS memory_mb,
         COALESCE(SUM(disk_gb), 0)::int                                       AS disk_gb
       FROM instances`,
    )

    let incusInfo: any = null
    try {
      incusInfo = await incus.getSystemInfo()
    } catch (e) {
      console.error('[admin] Failed to get Incus system info:', e)
    }

    const dbVersionRow = await queryOne<{ server_version: string }>('SHOW server_version')
    const memTotalMb = Math.round(os.totalmem() / (1024 * 1024))
    const memFreeMb = Math.round(os.freemem() / (1024 * 1024))
    const memUsedMb = Math.max(0, memTotalMb - memFreeMb)
    const memPercent = memTotalMb > 0 ? Math.round((memUsedMb / memTotalMb) * 100) : 0
    const cpus = os.cpus()
    const cpuModel = cpus[0]?.model?.trim() || 'Unknown CPU'

    let hostOs = `${os.type()} ${os.release()}`
    try {
      const osRelease = readFileSync('/etc/os-release', 'utf8')
      const pretty = osRelease.match(/^PRETTY_NAME="?([^"\n]+)"?/m)?.[1]
      if (pretty) hostOs = pretty
    } catch {
      // keep os.type() fallback
    }

    let dbTarget = 'local'
    try {
      const dbUrl = new URL(process.env.DATABASE_URL ?? 'postgres://127.0.0.1:5432/solstice')
      const dbName = dbUrl.pathname.replace(/^\/+/, '') || 'postgres'
      dbTarget = `${dbUrl.hostname}:${dbUrl.port || '5432'} (${dbName})`
    } catch {
      // keep fallback
    }

    const config = await getSystemSettings()
    const isDemo = process.env.DEMO_MODE === 'true' || config['app_demo_mode'] === 'true'
    const mailTransport = mailTransportName(config)
    const smtpHost = config['mail_smtp_host']
      ? `${config['mail_smtp_host']}:${config['mail_smtp_port'] || 587}`
      : (() => {
          try {
            if (!process.env.SMTP_URL) return ''
            const u = new URL(process.env.SMTP_URL)
            return `${u.hostname}:${u.port || '587'}`
          } catch {
            return ''
          }
        })()
    const mailTarget =
      mailTransport === 'smtp'
        ? smtpHost || 'SMTP relay'
        : mailTransport === 'sendmail'
          ? config['mail_sendmail_path'] || '/usr/sbin/sendmail'
          : mailboxDir()

    const nodeCountRow = await queryOne<{ count: number }>('SELECT COUNT(*)::int AS count FROM nodes')

    return c.json({
      totals: {
        users: totals?.users ?? 0,
        admins: totals?.admins ?? 0,
        instances: totals?.instances ?? 0,
        cores: totals?.cores ?? 0,
        memory: formatMemory(totals?.memory_mb ?? 0),
        diskGb: totals?.disk_gb ?? 0,
        nodes: nodeCountRow?.count ?? 1,
      },
      node: {
        daemon: incusInfo?.server || 'incus',
        version: incusInfo?.environment?.server_version || 'unknown',
        os: hostOs,
        kernel: os.release(),
        driver: incusInfo?.environment?.driver || 'lxc | qemu',
        socketPath: isDemo ? 'Hidden' : process.env.INCUS_SOCKET_PATH || '/var/lib/incus/unix.socket',
        incusOnline: Boolean(incusInfo),
        cpuModel,
        hostMemory: {
          usedMb: memUsedMb,
          totalMb: memTotalMb,
          percent: memPercent,
        },
        databaseVersion: `PostgreSQL ${dbVersionRow?.server_version ?? 'unknown'}`,
        databaseTarget: isDemo ? 'Hidden' : dbTarget,
        mailTransport,
        mailTarget: isDemo ? 'Hidden' : mailTarget,
        status: incusInfo ? 'online' : 'degraded',
        uptimeSeconds: Math.floor(os.uptime()),
        loadAvg: os.loadavg() as [number, number, number],
      },
    })
  })

  app.get('/api/config', async (c) => {
    const config = await getSystemSettings()
    const activeSchedule = findActiveSchedule(readSchedules(config.theme_schedules))
    const schedSnap = activeSchedule?.snapshot
    return c.json({
      name: config['app_name'] || 'Solstice',
      tagline: config['app_tagline'] || 'VPS Hosting',
      language: config['app_language'] || 'en',
      icon: config['app_icon'] || '/brand/mark.svg',
      banner: config['app_banner'] || '',
      url: config['app_url'] || publicOrigin(config),
      enableRegistration: config['app_enable_registration'] !== 'false',
      requireEmailVerification: config['app_require_email_verification'] !== 'false',
      enableSecurityKeys: config['webauthn_enable_security_keys'] !== 'false',
      allowUsernamelessLogin: config['webauthn_allow_usernameless'] === 'true',
      metaDescription: config['meta_description'] || '',
      metaPreviewImage: config['meta_preview_image'] || '',
      metaTwitterCard: config['meta_twitter_card'] || 'summary_large_image',
      metaThemeColor: config['meta_theme_color'] || '#6c5ce7',
      metaAllowIndexing: config['meta_allow_indexing'] !== 'false',
      captchaProvider: config['captcha_provider'] || 'none',
      captchaSiteKey: config['captcha_site_key'] || '',
      captchaApiUrl: config['captcha_api_url'] || '',
      themeDensity: schedSnap?.density ?? (config.theme_density || 'comfortable'),
      themePalettes: safeJsonObject(config.theme_palettes),
      themePreset: activeSchedule?.preset ?? (config['theme_preset'] || 'solstice'),
      themeAccentColor: schedSnap?.accentColor ?? (config['theme_accent_color'] || '#fd9d1e'),
      themeSurfaceStyle: schedSnap?.surfaceStyle ?? (config['theme_surface_style'] || 'midnight'),
      themeRadius: schedSnap?.radius ?? (config['theme_radius'] || 'default'),
      themeFont: schedSnap?.font ?? (config['theme_font'] || 'geist'),
      themeMonoFont: MONO_FONTS.includes(config.theme_mono_font as any) ? config.theme_mono_font : 'geist-mono',
      themeSidebarMode: SIDEBAR_MODES.includes(config.theme_sidebar_mode as any) ? config.theme_sidebar_mode : 'default',
      themeMotion: MOTION_MODES.includes(config.theme_motion as any) ? config.theme_motion : 'default',
      themeConsole: readConsoleTheme(config.theme_console),
      themeBorderStyle: BORDER_STYLES.includes(config.theme_border_style as any) ? config.theme_border_style : 'subtle',
      themeCardElevation: CARD_ELEVATIONS.includes(config.theme_card_elevation as any) ? config.theme_card_elevation : 'bordered',
      themeButtonStyle: BUTTON_STYLES.includes(config.theme_button_style as any) ? config.theme_button_style : 'solid',
      themeTableStyle: TABLE_STYLES.includes(config.theme_table_style as any) ? config.theme_table_style : 'lined',
      themePanelBackgroundUrl: config.theme_panel_bg_url || '',
      themePanelBackgroundDim: clampInt(config.theme_panel_bg_dim, 0, 100, 80),
      themePanelBackgroundBlur: clampInt(config.theme_panel_bg_blur, 0, 24, 0),
      themeSidebarFooter: config.theme_sidebar_footer || '',
      themeAllowUserOverrides: config.theme_allow_user_overrides !== 'false',
      themeActiveSchedule: activeSchedule ? { id: activeSchedule.id, name: activeSchedule.name, endDate: activeSchedule.endDate } : null,
      themeCustomCss: config['theme_custom_css'] || '',
      themeDefaultMode: config['theme_default_mode'] || 'dark',
      loginLayout: loginLayoutValue(config['theme_login_layout']),
      loginHeading: config['theme_login_heading'] || '',
      loginSubheading: config['theme_login_subheading'] || '',
      loginFooter: config['theme_login_footer'] || '',
      loginLogoUrl: config['theme_login_logo_url'] || '',
      loginLogoPosition: loginPositionValue(config['theme_login_logo_position']),
      loginSupportLinks: loginSupportLinksValue(config['theme_login_support_links']),
      loginLinksPosition: loginPositionValue(config['theme_login_links_position']),
      loginBackgroundUrl: config['theme_login_background_url'] || '',
      loginBackgroundDim: loginDimValue(config['theme_login_background_dim']),
      loginBannerMode: loginBannerModeValue(config['theme_login_banner_mode']),
      demoMode: process.env.DEMO_MODE === 'true' || config['app_demo_mode'] === 'true',
      directSsh: await nodeAllowsDirectSsh(await defaultNodeId()),
      legalTermsUrl: config['legal_terms_url'] || '',
      legalPrivacyUrl: config['legal_privacy_url'] || '',
      legalAupUrl: config['legal_aup_url'] || '',
    })
  })

  app.get('/api/admin/settings', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const rows = await query<{ key: string; value: string }>('SELECT key, value FROM system_settings')
    const config = Object.fromEntries(rows.map((r) => [r.key, r.value]))

    return c.json({
      application: {
        name: config['app_name'] || 'Solstice',
        tagline: config['app_tagline'] || 'VPS Hosting',
        language: config['app_language'] || 'en',
        icon: config['app_icon'] || '/brand/mark.svg',
        banner: config['app_banner'] || '',
        url: config['app_url'] || publicOrigin(config),
        requireEmailVerification: config['app_require_email_verification'] !== 'false',
        enableRegistration: config['app_enable_registration'] !== 'false',
        environment: process.env.NODE_ENV || 'development',
        trustProxy: Boolean(process.env.TRUST_PROXY),
        adminEmails: (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim()).filter(Boolean),
      },
      metadata: {
        description: config['meta_description'] || '',
        previewImage: config['meta_preview_image'] || '',
        twitterCard: config['meta_twitter_card'] || 'summary_large_image',
        themeColor: config['meta_theme_color'] || '#6c5ce7',
        allowIndexing: config['meta_allow_indexing'] !== 'false',
      },
      mail: {
        provider: config['mail_provider'] || (config['mail_smtp_host'] ? 'smtp' : (process.env.SMTP_URL ? 'smtp' : 'filesystem')),
        mailFrom: config['mail_from'] || process.env.MAIL_FROM || 'no-reply@localhost',
        mailFromName: config['mail_from_name'] || 'Solstice',
        smtpHost: config['mail_smtp_host'] || '',
        smtpPort: Number(config['mail_smtp_port']) || 587,
        smtpUser: config['mail_smtp_user'] || '',
        smtpPass: config['mail_smtp_pass'] ? SECRET_MASK : '',
        tlsMode: config['mail_tls_mode'] || 'STARTTLS',
        skipCertValidation: config['mail_skip_cert_validation'] === 'true',
        heloDomain: config['mail_helo_domain'] || '',
        sendmailPath: config['mail_sendmail_path'] || '/usr/sbin/sendmail',
        relayToken: config['mail_relay_token'] ? SECRET_MASK : '',
      },
      storage: {
        driver: config['storage_driver'] || 'local',
        s3AccessKey: config['storage_s3_access_key'] || '',
        s3SecretKey: config['storage_s3_secret_key'] ? SECRET_MASK : '',
        s3Bucket: config['storage_s3_bucket'] || '',
        s3Region: config['storage_s3_region'] || 'auto',
        s3Endpoint: config['storage_s3_endpoint'] || '',
        s3PublicUrl: config['storage_s3_public_url'] || '',
        s3ForcePathStyle: config['storage_s3_force_path_style'] === 'true',
      },
      webauthn: {
        enableSecurityKeys: config['webauthn_enable_security_keys'] !== 'false',
        allowUsernamelessLogin: config['webauthn_allow_usernameless'] === 'true',
        rpName: config['webauthn_rp_name'] || config['app_name'] || 'Solstice',
        rpId: config['webauthn_rp_id'] || new URL(publicOrigin(config)).hostname,
        origin: config['webauthn_origin'] || publicOrigin(config),
        authenticationTimeout: Number(config['webauthn_authentication_timeout']) || 300,
        registrationTimeout: Number(config['webauthn_registration_timeout']) || 300,
      },
      captcha: {
        provider: config['captcha_provider'] || 'none',
        siteKey: config['captcha_site_key'] || '',
        secretKey: config['captcha_secret_key'] ? SECRET_MASK : '',
        apiUrl: config['captcha_api_url'] || '',
      },
      legal: {
        termsUrl: config['legal_terms_url'] || '',
        privacyUrl: config['legal_privacy_url'] || '',
        aupUrl: config['legal_aup_url'] || '',
      },
      ratelimits: {
        store: process.env.RATE_LIMIT_STORE || 'memory',
        windowMs: Number(config['ratelimit_window_ms']) || 60000,
        maxRequestsPerMin: Number(config['ratelimit_max_requests']) || 60,
      },
      network: {
        portRangeStart: Number(config['port_forward_start']) || 22000,
        portRangeEnd: Number(config['port_forward_end']) || 22999,
        defaultForwardLimit: portForwardDefaultLimit(config),
      },
      theme: readTheme(config),
      themeHistory: JSON.parse(config.theme_history || '[]'),
    })
  })

  app.patch('/api/admin/settings/application', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<Record<string, any>>().catch(() => null)
    if (!body || typeof body !== 'object') {
      return c.json({ message: 'Invalid settings body.' }, 400)
    }

    const mapping: Record<string, string> = {
      name: 'app_name',
      tagline: 'app_tagline',
      language: 'app_language',
      icon: 'app_icon',
      banner: 'app_banner',
      url: 'app_url',
      requireEmailVerification: 'app_require_email_verification',
      enableRegistration: 'app_enable_registration',
    }

    for (const [key, dbKey] of Object.entries(mapping)) {
      if (key in body) {
        let val = body[key]
        if (typeof val === 'boolean') {
          val = String(val)
        } else if (val === null || val === undefined) {
          val = ''
        } else {
          val = String(val).trim()
        }

        await query(
          `INSERT INTO system_settings (key, value) VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [dbKey, val],
        )
      }
    }

    await logActivity(
      admin.user.id,
      'admin_update_settings',
      'Updated panel application settings',
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.patch('/api/admin/settings/storage', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<Record<string, any>>().catch(() => null)
    if (!body || typeof body !== 'object') {
      return c.json({ message: 'Invalid settings body.' }, 400)
    }

    const mapping: Record<string, string> = {
      driver: 'storage_driver',
      s3AccessKey: 'storage_s3_access_key',
      s3SecretKey: 'storage_s3_secret_key',
      s3Bucket: 'storage_s3_bucket',
      s3Region: 'storage_s3_region',
      s3Endpoint: 'storage_s3_endpoint',
      s3PublicUrl: 'storage_s3_public_url',
      s3ForcePathStyle: 'storage_s3_force_path_style',
    }

    for (const [key, dbKey] of Object.entries(mapping)) {
      if (key === 's3SecretKey' && !isSecretReplacement(body[key])) continue
      if (key in body) {
        let val = body[key]
        if (typeof val === 'boolean') val = String(val)
        else val = String(val ?? '').trim()
        await query(
          `INSERT INTO system_settings (key, value) VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [dbKey, val],
        )
      }
    }

    await logActivity(
      admin.user.id,
      'admin_update_settings',
      'Updated storage settings',
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.get('/api/uploads/*', async (c) => {
    const rawPath = c.req.path.replace(/^\/api\/uploads\/?/, '')
    let key: string
    try {
      key = decodeURIComponent(rawPath)
    } catch {
      return c.notFound()
    }
    const asset = await readLocalAsset(parseStorageConfig({}).localDir, key)
    if (!asset) return c.notFound()

    return new Response(new Uint8Array(asset.buffer), {
      status: 200,
      headers: {
        'Content-Type': asset.contentType,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'",
        'Content-Disposition': asset.contentType.startsWith('image/') ? 'inline' : 'attachment',
      },
    })
  })

  app.post('/api/upload', uploadLimit, async (c) => {
    const user = await requireCurrentUser(c)
    if (!user) return c.json({ message: 'Not signed in.' }, 401)
    const limit = await store.hit(`upload:${user.id}`, 20, 15 * 60 * 1000)
    if (!limit.allowed) return c.json({ message: 'Too many uploads. Try again later.' }, 429)

    const contentType = c.req.header('content-type') || ''
    let buffer: Buffer | null = null
    let mimeType = 'application/octet-stream'
    let filename: string | undefined
    const multipart = contentType.includes('multipart/form-data')
    const body = multipart ? await c.req.parseBody().catch(() => null) : await readJson(c)
    if (!body) return c.json({ message: 'Invalid multipart body.' }, 400)
    const folder = body.folder ?? 'avatars'
    if (folder !== 'avatars' && folder !== 'assets' && folder !== 'publicdata') {
      return c.json({ message: 'Invalid upload folder.' }, 422)
    }
    if (folder !== 'avatars' && !user.is_admin) {
      return c.json({ message: 'Only administrators can upload outside avatars.' }, 403)
    }
    if (multipart) {
      const file = body['file']
      if (file instanceof File) {
        if (file.size > (folder === 'avatars' ? AVATAR_BYTES : ASSET_BYTES)) {
          return c.json({ message: 'File too large.' }, 413)
        }
        buffer = Buffer.from(await file.arrayBuffer())
        mimeType = file.type || 'application/octet-stream'
        filename = file.name
      }
    } else {
      if (typeof body.dataUrl === 'string') {
        const parsed = parseDataUrl(body.dataUrl, folder !== 'avatars')
        if (!parsed) return c.json({ message: 'Invalid data URL.' }, 422)
        buffer = parsed.buffer
        mimeType = parsed.contentType
        filename = typeof body.filename === 'string' ? body.filename : `${randomUUID()}.${parsed.extension}`
      }
    }

    if (!buffer) {
      return c.json({ message: 'No file or image data provided.' }, 422)
    }

    if (folder === 'avatars') {
      const name = avatarFilename(user.id, buffer, mimeType)
      if (!name) return c.json({ message: 'Use a PNG, JPEG, GIF or WebP avatar up to 2 MiB.' }, 422)
      filename = name
    }

    const config = await getSystemSettings()
    const storageConfig = parseStorageConfig(config)

    try {
      const uploaded = await uploadAsset({
        folder,
        filename,
        buffer,
        contentType: mimeType,
        config: storageConfig,
        publicOrigin: publicOrigin(config),
      })
      const url = folder === 'avatars' ? `${uploaded.url}?v=${randomUUID()}` : uploaded.url
      return c.json({ ok: true, url, key: uploaded.key })
    } catch {
      return c.json({ message: 'Upload failed.' }, 500)
    }
  })

  app.patch('/api/admin/settings/mail', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<Record<string, any>>().catch(() => null)
    if (!body || typeof body !== 'object') {
      return c.json({ message: 'Invalid settings body.' }, 400)
    }

    const mapping: Record<string, string> = {
      provider: 'mail_provider',
      mailFrom: 'mail_from',
      mailFromName: 'mail_from_name',
      smtpHost: 'mail_smtp_host',
      smtpPort: 'mail_smtp_port',
      smtpUser: 'mail_smtp_user',
      smtpPass: 'mail_smtp_pass',
      tlsMode: 'mail_tls_mode',
      skipCertValidation: 'mail_skip_cert_validation',
      heloDomain: 'mail_helo_domain',
      sendmailPath: 'mail_sendmail_path',
      relayToken: 'mail_relay_token',
    }

    for (const [key, dbKey] of Object.entries(mapping)) {
      if ((key === 'smtpPass' || key === 'relayToken') && !isSecretReplacement(body[key])) continue
      if (key in body) {
        let val = body[key]
        if (typeof val === 'boolean') val = String(val)
        else if (key !== 'smtpPass') val = String(val ?? '').trim()
        await query(
          `INSERT INTO system_settings (key, value) VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [dbKey, val],
        )
      }
    }

    await logActivity(
      admin.user.id,
      'admin_update_settings',
      'Updated mail settings',
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.post('/api/admin/mail/test', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await readJson(c)
    const to = str(body.to).trim() || admin.user.email
    if (!to || !EMAIL_PATTERN.test(to)) {
      return c.json({ message: 'Enter a valid recipient email address.' }, 422)
    }

    const config = await getSystemSettings()
    try {
      await sendMail(
        {
          to,
          subject: `[${config['app_name'] || 'Solstice'}] Test Email Delivery`,
          text: `This is a test email sent from your ${config['app_name'] || 'Solstice'} admin panel.\nTimestamp: ${new Date().toISOString()}\nProvider: ${config['mail_provider'] || 'smtp'}`,
          html: `<div style="font-family: sans-serif; padding: 20px;"><h2>${config['app_name'] || 'Solstice'} Email Test</h2><p>This is a test email sent from your ${config['app_name'] || 'Solstice'} administrative panel.</p><p><strong>Timestamp:</strong> ${new Date().toISOString()}</p><p><strong>Configured Provider:</strong> <code>${config['mail_provider'] || 'smtp'}</code></p></div>`,
        },
        config,
      )
      return c.json({ ok: true, message: `Test email sent to ${to}` })
    } catch (err: any) {
      console.error('[mail test error]', err)
      return c.json({ message: `Failed to send test email: ${err?.message || 'SMTP error'}` }, 500)
    }
  })

  app.post('/api/admin/mail/relay/register', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const config = await getSystemSettings()
    const domain = new URL(publicOrigin(config)).hostname

    try {
      const res = await fetch('https://mail.solstice.host/v1/relay/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain, adminEmail: admin.user.email }),
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; token?: string; error?: string } | null
      if (!res.ok || !data?.ok || !data.token) {
        return c.json({ message: data?.error || `Relay registration failed (${res.status}).` }, 502)
      }
      await query(
        `INSERT INTO system_settings (key, value) VALUES ('mail_relay_token', $1)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [data.token],
      )
      return c.json({ ok: true, token: SECRET_MASK })
    } catch (err: any) {
      return c.json({ message: `Relay registration failed: ${err?.message || 'network error'}` }, 502)
    }
  })

  app.patch('/api/admin/settings/webauthn', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<Record<string, any>>().catch(() => null)
    if (!body || typeof body !== 'object') {
      return c.json({ message: 'Invalid settings body.' }, 400)
    }

    const mapping: Record<string, string> = {
      enableSecurityKeys: 'webauthn_enable_security_keys',
      allowUsernamelessLogin: 'webauthn_allow_usernameless',
      rpName: 'webauthn_rp_name',
      rpId: 'webauthn_rp_id',
      origin: 'webauthn_origin',
      authenticationTimeout: 'webauthn_authentication_timeout',
      registrationTimeout: 'webauthn_registration_timeout',
    }

    for (const [key, dbKey] of Object.entries(mapping)) {
      if (key in body) {
        let val = body[key]
        if (typeof val === 'boolean') val = String(val)
        else val = String(val ?? '').trim()
        await query(
          `INSERT INTO system_settings (key, value) VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [dbKey, val],
        )
      }
    }

    await logActivity(
      admin.user.id,
      'admin_update_settings',
      'Updated webauthn settings',
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.patch('/api/admin/settings/metadata', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<Record<string, any>>().catch(() => null)
    if (!body || typeof body !== 'object') {
      return c.json({ message: 'Invalid settings body.' }, 400)
    }

    const mapping: Record<string, string> = {
      description: 'meta_description',
      previewImage: 'meta_preview_image',
      twitterCard: 'meta_twitter_card',
      themeColor: 'meta_theme_color',
      allowIndexing: 'meta_allow_indexing',
    }

    for (const [key, dbKey] of Object.entries(mapping)) {
      if (key in body) {
        let val = body[key]
        if (typeof val === 'boolean') val = String(val)
        else val = String(val ?? '').trim()
        await query(
          `INSERT INTO system_settings (key, value) VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [dbKey, val],
        )
      }
    }

    await logActivity(
      admin.user.id,
      'admin_update_settings',
      'Updated metadata settings',
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.patch('/api/admin/settings/ratelimits', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<Record<string, any>>().catch(() => null)
    if (!body || typeof body !== 'object') {
      return c.json({ message: 'Invalid settings body.' }, 400)
    }

    const mapping: Record<string, string> = {
      windowMs: 'ratelimit_window_ms',
      maxRequestsPerMin: 'ratelimit_max_requests',
    }

    for (const [key, dbKey] of Object.entries(mapping)) {
      if (key in body) {
        const val = String(body[key] ?? '').trim()
        await query(
          `INSERT INTO system_settings (key, value) VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [dbKey, val],
        )
      }
    }

    await logActivity(
      admin.user.id,
      'admin_update_settings',
      'Updated ratelimit settings',
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.patch('/api/admin/settings/network', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<Record<string, any>>().catch(() => null)
    if (!body || typeof body !== 'object') {
      return c.json({ message: 'Invalid settings body.' }, 400)
    }

    const start = Math.floor(Number(body.portRangeStart))
    const end = Math.floor(Number(body.portRangeEnd))
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return c.json({ message: 'Port range bounds must be numbers.' }, 400)
    }
    if (start < 1024 || end > 65535 || start >= end) {
      return c.json({ message: 'Range must be within 1024-65535 with start < end.' }, 400)
    }
    if (end - start > 5000) {
      return c.json({ message: 'Range may span at most 5000 ports.' }, 400)
    }

    let defaultLimit: number | null = null
    if (body.defaultForwardLimit !== undefined) {
      defaultLimit = Math.floor(Number(body.defaultForwardLimit))
      if (!Number.isFinite(defaultLimit) || defaultLimit < 0 || defaultLimit > 1000) {
        return c.json({ message: 'Default forward limit must be 0-1000.' }, 400)
      }
    }

    for (const [key, dbKey] of Object.entries({
      portRangeStart: 'port_forward_start',
      portRangeEnd: 'port_forward_end',
    })) {
      const val = String((body as Record<string, any>)[key] ?? '').trim()
      await query(
        `INSERT INTO system_settings (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [dbKey, val],
      )
    }
    if (defaultLimit !== null) {
      await query(
        `INSERT INTO system_settings (key, value) VALUES ('port_forward_default_limit', $1)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [String(defaultLimit)],
      )
    }

    await logActivity(
      admin.user.id,
      'admin_update_settings',
      defaultLimit !== null
        ? `Updated port forwarding range to ${start}-${end} (default limit ${defaultLimit})`
        : `Updated port forwarding range to ${start}-${end}`,
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.patch('/api/admin/settings/captcha', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<Record<string, any>>().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ message: 'Invalid settings body.' }, 400)
    }

    const mapping: Record<string, string> = {
      provider: 'captcha_provider',
      siteKey: 'captcha_site_key',
      secretKey: 'captcha_secret_key',
      apiUrl: 'captcha_api_url',
    }

    const updates: Record<string, string> = {}
    for (const [key, value] of Object.entries(body)) {
      if (!Object.hasOwn(mapping, key)) {
        return c.json({ message: 'Invalid captcha setting.' }, 400)
      }
      if (key === 'secretKey') {
        if (!isSecretReplacement(value)) continue
        updates[mapping[key]] = value.trim()
        continue
      }
      if (typeof value !== 'string') {
        return c.json({ message: 'Invalid captcha setting.' }, 400)
      }
      updates[mapping[key]] = value.trim()
    }
    const config = { ...await getSystemSettings(), ...updates }
    const provider = config.captcha_provider ?? 'none'
    if (!['none', 'turnstile', 'recaptcha', 'recaptcha_v2', 'recaptcha_v3', 'hcaptcha', 'trycap', 'friendly_captcha'].includes(provider)) {
      return c.json({ message: 'Unsupported captcha provider.' }, 400)
    }
    if (provider !== 'none' && (!config.captcha_site_key?.trim() || !config.captcha_secret_key?.trim())) {
      return c.json({ message: 'Captcha site and secret keys are required.' }, 400)
    }
    if (provider === 'trycap' || updates.captcha_api_url) {
      const url = URL.parse(config.captcha_api_url ?? '')
      if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        return c.json({ message: 'Enter a valid HTTP or HTTPS captcha instance URL.' }, 400)
      }
    }
    for (const [dbKey, val] of Object.entries(updates)) {
      await query(
        `INSERT INTO system_settings (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [dbKey, val],
      )
    }

    await logActivity(
      admin.user.id,
      'admin_update_settings',
      'Updated captcha settings',
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.patch('/api/admin/settings/legal', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<Record<string, any>>().catch(() => null)
    if (!body || typeof body !== 'object') {
      return c.json({ message: 'Invalid settings body.' }, 400)
    }

    // Empty string clears back to the built-in page.
    const mapping: Record<string, string> = {
      termsUrl: 'legal_terms_url',
      privacyUrl: 'legal_privacy_url',
      aupUrl: 'legal_aup_url',
    }

    for (const [key, dbKey] of Object.entries(mapping)) {
      if (key in body) {
        const val = String(body[key] ?? '').trim()
        if (val && !/^https?:\/\//.test(val)) {
          return c.json({ message: 'Legal URLs must start with http:// or https://.' }, 400)
        }
        await query(
          `INSERT INTO system_settings (key, value) VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [dbKey, val],
        )
      }
    }

    await logActivity(
      admin.user.id,
      'admin_update_settings',
      'Updated legal document URLs',
      clientKey(c),
    )

    return c.json({ ok: true })
  })

  app.patch('/api/admin/settings/theme', async (c) => {
    const admin = await requireAdmin(c)
    if (!admin) return c.json({ message: 'Forbidden.' }, 403)

    const body = await c.req.json<Record<string, any>>().catch(() => null)
    if (!body || typeof body !== 'object') {
      return c.json({ message: 'Invalid settings body.' }, 400)
    }

    if ('loginLayout' in body && !LOGIN_LAYOUTS.includes(body.loginLayout)) {
      return c.json({ message: 'Login layout must be split, centered, panels, flat, or sunrise.' }, 400)
    }
    if ('loginLogoPosition' in body && !LOGIN_POSITIONS.includes(body.loginLogoPosition)) {
      return c.json({ message: 'Login logo position must be header or aboveForm.' }, 400)
    }
    if ('loginLinksPosition' in body && !LOGIN_POSITIONS.includes(body.loginLinksPosition)) {
      return c.json({ message: 'Login link position must be header or aboveForm.' }, 400)
    }
    if ('loginBannerMode' in body && !LOGIN_BANNER_MODES.includes(body.loginBannerMode)) {
      return c.json({ message: 'Login banner mode must be preview or image.' }, 400)
    }
    if ('loginBackgroundDim' in body) {
      const dim = Number(body.loginBackgroundDim)
      if (!Number.isFinite(dim) || dim < 0 || dim > 100) {
        return c.json({ message: 'Login background dim must be between 0 and 100.' }, 400)
      }
    }
    for (const key of ['loginLogoUrl', 'loginBackgroundUrl']) {
      if (key in body && safeLoginUrl(body[key]) === null) {
        return c.json({ message: 'Invalid login image URL.' }, 400)
      }
    }
    if ('loginSupportLinks' in body) {
      if (!Array.isArray(body.loginSupportLinks) || body.loginSupportLinks.length > LOGIN_LINK_LIMIT) {
        return c.json({ message: `Up to ${LOGIN_LINK_LIMIT} support links are allowed.` }, 400)
      }
      for (const link of body.loginSupportLinks) {
        if (!link || typeof link !== 'object') {
          return c.json({ message: 'Invalid support link.' }, 400)
        }
        const label = typeof link.label === 'string' ? link.label.trim() : ''
        const url = safeLoginUrl(link.url, true)
        if (!label && !String(link.url ?? '').trim()) continue
        if (!label || !url) {
          return c.json({ message: 'Each support link needs a label and a valid URL.' }, 400)
        }
        if (link.icon && !LOGIN_LINK_ICONS.includes(link.icon)) {
          return c.json({ message: 'Invalid support link icon.' }, 400)
        }
      }
    }

    if ('density' in body && !['compact', 'comfortable'].includes(body.density)) {
      return c.json({ message: 'Invalid theme density.' }, 400)
    }
    if ('monoFont' in body && !MONO_FONTS.includes(body.monoFont)) {
      return c.json({ message: 'Invalid monospace font.' }, 400)
    }
    if ('sidebarMode' in body && !SIDEBAR_MODES.includes(body.sidebarMode)) {
      return c.json({ message: 'Invalid sidebar mode.' }, 400)
    }
    if ('motion' in body && !MOTION_MODES.includes(body.motion)) {
      return c.json({ message: 'Invalid motion preference.' }, 400)
    }
    if ('consoleTheme' in body) {
      const ct = body.consoleTheme
      if (!ct || typeof ct !== 'object' || Array.isArray(ct)) {
        return c.json({ message: 'Invalid console theme.' }, 400)
      }
      if ('cursorStyle' in ct && !CURSOR_STYLES.includes(ct.cursorStyle)) {
        return c.json({ message: 'Invalid console cursor style.' }, 400)
      }
      if ('lineHeight' in ct && (!Number.isFinite(Number(ct.lineHeight)) || Number(ct.lineHeight) < 1 || Number(ct.lineHeight) > 1.8)) {
        return c.json({ message: 'Console line height must be between 1 and 1.8.' }, 400)
      }
      for (const field of ['background', 'foreground', 'cursor'] as const) {
        if (field in ct && ct[field] !== undefined && (typeof ct[field] !== 'string' || !/^#[0-9a-f]{6}$/i.test(ct[field]))) {
          return c.json({ message: `Invalid console ${field} color.` }, 400)
        }
      }
      if ('selectionBackground' in ct && ct.selectionBackground !== undefined && (typeof ct.selectionBackground !== 'string' || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(ct.selectionBackground))) {
        return c.json({ message: 'Invalid console selection color.' }, 400)
      }
      if ('ansi' in ct && ct.ansi !== undefined) {
        if (!ct.ansi || typeof ct.ansi !== 'object' || Array.isArray(ct.ansi) ||
            Object.entries(ct.ansi).some(([k, v]) => !ANSI_KEYS.includes(k as any) || typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v))) {
          return c.json({ message: 'Invalid ANSI color override.' }, 400)
        }
      }
    }
    if ('borderStyle' in body && !BORDER_STYLES.includes(body.borderStyle)) {
      return c.json({ message: 'Invalid border style.' }, 400)
    }
    if ('cardElevation' in body && !CARD_ELEVATIONS.includes(body.cardElevation)) {
      return c.json({ message: 'Invalid card elevation.' }, 400)
    }
    if ('buttonStyle' in body && !BUTTON_STYLES.includes(body.buttonStyle)) {
      return c.json({ message: 'Invalid button style.' }, 400)
    }
    if ('tableStyle' in body && !TABLE_STYLES.includes(body.tableStyle)) {
      return c.json({ message: 'Invalid table style.' }, 400)
    }
    if ('panelBackgroundUrl' in body && safeLoginUrl(body.panelBackgroundUrl) === null) {
      return c.json({ message: 'Invalid panel background URL.' }, 400)
    }
    if ('panelBackgroundDim' in body) {
      const dim = Number(body.panelBackgroundDim)
      if (!Number.isFinite(dim) || dim < 0 || dim > 100) {
        return c.json({ message: 'Panel background dim must be between 0 and 100.' }, 400)
      }
    }
    if ('panelBackgroundBlur' in body) {
      const blur = Number(body.panelBackgroundBlur)
      if (!Number.isFinite(blur) || blur < 0 || blur > 24) {
        return c.json({ message: 'Panel background blur must be between 0 and 24.' }, 400)
      }
    }
    if ('allowUserOverrides' in body && typeof body.allowUserOverrides !== 'boolean') {
      return c.json({ message: 'allowUserOverrides must be a boolean.' }, 400)
    }
    if ('emailTheme' in body) {
      const et = body.emailTheme
      if (!et || typeof et !== 'object' || Array.isArray(et)) {
        return c.json({ message: 'Invalid email theme.' }, 400)
      }
      if ('enabled' in et && typeof et.enabled !== 'boolean') {
        return c.json({ message: 'Email theme enabled must be a boolean.' }, 400)
      }
      for (const field of ['accentColor', 'backgroundColor', 'textColor'] as const) {
        if (field in et && (typeof et[field] !== 'string' || !/^#[0-9a-f]{6}$/i.test(et[field]))) {
          return c.json({ message: `Invalid email ${field}.` }, 400)
        }
      }
      if ('logoUrl' in et && safeLoginUrl(et.logoUrl) === null) {
        return c.json({ message: 'Invalid email logo URL.' }, 400)
      }
    }
    if ('schedules' in body) {
      if (!Array.isArray(body.schedules) || body.schedules.length > 12) {
        return c.json({ message: 'Up to 12 theme schedules are allowed.' }, 400)
      }
      for (const item of body.schedules) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id ||
            typeof item.name !== 'string' || !item.name.trim() ||
            typeof item.startDate !== 'string' || !DATE_RE.test(item.startDate) ||
            typeof item.endDate !== 'string' || !DATE_RE.test(item.endDate) ||
            item.startDate > item.endDate ||
            typeof item.preset !== 'string' || !item.preset ||
            typeof item.enabled !== 'boolean') {
          return c.json({ message: 'Invalid theme schedule entry.' }, 400)
        }
      }
    }
    if ('palettes' in body) {
      const tokens = ['bg', 'surface', 'border', 'fg', 'fg-muted', 'accent', 'accent-fg', 'accent-text']
      const palettes = body.palettes
      if (!palettes || typeof palettes !== 'object' || Array.isArray(palettes) ||
          Object.entries(palettes).some(([mode, colors]) =>
            !['dark', 'light'].includes(mode) || !colors || typeof colors !== 'object' || Array.isArray(colors) ||
            Object.entries(colors).some(([token, color]) => !tokens.includes(token) ||
              typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)))) {
        return c.json({ message: 'Invalid theme palette.' }, 400)
      }
    }

    const updates: Record<string, string> = {}
    if ('palettes' in body) updates.theme_palettes = JSON.stringify(body.palettes)
    if ('consoleTheme' in body) updates.theme_console = JSON.stringify(readConsoleTheme(JSON.stringify(body.consoleTheme)))
    if ('emailTheme' in body) updates.theme_email = JSON.stringify(readEmailTheme(JSON.stringify(body.emailTheme)))
    if ('schedules' in body) updates.theme_schedules = JSON.stringify(readSchedules(JSON.stringify(body.schedules)))
    if ('panelBackgroundUrl' in body) updates.theme_panel_bg_url = safeLoginUrl(body.panelBackgroundUrl) ?? ''
    if ('panelBackgroundDim' in body) updates.theme_panel_bg_dim = String(clampInt(body.panelBackgroundDim, 0, 100, 80))
    if ('panelBackgroundBlur' in body) updates.theme_panel_bg_blur = String(clampInt(body.panelBackgroundBlur, 0, 24, 0))
    if ('sidebarFooter' in body) updates.theme_sidebar_footer = String(body.sidebarFooter ?? '').trim().slice(0, 120)
    if ('allowUserOverrides' in body) updates.theme_allow_user_overrides = body.allowUserOverrides ? 'true' : 'false'
    const loginTextFields: Record<string, [string, number]> = {
      loginHeading: ['theme_login_heading', 80],
      loginSubheading: ['theme_login_subheading', 200],
      loginFooter: ['theme_login_footer', 200],
      loginLogoUrl: ['theme_login_logo_url', 1000],
      loginBackgroundUrl: ['theme_login_background_url', 1000],
    }
    for (const [key, [dbKey, max]] of Object.entries(loginTextFields)) {
      if (key in body) {
        const value = body[key] == null ? '' : String(body[key]).trim().slice(0, max)
        updates[dbKey] = value
      }
    }
    for (const [key, dbKey] of [
      ['loginLogoPosition', 'theme_login_logo_position'],
      ['loginLinksPosition', 'theme_login_links_position'],
      ['loginBannerMode', 'theme_login_banner_mode'],
    ] as const) {
      if (key in body) updates[dbKey] = String(body[key])
    }
    if ('loginBackgroundDim' in body) {
      updates.theme_login_background_dim = String(loginDimValue(body.loginBackgroundDim))
    }
    if ('loginSupportLinks' in body) {
      updates.theme_login_support_links = JSON.stringify(loginSupportLinksValue(body.loginSupportLinks))
    }

    const mapping: Record<string, string> = {
      density: 'theme_density',
      preset: 'theme_preset',
      accentColor: 'theme_accent_color',
      surfaceStyle: 'theme_surface_style',
      radius: 'theme_radius',
      font: 'theme_font',
      monoFont: 'theme_mono_font',
      sidebarMode: 'theme_sidebar_mode',
      motion: 'theme_motion',
      borderStyle: 'theme_border_style',
      cardElevation: 'theme_card_elevation',
      buttonStyle: 'theme_button_style',
      tableStyle: 'theme_table_style',
      customCss: 'theme_custom_css',
      defaultMode: 'theme_default_mode',
      loginLayout: 'theme_login_layout',
    }

    for (const [key, dbKey] of Object.entries(mapping)) {
      if (key in body) updates[dbKey] = String(body[key] ?? '')
    }

    // Serialize publishers so a restore point always matches the theme it replaced.
    const client = await pool.connect()
    let published
    let themeHistory
    try {
      await client.query('BEGIN')
      await client.query("SELECT pg_advisory_xact_lock(hashtext('solstice.theme'))")
      const { rows } = await client.query<{ key: string; value: string }>(
        `SELECT key, value FROM system_settings WHERE key LIKE 'theme\\_%'`,
      )
      const current = Object.fromEntries(rows.map(({ key, value }) => [key, value]))
      const previous = readTheme(current)
      published = readTheme({ ...current, ...updates })
      themeHistory = JSON.parse(current.theme_history || '[]')
      if (JSON.stringify(previous) !== JSON.stringify(published)) {
        themeHistory = [{ publishedAt: current.theme_published_at || null, theme: previous }, ...themeHistory].slice(0, 10)
        updates.theme_history = JSON.stringify(themeHistory)
        updates.theme_published_at = new Date().toISOString()
        await client.query(
          `INSERT INTO system_settings (key, value) SELECT key, value FROM jsonb_each_text($1::jsonb)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(updates)],
        )
      }
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    } finally {
      client.release()
    }

    await logActivity(
      admin.user.id,
      'admin_update_settings',
      'Updated theme settings',
      clientKey(c),
    )

    return c.json({ ok: true, theme: published, themeHistory })
  })

  app.notFound((c) => c.json({ message: 'Not found.' }, 404))

  app.onError((error, c) => {
    console.error('[api error]', error)
    return c.json({ message: 'Something went wrong.' }, 500)
  })

  return app
}
