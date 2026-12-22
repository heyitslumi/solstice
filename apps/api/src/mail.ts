import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { createTransport } from 'nodemailer'

export interface MailMessage {
  to: string
  subject: string
  text: string
  html?: string
}

export interface SentMail {
  id: string
  to: string
  subject: string
  text?: string
  filePath?: string
}

export interface MailboxEntry {
  id: string
  to: string
  subject: string
  createdAt: string
  filePath: string
  text: string
}

const DEFAULT_FROM = 'VPS Panel <no-reply@localhost>'

const RELAY_URL = 'https://mail.solstice.host/v1/relay/send'

async function sendViaSolsticeRelay(
  message: MailMessage,
  config: Record<string, string>,
): Promise<void> {
  const token = config['mail_relay_token']
  if (!token) throw new Error('Solstice relay token is not configured (mail_relay_token).')

  const fromName = config['mail_from_name'] || 'Solstice'
  const replyTo = config['mail_reply_to'] || undefined

  const res = await fetch(RELAY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      fromName,
      replyTo,
    }),
  })

  if (!res.ok) {
    let detail = ''
    try {
      const data = (await res.json()) as { error?: string }
      detail = data.error || ''
    } catch {
      // ignore non-JSON error bodies
    }
    throw new Error(`Solstice mail relay error (${res.status}): ${detail || 'request failed'}`)
  }
}

export function mailTransportName(config?: Record<string, string>): 'smtp' | 'file' | 'sendmail' | 'none' | 'relay' {
  if (config?.['mail_provider']) {
    const p = config['mail_provider']
    if (p === 'smtp') return 'smtp'
    if (p === 'filesystem') return 'file'
    if (p === 'sendmail') return 'sendmail'
    if (p === 'none') return 'none'
    if (p === 'solstice') return 'relay'
  }
  return process.env.SMTP_URL ? 'smtp' : 'file'
}

export function mailboxDir(): string {
  return resolve(process.env.MAIL_DIR ?? './data/mail')
}

export function formatSender(config?: Record<string, string>): string {
  const fromName = config?.['mail_from_name']
  const fromAddr = config?.['mail_from'] || process.env.MAIL_FROM || DEFAULT_FROM
  if (fromName && !fromAddr.includes('<')) {
    return `${fromName} <${fromAddr}>`
  }
  return fromAddr
}

function sender() {
  return process.env.MAIL_FROM ?? DEFAULT_FROM
}

function encodeHeader(value: string) {
  return /^[\u0020-\u007e]*$/.test(value)
    ? value
    : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

function decodeHeader(value: string) {
  const encoded = /^=\?UTF-8\?B\?(.+)\?=$/i.exec(value)
  return encoded?.[1] ? Buffer.from(encoded[1], 'base64').toString('utf8') : value
}

function parseHeaders(block: string) {
  const headers = new Map<string, string>()

  for (const line of block.split(/\r?\n/)) {
    const at = line.indexOf(':')
    if (at === -1) continue
    headers.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim())
  }

  return headers
}

function splitMessage(raw: string) {
  const match = /\r?\n\r?\n/.exec(raw)
  if (!match) return { headers: parseHeaders(raw), body: '' }

  return {
    headers: parseHeaders(raw.slice(0, match.index)),
    body: raw.slice(match.index + match[0].length),
  }
}

function extractText(headers: Map<string, string>, body: string) {
  const contentType = headers.get('content-type') ?? ''
  if (!contentType.startsWith('multipart/')) return body.trim()

  const boundary = /boundary="?([^";]+)"?/.exec(contentType)?.[1]
  if (!boundary) return body.trim()

  for (const part of body.split(`--${boundary}`)) {
    const parsed = splitMessage(part.trim())
    if ((parsed.headers.get('content-type') ?? '').startsWith('text/plain')) {
      return parsed.body.trim()
    }
  }

  return ''
}

function buildMessage(message: MailMessage, id: string, date: Date, from?: string) {
  const headers = [
    `From: ${from || sender()}`,
    `To: ${message.to}`,
    `Subject: ${encodeHeader(message.subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: <${id}@solstice.host>`,
    'MIME-Version: 1.0',
  ]

  if (!message.html) {
    return [
      ...headers,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      message.text,
      '',
    ].join('\r\n')
  }

  const boundary = `solstice-${id}`
  return [
    ...headers,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    message.text,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    message.html,
    '',
    `--${boundary}--`,
    '',
  ].join('\r\n')
}

function smtpOptions() {
  return {
    url: process.env.SMTP_URL,
    requireTLS: process.env.SMTP_REQUIRE_TLS === '1',
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => (
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
  ))
}

