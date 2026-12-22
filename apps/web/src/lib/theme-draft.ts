import { useCallback, useEffect, useRef, useState } from 'react'
import type { AdminThemeSettings as Theme, ThemePalette } from './api'
import { ANSI_COLORS, DEFAULT_CONSOLE_THEME } from './console-themes'
import { paletteLabels } from './theme-utils'

export interface PersonalPreset {
  id: string
  name: string
  theme: Theme
}

export const defaults: Theme = {
  preset: 'solstice', accentColor: '#fd9d1e', surfaceStyle: 'midnight', radius: 'default',
  font: 'geist', monoFont: 'geist-mono', sidebarMode: 'default', motion: 'default',
  consoleTheme: DEFAULT_CONSOLE_THEME,
  borderStyle: 'subtle', cardElevation: 'bordered', buttonStyle: 'solid', tableStyle: 'lined',
  panelBackgroundUrl: '', panelBackgroundDim: 80, panelBackgroundBlur: 0,
  sidebarFooter: '', allowUserOverrides: true,
  emailTheme: { enabled: false, accentColor: '#f97316', backgroundColor: '#faf9f7', textColor: '#17120d', logoUrl: '', footerText: '' },
  schedules: [],
  customCss: '', defaultMode: 'dark', density: 'comfortable', palettes: {},
  loginLayout: 'sunrise', loginHeading: '', loginSubheading: '', loginFooter: '',
  loginLogoUrl: '', loginLogoPosition: 'header', loginSupportLinks: [], loginLinksPosition: 'header',
  loginBackgroundUrl: '', loginBackgroundDim: 75, loginBannerMode: 'preview',
}

const ANSI_KEY_SET = new Set<string>(ANSI_COLORS.map(c => c.key))
const HEX6 = /^#[a-f0-9]{6}$/i
const HEX6_OR_8 = /^#[a-f0-9]{6}([a-f0-9]{2})?$/i

// Read legacy partial exports without letting file metadata become part of a publish.
export function parseDraft(text: string, base: Theme): Theme {
  const input = JSON.parse(text)
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error()
  const fields = Object.entries(input).filter(([key]) => Object.hasOwn(defaults, key))
  if (!fields.length || fields.some(([key, value]) => typeof value !== typeof defaults[key as keyof Theme])) throw Error()
  const theme: Theme = { ...base, ...Object.fromEntries(fields) }
  if (!HEX6.test(theme.accentColor) ||
      !['compact', 'comfortable'].includes(theme.density) ||
      !['geist-mono', 'jetbrains', 'fira', 'system-mono'].includes(theme.monoFont) ||
      !['default', 'slim'].includes(theme.sidebarMode) ||
      !['default', 'reduced'].includes(theme.motion) ||
      !['subtle', 'crisp', 'none'].includes(theme.borderStyle) ||
      !['flat', 'bordered', 'elevated'].includes(theme.cardElevation) ||
      !['solid', 'soft', 'outline'].includes(theme.buttonStyle) ||
      !['lined', 'striped', 'compact'].includes(theme.tableStyle) ||
      theme.panelBackgroundDim < 0 || theme.panelBackgroundDim > 100 ||
      theme.panelBackgroundBlur < 0 || theme.panelBackgroundBlur > 24 ||
      typeof theme.allowUserOverrides !== 'boolean' ||
      !theme.emailTheme || typeof theme.emailTheme !== 'object' || Array.isArray(theme.emailTheme) ||
      !Array.isArray(theme.schedules) || theme.schedules.length > 12 ||
      !['split', 'flat', 'panels', 'centered', 'sunrise'].includes(theme.loginLayout) ||
      !['image', 'preview'].includes(theme.loginBannerMode) ||
      ![theme.loginLogoPosition, theme.loginLinksPosition].every(v => ['header', 'aboveForm'].includes(v)) ||
      theme.loginBackgroundDim < 0 || theme.loginBackgroundDim > 100 ||
      !Array.isArray(theme.loginSupportLinks) || theme.loginSupportLinks.length > 4 ||
      theme.loginSupportLinks.some(link => typeof link?.label !== 'string' || typeof link.url !== 'string') ||
      !theme.palettes || Array.isArray(theme.palettes) ||
      !theme.consoleTheme || Array.isArray(theme.consoleTheme)) throw Error()
  for (const [mode, colors] of Object.entries(theme.palettes)) {
    if (!['light', 'dark'].includes(mode) || !colors || typeof colors !== 'object' || Array.isArray(colors) ||
        Object.entries(colors).some(([key, value]) => !Object.hasOwn(paletteLabels, key as keyof ThemePalette) ||
          typeof value !== 'string' || !HEX6.test(value))) throw Error()
  }
  const ct = theme.consoleTheme
  if (typeof ct.preset !== 'string' ||
      !['block', 'bar', 'underline'].includes(ct.cursorStyle) ||
      !Number.isFinite(ct.lineHeight) || ct.lineHeight < 1 || ct.lineHeight > 1.8 ||
      (ct.background !== undefined && (typeof ct.background !== 'string' || !HEX6.test(ct.background))) ||
      (ct.foreground !== undefined && (typeof ct.foreground !== 'string' || !HEX6.test(ct.foreground))) ||
      (ct.cursor !== undefined && (typeof ct.cursor !== 'string' || !HEX6.test(ct.cursor))) ||
      (ct.selectionBackground !== undefined && (typeof ct.selectionBackground !== 'string' || !HEX6_OR_8.test(ct.selectionBackground))) ||
      (ct.ansi !== undefined && (!ct.ansi || typeof ct.ansi !== 'object' || Array.isArray(ct.ansi) ||
        Object.entries(ct.ansi).some(([key, value]) => !ANSI_KEY_SET.has(key) || typeof value !== 'string' || !HEX6.test(value))))) {
    throw Error()
  }
  if (typeof theme.emailTheme.enabled !== 'boolean' ||
      !HEX6.test(theme.emailTheme.accentColor) ||
      !HEX6.test(theme.emailTheme.backgroundColor) ||
      !HEX6.test(theme.emailTheme.textColor)) throw Error()
  return theme
}

