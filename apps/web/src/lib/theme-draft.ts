import { useCallback, useEffect, useRef, useState } from 'react'
import type { AdminThemeSettings as Theme, ThemePalette } from './api'
import { paletteLabels } from './theme-utils'

export const defaults: Theme = {
  preset: 'solstice', accentColor: '#fd9d1e', surfaceStyle: 'midnight', radius: 'default',
  font: 'geist', customCss: '', defaultMode: 'dark', density: 'comfortable', palettes: {},
  loginLayout: 'sunrise', loginHeading: '', loginSubheading: '', loginFooter: '',
  loginLogoUrl: '', loginLogoPosition: 'header', loginSupportLinks: [], loginLinksPosition: 'header',
  loginBackgroundUrl: '', loginBackgroundDim: 75, loginBannerMode: 'preview',
}

// Read legacy partial exports without letting file metadata become part of a publish.
export function parseDraft(text: string, base: Theme): Theme {
  const input = JSON.parse(text)
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error()
  const fields = Object.entries(input).filter(([key]) => Object.hasOwn(defaults, key))
  if (!fields.length || fields.some(([key, value]) => typeof value !== typeof defaults[key as keyof Theme])) throw Error()
  const theme: Theme = { ...base, ...Object.fromEntries(fields) }
  if (!/^#[a-f0-9]{6}$/i.test(theme.accentColor) ||
      !['compact', 'comfortable'].includes(theme.density) ||
      !['split', 'flat', 'panels', 'centered', 'sunrise'].includes(theme.loginLayout) ||
      !['image', 'preview'].includes(theme.loginBannerMode) ||
      ![theme.loginLogoPosition, theme.loginLinksPosition].every(v => ['header', 'aboveForm'].includes(v)) ||
      theme.loginBackgroundDim < 0 || theme.loginBackgroundDim > 100 ||
      !Array.isArray(theme.loginSupportLinks) || theme.loginSupportLinks.length > 4 ||
      theme.loginSupportLinks.some(link => typeof link?.label !== 'string' || typeof link.url !== 'string') ||
      !theme.palettes || Array.isArray(theme.palettes)) throw Error()
  for (const [mode, colors] of Object.entries(theme.palettes)) {
    if (!['light', 'dark'].includes(mode) || !colors || typeof colors !== 'object' || Array.isArray(colors) ||
        Object.entries(colors).some(([key, value]) => !Object.hasOwn(paletteLabels, key as keyof ThemePalette) ||
          typeof value !== 'string' || !/^#[a-f0-9]{6}$/i.test(value))) throw Error()
  }
  return theme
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
