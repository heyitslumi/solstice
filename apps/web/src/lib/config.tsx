import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import {
  LOGIN_PREVIEW_MESSAGE,
  LOGIN_PREVIEW_STORAGE_KEY,
} from '@/components/theme-preview-bridge'
import { api, type PublicConfig } from '@/lib/api'
import { useSession } from '@/lib/session'
import { applyThemeToDom, THEME_PRESETS } from '@/lib/theme-utils'

const DEFAULT_CONFIG: PublicConfig = {
  name: 'Solstice',
  tagline: 'VPS Hosting',
  language: 'en',
  icon: '/brand/mark.svg',
  banner: '',
  url: window.location.origin,
  enableRegistration: true,
  requireEmailVerification: true,
  enableSecurityKeys: true,
  allowUsernamelessLogin: false,
  captchaProvider: 'none',
  captchaSiteKey: '',
  captchaApiUrl: '',
  legalTermsUrl: '',
  legalPrivacyUrl: '',
  legalAupUrl: '',
  loginLayout: 'sunrise',
  loginHeading: '',
  loginSubheading: '',
  loginFooter: '',
  loginLogoUrl: '',
  loginLogoPosition: 'header',
  loginSupportLinks: [],
  loginLinksPosition: 'header',
  loginBackgroundUrl: '',
  loginBackgroundDim: 75,
  loginBannerMode: 'preview',
  directSsh: true,
}

interface ConfigContextValue {
  config: PublicConfig
  refreshConfig: () => Promise<void>
}

const ConfigContext = createContext<ConfigContextValue>({
  config: DEFAULT_CONFIG,
  refreshConfig: async () => {},
})

function setMetaTag(name: string, content: string, isProperty = false) {
  const attr = isProperty ? 'property' : 'name'
  let el = document.querySelector(`meta[${attr}='${name}']`) as HTMLMetaElement | null
  if (!el) {
    el = document.createElement('meta')
    el.setAttribute(attr, name)
    document.head.appendChild(el)
  }
  el.content = content
}

export function ConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<PublicConfig>(DEFAULT_CONFIG)
  const { user } = useSession()

  // A user-picked preset replaces the whole panel theme (accent, surfaces,
  // radius, font, light treatment) when user overrides are enabled.
  function applyEffectiveTheme(data: PublicConfig, userPresetId?: string | null, userId?: string | null) {
    if (new URLSearchParams(window.location.search).get('themePreview') === '1') return
    const allow = data.themeAllowUserOverrides !== false
    const preset = (allow && userPresetId && THEME_PRESETS.find((p) => p.id === userPresetId)) || null
    let userUi: { density?: 'compact' | 'comfortable'; sidebarMode?: 'default' | 'slim' } = {}
    if (allow && userId) {
      try {
        const raw = localStorage.getItem(`solstice:user-ui:${userId}`)
        if (raw) userUi = JSON.parse(raw)
      } catch {
        // ignore invalid local override
      }
    }
    applyThemeToDom({
      accentColor: preset?.accentColor ?? data.themeAccentColor,
      surfaceStyle: preset?.surfaceStyle ?? data.themeSurfaceStyle,
      lightStyle: preset?.lightStyle,
      palettes: preset ? undefined : data.themePalettes,
      density: userUi.density ?? data.themeDensity,
      radius: preset?.radius ?? data.themeRadius,
      font: preset?.font ?? data.themeFont,
      monoFont: data.themeMonoFont,
      sidebarMode: userUi.sidebarMode ?? data.themeSidebarMode,
      motion: data.themeMotion,
      borderStyle: data.themeBorderStyle,
      cardElevation: data.themeCardElevation,
      buttonStyle: data.themeButtonStyle,
      tableStyle: data.themeTableStyle,
      panelBackgroundUrl: data.themePanelBackgroundUrl,
      panelBackgroundDim: data.themePanelBackgroundDim,
      panelBackgroundBlur: data.themePanelBackgroundBlur,
      sidebarFooter: data.themeSidebarFooter,
      customCss: data.themeCustomCss,
    })
  }

  // Server-forced light/dark wins; otherwise the local stored/device choice
  // (managed by useTheme) stays in charge of the .dark class.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('themePreview') === '1') return
    const mode = user?.themeMode
    if (mode === 'light' || mode === 'dark') {
      document.documentElement.classList.toggle('dark', mode === 'dark')
    }
  }, [user?.themeMode])

  async function refreshConfig() {
    const res = await api.config()
    if (res.ok && res.data) {
      let nextConfig = res.data
      if (new URLSearchParams(window.location.search).get('preview') === '1') {
        try {
          const saved = sessionStorage.getItem(LOGIN_PREVIEW_STORAGE_KEY)
          if (saved) nextConfig = { ...nextConfig, ...(JSON.parse(saved) as Partial<PublicConfig>) }
        } catch {
          // Ignore malformed preview state.
        }
      }
      setConfig(nextConfig)
      document.title = res.data.name || 'Solstice'
      if (res.data.icon) {
        let link = document.querySelector("link[rel*='icon']") as HTMLLinkElement | null
        if (!link) {
          link = document.createElement('link')
          link.rel = 'icon'
          document.head.appendChild(link)
        }
        link.href = res.data.icon
      }
      if (res.data.name) {
        setMetaTag('og:site_name', res.data.name, true)
        setMetaTag('og:title', res.data.name, true)
        setMetaTag('twitter:title', res.data.name)
      }
      if (res.data.url) {
        setMetaTag('og:url', res.data.url, true)
      }
      if (res.data.metaDescription) {
        setMetaTag('description', res.data.metaDescription)
        setMetaTag('og:description', res.data.metaDescription, true)
        setMetaTag('twitter:description', res.data.metaDescription)
      }
      if (res.data.metaPreviewImage) {
        setMetaTag('og:image', res.data.metaPreviewImage, true)
        setMetaTag('og:image:secure_url', res.data.metaPreviewImage, true)
        setMetaTag('twitter:image', res.data.metaPreviewImage)
      }
      if (res.data.metaTwitterCard) {
        setMetaTag('twitter:card', res.data.metaTwitterCard)
      }
      if (res.data.metaThemeColor) {
        setMetaTag('theme-color', res.data.metaThemeColor)
      }
      if (res.data.metaAllowIndexing !== undefined) {
        setMetaTag('robots', res.data.metaAllowIndexing ? 'index, follow' : 'noindex, nofollow')
      }
    }
  }

  // Panel theme + user preset override, re-applied whenever either arrives.
  useEffect(() => {
    applyEffectiveTheme(config, user?.themePreset, user?.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, user?.themePreset, user?.id])

  useEffect(() => {
    void refreshConfig()
  }, [])

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('preview') !== '1') return
    const apply = (patch: Partial<PublicConfig>) => {
      setConfig((previous) => ({ ...previous, ...patch }))
    }
    try {
      const saved = sessionStorage.getItem(LOGIN_PREVIEW_STORAGE_KEY)
      if (saved) apply(JSON.parse(saved) as Partial<PublicConfig>)
    } catch {
      // Ignore malformed preview state.
    }
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      if (!event.data || event.data.type !== LOGIN_PREVIEW_MESSAGE) return
      apply((event.data.config ?? {}) as Partial<PublicConfig>)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  return (
    <ConfigContext.Provider value={{ config, refreshConfig }}>
      {children}
    </ConfigContext.Provider>
  )
}

export function useAppConfig() {
  return useContext(ConfigContext)
}