const SHARE_PREFIX = 'solstice1:'

export function exportPayload(theme: Theme, includeCss: boolean): Partial<Theme> {
  if (includeCss) return { ...theme }
  const { customCss: _omitted, ...rest } = theme
  return rest
}

export function encodeShareCode(theme: Theme, includeCss: boolean): string {
  const json = JSON.stringify(exportPayload(theme, includeCss))
  const bytes = new TextEncoder().encode(json)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return SHARE_PREFIX + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function decodeShareCode(raw: string, base: Theme): { theme: Theme; hasCss: boolean } {
  const trimmed = raw.trim()
  if (!trimmed.startsWith(SHARE_PREFIX)) throw Error('Code must start with solstice1:')
  const b64 = trimmed.slice(SHARE_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/')
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0))
  const json = new TextDecoder().decode(bytes)
  const parsedRaw = JSON.parse(json) as Record<string, unknown>
  const theme = parseDraft(json, base)
  return { theme, hasCss: typeof parsedRaw.customCss === 'string' && parsedRaw.customCss.trim().length > 0 }
}

const DIFF_LABELS: Partial<Record<keyof Theme, string>> = {
  preset: 'Preset', accentColor: 'Accent color', surfaceStyle: 'Dark surface', radius: 'Corner radius',
  font: 'UI font', monoFont: 'Monospace font', density: 'Density', sidebarMode: 'Sidebar',
  motion: 'Motion', defaultMode: 'Default scheme', palettes: 'Color palettes',
  borderStyle: 'Border style', cardElevation: 'Card elevation', buttonStyle: 'Button style',
  tableStyle: 'Table style', panelBackgroundUrl: 'Panel background', panelBackgroundDim: 'Background dim',
  panelBackgroundBlur: 'Background blur', sidebarFooter: 'Sidebar footer',
  allowUserOverrides: 'User overrides', emailTheme: 'Email template', schedules: 'Schedules',
  consoleTheme: 'Console theme', customCss: 'Custom CSS', loginLayout: 'Login layout',
  loginHeading: 'Login heading', loginSubheading: 'Login subheading', loginFooter: 'Login footer',
  loginLogoUrl: 'Login logo', loginLogoPosition: 'Logo position', loginSupportLinks: 'Support links',
  loginLinksPosition: 'Links position', loginBackgroundUrl: 'Login background',
  loginBackgroundDim: 'Background dim', loginBannerMode: 'Banner mode',
}

