import { useEffect } from 'react'

import { applyThemeToDom, type ThemeConfigInput } from '@/lib/theme-utils'

export const THEME_PREVIEW_MESSAGE = 'solstice-theme-preview'
export const THEME_PREVIEW_STORAGE_KEY = 'solstice-theme-preview'
export const LOGIN_PREVIEW_MESSAGE = 'solstice-login-preview'
export const LOGIN_PREVIEW_STORAGE_KEY = 'solstice-login-preview'

export interface PreviewTheme extends ThemeConfigInput {
  mode?: 'dark' | 'light'
}

function applyPreviewTheme(theme: PreviewTheme) {
  applyThemeToDom(theme)
  if (theme.mode === 'dark' || theme.mode === 'light') {
    document.documentElement.classList.toggle('dark', theme.mode === 'dark')
  }
}

/**
 * Lives in the app shell so the Theme Editor can preview unsaved theme changes
 * inside a real panel iframe, without persisting them.
 */
export function ThemePreviewBridge() {
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('themePreview') !== '1') return

    try {
      const saved = sessionStorage.getItem(THEME_PREVIEW_STORAGE_KEY)
      if (saved) applyPreviewTheme(JSON.parse(saved) as PreviewTheme)
    } catch {
      // Ignore malformed preview state.
    }

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      if (!event.data || event.data.type !== THEME_PREVIEW_MESSAGE) return
      applyPreviewTheme((event.data.theme ?? {}) as PreviewTheme)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  return null
}