function wrapThemedEmailHtml(html: string, config?: Record<string, string>): string {
  const raw = config?.['theme_email']
  if (!raw) return html
  let theme: Record<string, unknown>
  try {
    theme = JSON.parse(raw)
  } catch {
    return html
  }
  if (!theme || theme.enabled !== true) return html
  const hex = (v: unknown, fallback: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fallback)
  const accent = hex(theme.accentColor, '#f97316')
  const bg = hex(theme.backgroundColor, '#faf9f7')
  const text = hex(theme.textColor, '#17120d')
  const appName = escapeHtml(config?.['app_name'] || 'Solstice')
  const logoUrl = typeof theme.logoUrl === 'string' && /^https?:\/\//i.test(theme.logoUrl.trim()) ? escapeHtml(theme.logoUrl.trim()) : ''
  const footer = typeof theme.footerText === 'string' && theme.footerText.trim()
    ? escapeHtml(theme.footerText.trim().slice(0, 200))
    : `Sent by ${appName}`
  const header = logoUrl
    ? `<img src="${logoUrl}" alt="${appName}" style="max-height:28px;max-width:160px;display:block;border:0;" />`
    : `<span style="font-size:13px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:${text};">${appName}</span>`

  return `<!doctype html><html><body style="margin:0;padding:24px;background:${bg};color:${text};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e6e1da;border-radius:10px;overflow:hidden;">
<tr><td style="padding:18px 24px;border-top:4px solid ${accent};border-bottom:1px solid #e6e1da;">${header}</td></tr>
<tr><td style="padding:24px;font-size:14px;line-height:1.55;color:${text};">${html}</td></tr>
<tr><td style="padding:14px 24px;background:${bg};border-top:1px solid #e6e1da;font-size:12px;color:#5f574e;">${footer}</td></tr>
</table></body></html>`
}

export async function sendMail(
  message: MailMessage,
  config?: Record<string, string>,
): Promise<SentMail> {
  const id = randomUUID()
  const date = new Date()
  const effectiveMessage = message.html ? { ...message, html: wrapThemedEmailHtml(message.html, config) } : message

  const provider =
    config?.['mail_provider'] ||
    (config?.['mail_smtp_host'] ? 'smtp' : (process.env.SMTP_URL ? 'smtp' : 'filesystem'))

  if (provider === 'none') {
    return { id, to: message.to, subject: message.subject, text: message.text }
  }

  const from = formatSender(config)

  if (provider === 'solstice') {
    await sendViaSolsticeRelay(effectiveMessage, config ?? {})
    return { id, to: message.to, subject: message.subject, text: message.text }
  }

  if (provider === 'smtp') {
    let transport: any
    if (config?.['mail_smtp_host']) {
      const host = config['mail_smtp_host']
      const port = Number(config['mail_smtp_port']) || 587
      const tlsMode = config['mail_tls_mode'] || 'STARTTLS'
      const skipCert = config['mail_skip_cert_validation'] === 'true'
      const user = config['mail_smtp_user'] || ''
      const pass = config['mail_smtp_pass'] || ''
      const helo = config['mail_helo_domain'] || undefined

      transport = createTransport({
        host,
        port,
        secure: tlsMode === 'TLS' || port === 465,
        requireTLS: tlsMode === 'STARTTLS',
        ignoreTLS: tlsMode === 'None',
        name: helo,
        auth: user || pass ? { user, pass } : undefined,
        tls: {
          rejectUnauthorized: !skipCert,
        },
      } as any)
    } else {
      transport = createTransport(smtpOptions())
    }

    await transport.sendMail({
      from,
      to: effectiveMessage.to,
      subject: effectiveMessage.subject,
      text: effectiveMessage.text,
      html: effectiveMessage.html,
    })

    return { id, to: message.to, subject: message.subject, text: message.text }
  }

  if (provider === 'sendmail') {
    const path = config?.['mail_sendmail_path'] || '/usr/sbin/sendmail'
    const transport = createTransport({
      sendmail: true,
      path,
      args: ['-i'],
    } as any)

    await transport.sendMail({
      from,
      to: effectiveMessage.to,
      subject: effectiveMessage.subject,
      text: effectiveMessage.text,
      html: effectiveMessage.html,
    })

    return { id, to: message.to, subject: message.subject, text: message.text }
  }

  // Filesystem fallback
  const dir = mailboxDir()
  await mkdir(dir, { recursive: true })

  const stamp = date.toISOString().replace(/[:.]/g, '-')
  const filePath = join(dir, `${stamp}-${id}.eml`)
  await writeFile(filePath, buildMessage(effectiveMessage, id, date, from), 'utf8')

  return { id, to: message.to, subject: message.subject, text: message.text, filePath }
}

export async function listMailbox(limit = 50): Promise<MailboxEntry[]> {
  const dir = mailboxDir()

  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }

  const files = names
    .filter((name) => name.endsWith('.eml'))
    .sort()
    .reverse()
    .slice(0, limit)

  const entries: MailboxEntry[] = []

  for (const name of files) {
    const filePath = join(dir, name)
    const { headers, body } = splitMessage(await readFile(filePath, 'utf8'))
    const sentAt = new Date(headers.get('date') ?? '')

    entries.push({
      id: name.replace(/\.eml$/, ''),
      to: headers.get('to') ?? '',
      subject: decodeHeader(headers.get('subject') ?? ''),
      createdAt: Number.isNaN(sentAt.getTime())
        ? new Date(0).toISOString()
        : sentAt.toISOString(),
      filePath,
      text: extractText(headers, body),
    })
  }

  return entries
}