export function summarizeThemeDiff(current: Theme, next: Theme, includeCss = true): string[] {
  const changes: string[] = []
  for (const [key, label] of Object.entries(DIFF_LABELS) as Array<[keyof Theme, string]>) {
    if (key === 'customCss' && !includeCss) continue
    if (JSON.stringify(current[key]) !== JSON.stringify(next[key])) changes.push(label)
  }
  return changes
}

export function loadPersonalPresets(userId: string): PersonalPreset[] {
  try {
    const raw = localStorage.getItem(`solstice:theme-presets:${userId}`)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(item =>
      item && typeof item.id === 'string' && typeof item.name === 'string' && item.theme && typeof item.theme === 'object',
    ).map(item => ({ id: item.id, name: item.name, theme: parseDraft(JSON.stringify(item.theme), defaults) }))
  } catch {
    return []
  }
}

export function savePersonalPresets(userId: string, presets: PersonalPreset[]): boolean {
  try {
    localStorage.setItem(`solstice:theme-presets:${userId}`, JSON.stringify(presets))
    return true
  } catch {
    return false
  }
}

function timeline(theme: Theme) {
  return { past: [] as Theme[], current: theme, future: [] as Theme[] }
}

function move(state: ReturnType<typeof timeline>, redo: boolean) {
  const { past, current, future } = state
  if (redo && future.length) return { past: [...past, current], current: future[0], future: future.slice(1) }
  if (!redo && past.length) return { past: past.slice(0, -1), current: past[past.length - 1], future: [current, ...future] }
  return state
}

export function useThemeDraft(initial: Theme, userId: string, saving: boolean) {
  const key = `solstice:theme-draft:${userId}`
  const [published, setPublished] = useState(initial)
  const [state, setState] = useState(() => {
    try {
      const raw = localStorage.getItem(key)
      if (raw) return timeline(parseDraft(raw, initial))
    } catch { /* Ignore corrupted or unavailable storage. */ }
    return timeline(initial)
  })
  const serialized = JSON.stringify(state.current)
  const dirty = serialized !== JSON.stringify(published)
  const [recovered, setRecovered] = useState(dirty)
  const [storageError, setStorageError] = useState(false)
  const stateRef = useRef(state)

  const persist = useCallback((current: Theme, base = published) => {
    try {
      const next = JSON.stringify(current)
      if (next !== JSON.stringify(base)) localStorage.setItem(key, next)
      else localStorage.removeItem(key)
      setStorageError(false)
    } catch {
      setStorageError(true)
    }
  }, [key, published])

  const step = useCallback((redo: boolean) => {
    const next = move(stateRef.current, redo)
    if (next === stateRef.current) return
    stateRef.current = next
    setState(next)
    persist(next.current)
  }, [persist])

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (saving || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey) ||
          document.querySelector('[role="dialog"]') || (event.target instanceof HTMLInputElement && event.target.type === 'search')) return
      const code = event.key.toLowerCase()
      if (code !== 'z' && code !== 'y') return
      event.preventDefault()
      step(code === 'y' || event.shiftKey)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [saving, step])

  function edit(patch: Partial<Theme>) {
    const prev = stateRef.current
    const current = { ...prev.current, ...patch }
    if (JSON.stringify(current) === JSON.stringify(prev.current)) return
    const next = { past: [...prev.past.slice(-99), prev.current], current, future: [] }
    stateRef.current = next
    setState(next)
    persist(current)
  }

  function reset(theme = published) {
    const next = timeline(theme)
    stateRef.current = next
    setPublished(theme)
    setState(next)
    setRecovered(false)
    persist(theme, theme)
  }

  return {
    theme: state.current, edit, reset, dirty, recovered, storageError,
    undo: state.past.length ? () => step(false) : undefined,
    redo: state.future.length ? () => step(true) : undefined,
  }
}
