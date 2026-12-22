import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ClockCounterClockwise,
  ArrowLeft,
  Check,
  Code,
  DeviceMobile,
  DeviceTablet,
  DownloadSimple,
  Eye,
  Layout,
  MagnifyingGlass,
  Monitor,
  Moon,
  PaintBrush,
  Palette,
  Plus,
  Sparkle,
  Sun,
  TextAa,
  Trash,
  UploadSimple,
} from '@phosphor-icons/react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { useDirtyForm } from '@/components/unsaved-changes-provider'
import { ThemePaletteEditor } from '@/components/theme-palette'
import { useSession } from '@/lib/session'
import { useInventory } from '@/lib/use-inventory'
import { defaults, parseDraft, useThemeDraft } from '@/lib/theme-draft'

import {
  LOGIN_PREVIEW_MESSAGE,
  LOGIN_PREVIEW_STORAGE_KEY,
  THEME_PREVIEW_MESSAGE,
  THEME_PREVIEW_STORAGE_KEY,
  type PreviewTheme,
} from '@/components/theme-preview-bridge'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import {
  api,
  type LoginBannerMode,
  type AdminThemeSettings,
  type ThemeVersion,
  type ThemePalette,
  type LoginLayout,
  type LoginPosition,
  type LoginSupportIcon,
  type LoginSupportLink,
} from '@/lib/api'
import { useAppConfig } from '@/lib/config'
import {
  contrastRatio,
  THEME_PRESETS,
  type ThemePreset,
} from '@/lib/theme-utils'
import { cn } from '@/lib/utils'

const POPULAR_ACCENTS = [
  { label: 'Ember Orange', hex: '#fd9d1e' },
  { label: 'Gold Sun', hex: '#ffc01b' },
  { label: 'Cyan Neon', hex: '#06b6d4' },
  { label: 'Electric Blue', hex: '#3b82f6' },
  { label: 'Emerald Green', hex: '#10b981' },
  { label: 'Amethyst Purple', hex: '#a855f7' },
  { label: 'Crimson Rose', hex: '#f43f5e' },
  { label: 'OLED White', hex: '#ffffff' },
]

const SURFACE_STYLES = [
  {
    id: 'midnight',
    title: 'Charcoal Black',
    desc: 'Near-black neutral surfaces (default)',
    bg: '#050505',
    surface: '#0e0e0e',
    border: '#242424',
  },
  {
    id: 'oled',
    title: 'Pitch OLED Black',
    desc: 'Pure #000000 high-contrast black for AMOLED displays',
    bg: '#000000',
    surface: '#0a0a0a',
    border: '#222222',
  },
  {
    id: 'slate',
    title: 'Cool Slate',
    desc: 'Balanced blue-gray slate tone with modern contrast',
    bg: '#0b1120',
    surface: '#131c31',
    border: '#29354d',
  },
  {
    id: 'zinc',
    title: 'Neutral Zinc',
    desc: 'Industrial neutral dark charcoal without chromatic tint',
    bg: '#09090b',
    surface: '#121215',
    border: '#27272a',
  },
]

const RADIUS_OPTIONS = [
  { id: 'sharp', label: 'Sharp', desc: '4px / Technical & compact', controlRadius: '4px' },
  { id: 'default', label: 'Modern', desc: '10px / Balanced standard', controlRadius: '10px' },
  { id: 'round', label: 'Round', desc: '14px / Soft & friendly', controlRadius: '14px' },
  { id: 'pill', label: 'Pill', desc: 'Full pill controls', controlRadius: '9999px' },
]

const FONT_OPTIONS = [
  { id: 'geist', label: 'Geist Variable', desc: 'Default modern technical typeface' },
  { id: 'inter', label: 'Inter', desc: 'Popular neutral UI font' },
  { id: 'roboto', label: 'Roboto', desc: 'Clean geometric curves' },
  { id: 'system', label: 'System Default', desc: 'Native OS font stack' },
  { id: 'mono', label: 'Geist Mono', desc: 'Monospaced developer styling' },
]

const LOGIN_LAYOUTS: Array<{ id: LoginLayout; title: string; desc: string }> = [
  { id: 'split', title: 'Split', desc: 'Form left, dashboard preview right' },
  { id: 'centered', title: 'Centered card', desc: 'Framed card on ambient background' },
  { id: 'panels', title: 'Panels', desc: 'Centered card split with preview' },
  { id: 'flat', title: 'Flat', desc: 'Minimal form, no card or preview' },
  { id: 'sunrise', title: 'Sunrise', desc: 'Black form with a sunset panel' },
]

type ThemeCategoryId = 'history' | 'presets' | 'colors' | 'login' | 'typography' | 'css'
type ThemeSectionId = 'history' | 'presets' | 'login' | 'accent' | 'surface' | 'geometry' | 'css'
type PreviewPage = 'panel' | 'login'
type PreviewViewport = 'desktop' | 'tablet' | 'mobile'

const THEME_CATEGORIES: Array<{
  id: ThemeCategoryId
  label: string
  description: string
  icon: typeof Sparkle
}> = [
  {
    id: 'presets',
    label: 'Presets',
    description: 'Start from a ready-made look, then fine-tune it below.',
    icon: Sparkle,
  },
  {
    id: 'colors',
    label: 'Colours & surfaces',
    description: 'Edit each scheme separately. Changes appear in the preview.',
    icon: Palette,
  },
  {
    id: 'login',
    label: 'Login page',
    description: 'Choose how the sign-in page looks before anyone signs in.',
    icon: Layout,
  },
  {
    id: 'typography',
    label: 'Typography & shape',
    description: 'Density, corner radius, font and default appearance.',
    icon: TextAa,
  },
  {
    id: 'css',
    label: 'Custom CSS',
    description: 'Append custom styles directly to the panel head.',
    icon: Code,
  },
  { id: 'history', label: 'History', description: 'Restore one of the last 10 published themes as a draft.', icon: ClockCounterClockwise },
]

const THEME_SECTIONS: Array<{
  id: ThemeSectionId
  category: ThemeCategoryId
  keywords: string
}> = [
  { id: 'history', category: 'history', keywords: 'versions restore published' },
  { id: 'presets', category: 'presets', keywords: 'theme presets one-click visual styles sunset cyberpunk emerald nordic oled rose amethyst' },
  { id: 'login', category: 'login', keywords: 'login page layout sign in split centered card panels flat sunrise preview' },
  { id: 'accent', category: 'colors', keywords: 'contrast text links background light dark surface accent color colour hex palette ember gold cyan blue green purple rose oled' },
  { id: 'surface', category: 'colors', keywords: 'dark surface styling midnight oled black slate zinc background' },
  { id: 'geometry', category: 'typography', keywords: 'compact comfortable density geometry typography corner radius typeface font default color scheme dark light system' },
  { id: 'css', category: 'css', keywords: 'custom css overrides styles snippets scrollbar glow header' },
]

const LOGIN_LINK_ICON_OPTIONS: Array<{ value: LoginSupportIcon | ''; label: string }> = [
  { value: '', label: 'No icon' },
  { value: 'link', label: 'Link' },
  { value: 'docs', label: 'Docs' },
  { value: 'status', label: 'Status' },
  { value: 'discord', label: 'Discord' },
  { value: 'github', label: 'GitHub' },
  { value: 'mail', label: 'Mail' },
]

const LOGIN_POSITION_OPTIONS: Array<{ value: LoginPosition; label: string }> = [
  { value: 'header', label: 'Top bar' },
  { value: 'aboveForm', label: 'Above the form' },
]

const LOGIN_BANNER_MODE_OPTIONS: Array<{ value: LoginBannerMode; label: string }> = [
  { value: 'preview', label: 'Dashboard preview' },
  { value: 'image', label: 'Custom image' },
]

const inputClass =
  'h-9 w-full rounded-control border border-border bg-surface-2/50 px-3 text-[12px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none'

function pushLoginPreview(
  iframe: HTMLIFrameElement | null | undefined,
  serialized: string,
) {
  if (!iframe) return
  try {
    sessionStorage.setItem(LOGIN_PREVIEW_STORAGE_KEY, serialized)
  } catch {
    // sessionStorage can be unavailable in private modes; postMessage still works.
  }
  iframe.contentWindow?.postMessage(
    { type: LOGIN_PREVIEW_MESSAGE, config: JSON.parse(serialized) },
    window.location.origin,
  )
}

const PREVIEW_VIEWPORTS: Record<PreviewViewport, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 834, height: 900 },
  mobile: { width: 390, height: 844 },
}

function PreviewFrame({
  src,
  title,
  viewport,
  frameKey,
  iframeRef,
  onLoad,
}: {
  src: string
  title: string
  viewport: PreviewViewport
  frameKey: string
  iframeRef?: RefObject<HTMLIFrameElement | null>
  onLoad?: () => void
}) {
  const frameRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0.4)
  const size = PREVIEW_VIEWPORTS[viewport]

  useEffect(() => {
    const el = frameRef.current
    if (!el) return
    const measure = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setScale(Math.min(1, el.clientWidth / size.width, el.clientHeight / size.height))
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [size.width, size.height])

  return (
    <div ref={frameRef} className="flex h-full w-full items-center justify-center overflow-hidden">
      <div
        className="relative shrink-0 overflow-hidden rounded-control border border-border bg-bg shadow-lg"
        style={{
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
        }}
      >
        <iframe
          ref={iframeRef}
          key={frameKey}
          src={src}
          title={title}
          tabIndex={-1}
          aria-hidden="true"
          onLoad={onLoad}
          className="pointer-events-none absolute top-0 left-0 origin-top-left border-0"
          style={{ width: size.width, height: size.height, transform: `scale(${scale})` }}
        />
      </div>
    </div>
  )
}

function LivePreview({ page, viewport, refreshKey, mode, theme }: {
  page: PreviewPage
  viewport: PreviewViewport
  refreshKey: number
  mode: 'dark' | 'light'
  theme: AdminThemeSettings
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const login = page === 'login'
  const { loginLayout, accentColor, surfaceStyle, radius, font, customCss, palettes, density, ...rest } = theme
  const serialized = JSON.stringify({ accentColor, surfaceStyle, radius, font, customCss, palettes, density,
    mode: login ? 'dark' : mode } satisfies PreviewTheme)
  const loginConfig = login ? JSON.stringify({ ...rest, loginLayout }) : ''

  function send() {
    const iframe = iframeRef.current
    if (!iframe) return
    if (loginConfig) pushLoginPreview(iframe, loginConfig)
    try {
      sessionStorage.setItem(THEME_PREVIEW_STORAGE_KEY, serialized)
    } catch { /* The live message still works without storage. */ }
    iframe.contentWindow?.postMessage({ type: THEME_PREVIEW_MESSAGE, theme: JSON.parse(serialized) }, location.origin)
  }
  useEffect(send, [serialized, loginConfig])

  return (
    <PreviewFrame
      src={login ? `/login?preview=1&themePreview=1&layout=${loginLayout}` : '/dashboard?themePreview=1'}
      title={login ? 'Login page preview' : 'Panel preview'}
      viewport={viewport}
      frameKey={`${page}-${viewport}-${refreshKey}`}
      iframeRef={iframeRef}
      onLoad={send}
    />
  )
}

function LoginLayoutPreview({ layout, accentColor }: { layout: LoginLayout; accentColor: string }) {
  const lines = (
    <>
      <span className="block h-2 w-1/2 rounded-full bg-white/65" />
      <span className="block h-1.5 w-full rounded-full bg-white/15" />
      <span className="block h-1.5 w-4/5 rounded-full bg-white/15" />
      <span className="mt-1.5 block h-3 w-full rounded-[3px]" style={{ backgroundColor: accentColor }} />
    </>
  )
  const preview = (
    <div className="relative h-full flex-1 overflow-hidden bg-[linear-gradient(135deg,#3b1d08,#9a4a06_50%,#ffb640)]">
      <div className="absolute top-[24%] left-[10%] h-[64%] w-[90%] rounded-l-[4px] border border-r-0 border-white/20 bg-[#0e1420]" />
    </div>
  )

  if (layout === 'split') {
    return (
      <div className="flex h-24 w-full overflow-hidden rounded-md border border-white/[0.08] bg-[#0e1420]">
        <div className="flex w-1/2 items-center justify-center p-3">
          <div className="flex w-full flex-col gap-1.5">{lines}</div>
        </div>
        {preview}
      </div>
    )
  }

  if (layout === 'panels') {
    return (
      <div className="flex h-24 w-full items-center justify-center overflow-hidden rounded-md border border-white/[0.08] bg-[#0e1420] p-2">
        <div className="flex h-full w-[92%] overflow-hidden rounded border border-white/15 bg-[#141c2b]">
          <div className="flex w-1/2 items-center justify-center p-2">
            <div className="flex w-full flex-col gap-1.5">{lines}</div>
          </div>
          {preview}
        </div>
      </div>
    )
  }

  if (layout === 'sunrise') {
    return (
      <div className="flex h-24 w-full overflow-hidden rounded-md border border-white/[0.08] bg-black">
        <div className="flex w-1/2 items-center justify-center p-3">
          <div className="flex w-full flex-col gap-1.5">{lines}</div>
        </div>
        <div className="m-1.5 flex flex-1 flex-col items-center justify-end overflow-hidden rounded-[6px] bg-[linear-gradient(to_bottom,#ffe7c2_0%,#fba64a_16%,#e0620d_34%,#7a2a07_54%,#1f0a02_72%,#000_90%)] p-2 pb-3">
          <span className="block h-1.5 w-6 rounded-full bg-white/80" />
          <span className="mt-1.5 block h-1.5 w-full rounded-full bg-white/50" />
          <span className="mt-1 block h-1 w-3/4 rounded-full bg-white/25" />
        </div>
      </div>
    )
  }

  if (layout === 'centered') {
    return (
      <div className="flex h-24 w-full items-center justify-center overflow-hidden rounded-md border border-white/[0.08] bg-[#0e1420] p-2">
        <div className="flex w-[58%] flex-col gap-1.5 rounded-md border border-white/15 bg-[#141c2b] p-2.5">
          {lines}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-24 w-full items-center justify-center overflow-hidden rounded-md border border-white/[0.08] bg-[#0e1420] p-2">
      <div className="flex w-[58%] flex-col gap-1.5">{lines}</div>
    </div>
  )
}

const CSS_SNIPPETS = [
  {
    label: 'Button Glow',
    code: `/* Subtle glow on primary buttons */\nbutton[data-variant="primary"]:hover {\n  box-shadow: 0 0 16px var(--accent);\n}`,
  },
  {
    label: 'Thin Scrollbars',
    code: `/* Sleek custom scrollbars */\n::-webkit-scrollbar {\n  width: 6px;\n  height: 6px;\n}\n::-webkit-scrollbar-thumb {\n  background: var(--border-strong);\n  border-radius: 9999px;\n}`,
  },
  {
    label: 'Frosted Glass Header',
    code: `/* Frosted glass header effect */\nheader {\n  backdrop-filter: blur(12px) !important;\n  background-color: color-mix(in oklab, var(--surface) 80%, transparent) !important;\n}`,
  },
]

export function AdminThemePage() {
  const { user } = useSession()
  const { data, loading, loadError, refresh } = useInventory(api.adminSettings)
  if (!data?.theme || !user) return (
    <main className="mx-auto max-w-lg space-y-4 p-6">
      <Link to="/admin" className="text-sm text-accent-text">Back to admin</Link>
      <h1 className="font-semibold">Theme editor</h1>
      {loading ? <p role="status">Loading theme…</p> : <>
        <Alert tone="danger">Could not load theme settings. {loadError}</Alert>
        <Button onClick={refresh} size="sm">Retry</Button>
      </>}
    </main>
  )
  return <Editor key={user.id} userId={user.id} initial={{ ...defaults, ...data.theme }} versions={data.themeHistory ?? []} />
}

function Editor({ initial, versions, userId }: {
  initial: AdminThemeSettings; versions: ThemeVersion[]; userId: string
}) {
  const { refreshConfig } = useAppConfig()
  const [saving, setSaving] = useState(false)
  const [history, setHistory] = useState(versions)
  const [error, setError] = useState<string | null>(null)
  const [resetDialogOpen, setResetDialogOpen] = useState(false)
  const { theme, dirty, recovered, storageError, reset, edit, undo, redo } = useThemeDraft(initial, userId, saving)
  useDirtyForm(dirty)
  const { preset, accentColor, surfaceStyle, radius, font, customCss, defaultMode, density, palettes,
    loginLayout, loginHeading, loginSubheading, loginFooter, loginLogoUrl, loginLogoPosition, loginSupportLinks,
    loginLinksPosition, loginBackgroundUrl, loginBackgroundDim, loginBannerMode } = theme
  const [previewMode, setPreviewMode] = useState<'dark' | 'light'>(() => document.documentElement.classList.contains('dark') ? 'dark' : 'light')
  const [activeCategory, setActiveCategory] = useState<ThemeCategoryId>('presets')
  const [query, setQuery] = useState('')
  const [previewPage, setPreviewPage] = useState<PreviewPage>('panel')
  const [previewViewport, setPreviewViewport] = useState<PreviewViewport>(() => window.innerWidth < 768 ? 'mobile' : 'desktop')
  const [previewRefresh, setPreviewRefresh] = useState(0)
  const [mobilePreview, setMobilePreview] = useState(false)
  const [width, setWidth] = useState(400)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const settings = useRef<HTMLElement>(null)
  const dark = SURFACE_STYLES.find(style => style.id === surfaceStyle) ?? SURFACE_STYLES[0]
  const standard = accentColor.toLowerCase() === defaults.accentColor
  const darkAccent = contrastRatio(accentColor, '#000000') < 1.5 ? defaults.accentColor : accentColor
  const colors: ThemePalette = previewMode === 'dark' ? {
    bg: dark.bg, surface: dark.surface, border: dark.border, fg: '#fafafa', 'fg-muted': '#a3a3a3',
    accent: darkAccent, 'accent-fg': '#1a0d02', 'accent-text': standard ? '#fdba4d' : darkAccent, ...palettes.dark,
  } : {
    bg: '#faf9f7', surface: '#ffffff', border: '#e6e1da', fg: '#17120d', 'fg-muted': '#5f574e',
    accent: standard ? '#f97316' : contrastRatio(accentColor, '#ffffff') < 1.5 ? defaults.accentColor : accentColor,
    'accent-fg': '#ffffff', 'accent-text': '#b8480a', ...palettes.light,
  }
  function changePalette(patch: Partial<ThemePalette>) {
    edit({ preset: 'custom', palettes: { ...palettes, [previewMode]: { ...palettes[previewMode], ...patch } } })
  }
  function resize(next: number) {
    setWidth(Math.max(320, Math.min(620, next)))
  }
  function setLoginSupportLinks(update: (links: LoginSupportLink[]) => LoginSupportLink[]) {
    edit({ loginSupportLinks: update(loginSupportLinks) })
  }
  function handleSelectPreset(p: ThemePreset) {
    edit({ preset: p.id, accentColor: p.accentColor, surfaceStyle: p.surfaceStyle, radius: p.radius, font: p.font, palettes: {} })
  }
  function handleResetDefaults() {
    edit(defaults)
    setResetDialogOpen(false)
  }
  async function publish() {
    setSaving(true)
    setError(null)
    const result = await api.adminUpdateThemeSettings(theme)
    if (result.ok) {
      reset(result.data.theme)
      setHistory(result.data.themeHistory)
      await refreshConfig()
    } else setError(result.error.message || 'Could not publish theme.')
    setSaving(false)
  }
  function handleExportJson() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(theme, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `panel-theme-${preset}.json`
    link.click()
    URL.revokeObjectURL(url)
  }
  async function handleImportJson(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    event.target.value = ''
    try {
      edit(parseDraft(await file.text(), theme))
      setError(null)
    } catch {
      setError('Invalid theme file. Choose a Solstice theme JSON export.')
    }
  }

  const search = query.trim().toLowerCase()
  const visibleSections = THEME_SECTIONS.filter((section) =>
    search
      ? `${section.id} ${THEME_CATEGORIES.find((category) => category.id === section.category)?.label ?? ''} ${section.keywords}`
          .toLowerCase()
          .includes(search)
      : section.category === activeCategory,
  )
  const showSection = (id: ThemeSectionId) => visibleSections.some((section) => section.id === id)
  const activeMeta = THEME_CATEGORIES.find((category) => category.id === activeCategory) ?? THEME_CATEGORIES[0]
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-bg font-sans text-fg antialiased">
      <input
        type="file"
        ref={fileInputRef}
        accept=".json,application/json"
        className="hidden"
        onChange={handleImportJson}
      />

      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2">
        <Button asChild variant="ghost" size="icon">
          <Link to="/admin" aria-label="Back to admin" title="Back to admin"><ArrowLeft size={18} /></Link>
        </Button>
        <div className="mr-auto min-w-0">
          <h1 className="text-sm font-semibold">Theme editor</h1>
          <p role="status" className="text-xs text-fg-muted">{dirty ? recovered ? 'Draft recovered' : 'Unsaved changes' : 'Published'}</p>
        </div>
        <div className="flex items-center gap-1 max-sm:order-last max-sm:w-full" inert={saving}>
          <Button size="icon" variant="ghost" aria-label="Undo" title="Undo (Ctrl/⌘ Z)" disabled={!undo} onClick={undo}><ArrowCounterClockwise size={16} /></Button>
          <Button size="icon" variant="ghost" aria-label="Redo" title="Redo (Ctrl/⌘ Shift Z)" disabled={!redo} onClick={redo}><ArrowClockwise size={16} /></Button>
          <span className="mx-1 h-4 w-px bg-border max-sm:hidden" />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            className="gap-1.5 px-2 text-xs"
            title="Import theme"
          >
            <UploadSimple size={15} />
            <span className="hidden sm:inline">Import</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleExportJson}
            className="gap-1.5 px-2 text-xs"
            title="Export theme"
          >
            <DownloadSimple size={15} />
            <span className="hidden sm:inline">Export</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setResetDialogOpen(true)}
            className="gap-1.5 px-2 text-xs"
            title="Reset defaults"
          >
            <ArrowClockwise size={15} />
            <span className="hidden md:inline">Reset</span>
          </Button>
          <Button size="sm" variant="ghost" className="ml-auto px-2 text-xs" disabled={!dirty}
            onClick={() => { reset(); setError(null) }}>Discard changes</Button>
        </div>
        <Button size="sm" disabled={saving || !dirty} onClick={publish}>{saving ? 'Publishing…' : 'Publish theme'}</Button>
      </header>
      {error && <Alert tone="danger">{error}</Alert>}
      {storageError && <Alert tone="danger">Browser storage unavailable. Export your draft before leaving.</Alert>}
      <div className="grid grid-cols-2 border-b border-border bg-surface lg:hidden">
        {['Settings', 'Preview'].map((label, index) => (
          <button key={label} aria-pressed={mobilePreview === Boolean(index)} onClick={() => setMobilePreview(Boolean(index))}
            className="border-b-2 border-transparent py-2.5 text-[13px] font-medium text-fg-muted aria-pressed:border-accent aria-pressed:text-fg">{label}</button>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row" inert={saving}>
        {/* Category Sidebar */}
        <aside className={cn('flex w-full shrink-0 flex-col border-b border-border bg-surface lg:w-[200px] lg:border-r lg:border-b-0', mobilePreview && 'max-lg:hidden')}>
          <div className="border-b border-border p-3">
            <label className="relative block">
              <MagnifyingGlass
                size={15}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-subtle"
              />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search settings"
                aria-label="Search theme settings"
                className="h-9 w-full rounded-control border border-border bg-surface-2/50 pr-3 pl-9 text-[12px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
              />
            </label>
          </div>

          <nav
            aria-label="Theme categories"
            className="flex flex-row gap-1 overflow-x-auto p-2 lg:flex-1 lg:flex-col lg:overflow-y-auto"
          >
            {THEME_CATEGORIES.map((category) => {
              const Icon = category.icon
              const isSelected = !search && activeCategory === category.id
              return (
                <button
                  key={category.id}
                  type="button"
                  aria-current={isSelected ? 'page' : undefined}
                  onClick={() => {
                    setActiveCategory(category.id)
                    setQuery('')
                    setPreviewPage(category.id === 'login' ? 'login' : 'panel')
                  }}
                  className={cn(
                    'flex shrink-0 items-center gap-2.5 rounded-control px-2.5 py-2 text-left text-[12px] whitespace-nowrap transition-colors lg:w-full',
                    isSelected
                      ? 'bg-accent/12 font-semibold text-fg'
                      : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
                  )}
                >
                  <Icon size={15} className={isSelected ? 'text-accent-text' : 'text-fg-subtle'} />
                  {category.label}
                </button>
              )
            })}
          </nav>
        </aside>

        {/* Settings Column */}
        <aside ref={settings} style={{ '--editor-width': `${width}px` } as React.CSSProperties}
          className={cn('flex min-h-0 w-full flex-1 flex-col bg-surface lg:w-[min(var(--editor-width),45vw)] lg:flex-none', mobilePreview && 'max-lg:hidden')}>
          <div className="shrink-0 border-b border-border px-5 pt-4 pb-3">
            <h2 className="text-[16px] font-semibold tracking-tight text-fg">
              {search ? 'Search results' : activeMeta.label}
            </h2>
            <p className="mt-0.5 text-[12px] leading-relaxed text-fg-subtle">
              {search ? `Settings matching “${query.trim()}”.` : activeMeta.description}
            </p>
          </div>

          <div key={activeCategory} className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 [overflow-wrap:anywhere] [&_input]:min-w-0">
            {showSection('history') && <div className="divide-y divide-border text-[13px]">
              {!history.length && <p className="text-fg-muted">Previous versions will appear after you publish a change.</p>}
              {history.map((version, i) => (
                <div key={version.publishedAt ?? i} className="flex items-center justify-between gap-2 py-3">
                  <div>
                    <p className="font-medium">{version.publishedAt ? new Date(version.publishedAt).toLocaleString() : 'Original theme'}</p>
                    <p className="mt-1 text-xs text-fg-muted">{THEME_PRESETS.find(p => p.id === version.theme.preset)?.name ?? 'Custom'} · {version.theme.density}</p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => { edit(version.theme); setQuery(''); setActiveCategory('presets') }}>Restore</Button>
                </div>
              ))}
            </div>}
            {visibleSections.length === 0 ? (
              <div className="rounded-control border border-dashed border-border bg-bg/40 p-6 text-center text-[13px] text-fg-subtle">
                No settings match “{query.trim()}”.
              </div>
            ) : null}

            {/* Presets Gallery */}
            <div
              className={cn(
                'rounded-control border border-border bg-bg/40 p-4',
                !showSection('presets') && 'hidden',
              )}
            >
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sparkle size={18} className="text-accent-text" />
                  <h2 className="text-[15px] font-semibold text-fg">Theme Presets</h2>
                </div>
                <span className="text-[11px] text-fg-subtle">One-click visual styles</span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {THEME_PRESETS.map((p) => {
                  const isSelected = preset === p.id
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleSelectPreset(p)}
                      className={cn(
                        'flex flex-col items-start rounded-control border p-3 text-left transition-all',
                        isSelected
                          ? 'border-accent bg-accent/10 shadow-sm ring-1 ring-accent/50'
                          : 'border-border bg-surface-2/40 hover:border-border-strong hover:bg-surface-2',
                      )}
                    >
                      <div className="flex w-full items-center justify-between">
                        <span className="font-semibold text-[13px] text-fg">{p.name}</span>
                        <div className="flex items-center gap-1.5">
                          <span
                            className="size-3.5 rounded-full border border-black/30 shadow-sm"
                            style={{ backgroundColor: p.accentColor }}
                          />
                          {isSelected && <Check size={14} className="text-accent-text font-bold" />}
                        </div>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-fg-subtle">
                        {p.description}
                      </p>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Login Page Layout */}
            <div
              className={cn(
                'rounded-control border border-border bg-bg/40 p-4',
                !showSection('login') && 'hidden',
              )}
            >
              <div className="mb-3 flex items-center gap-2">
                <Eye size={16} className="text-accent-text" />
                <span className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">
                  Layout
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {LOGIN_LAYOUTS.map((layout) => {
                  const isSelected = loginLayout === layout.id
                  return (
                    <button
                      key={layout.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => {
                        edit({ loginLayout: layout.id })
                        setPreviewPage('login')
                      }}
                      className="group flex flex-col text-left"
                    >
                      <div
                        className={cn(
                          'rounded-control border p-2 transition-all',
                          isSelected
                            ? 'border-accent bg-accent/10 ring-1 ring-accent/50'
                            : 'border-border bg-surface-2/40 group-hover:border-border-strong group-hover:bg-surface-2',
                        )}
                      >
                        <LoginLayoutPreview layout={layout.id} accentColor={palettes.dark?.accent ?? accentColor} />
                      </div>
                      <span
                        className={cn(
                          'mt-2 text-[12px]',
                          isSelected ? 'font-semibold text-fg' : 'font-medium text-fg-muted',
                        )}
                      >
                        {layout.title}
                      </span>
                      <span className="mt-0.5 text-[11px] leading-snug text-fg-subtle">
                        {layout.desc}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Login Texts */}
            <div
              className={cn(
                'rounded-control border border-border bg-bg/40 p-4',
                !showSection('login') && 'hidden',
              )}
            >
              <h3 className="mb-3 text-[11px] font-medium tracking-wider text-fg-subtle uppercase">
                Texts
              </h3>
              <div className="flex flex-col gap-3.5">
                <label className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-medium text-fg">Heading</span>
                  <input
                    className={inputClass}
                    maxLength={80}
                    value={loginHeading}
                    onChange={(event) => edit({ loginHeading: event.target.value })}
                    placeholder="Sign in to Solstice"
                  />
                  <span className="text-[11px] leading-snug text-fg-subtle">
                    Shown above the form on the sign-in screen. Leave blank for the default.
                  </span>
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-medium text-fg">Subheading</span>
                  <input
                    className={inputClass}
                    maxLength={200}
                    value={loginSubheading}
                    onChange={(event) => edit({ loginSubheading: event.target.value })}
                    placeholder="Access your servers, snapshots and network allocations."
                  />
                  <span className="text-[11px] leading-snug text-fg-subtle">
                    A line under the heading. Leave blank for the default.
                  </span>
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-medium text-fg">Footer line</span>
                  <input
                    className={inputClass}
                    maxLength={200}
                    value={loginFooter}
                    onChange={(event) => edit({ loginFooter: event.target.value })}
                    placeholder="For example: Managed by the Acme ops team."
                  />
                  <span className="text-[11px] leading-snug text-fg-subtle">
                    A plain line shown under the form.
                  </span>
                </label>
              </div>
            </div>

            {/* Login Background & Logo */}
            <div
              className={cn(
                'rounded-control border border-border bg-bg/40 p-4',
                !showSection('login') && 'hidden',
              )}
            >
              <h3 className="mb-3 text-[11px] font-medium tracking-wider text-fg-subtle uppercase">
                Background &amp; logo
              </h3>
              <div className="flex flex-col gap-3.5">
                <div>
                  <span className="text-[12px] font-medium text-fg">Banner</span>
                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    {LOGIN_BANNER_MODE_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={loginBannerMode === option.value}
                        onClick={() => edit({ loginBannerMode: option.value })}
                        className={cn(
                          'rounded-control border px-2 py-1.5 text-[11px] transition-colors',
                          loginBannerMode === option.value
                            ? 'border-accent bg-accent/10 font-semibold text-fg'
                            : 'border-border bg-surface-2/40 text-fg-subtle hover:text-fg',
                        )}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>

                {loginBannerMode === 'image' ? (
                  <>
                    <label className="flex flex-col gap-1.5">
                      <span className="text-[12px] font-medium text-fg">Background image URL</span>
                      <input
                        className={inputClass}
                        value={loginBackgroundUrl}
                        onChange={(event) => edit({ loginBackgroundUrl: event.target.value })}
                        placeholder="https://example.com/login-bg.jpg"
                      />
                      <span className="text-[11px] leading-snug text-fg-subtle">
                        Leave blank to fall back to the dashboard preview.
                      </span>
                    </label>
                    <label className="flex flex-col gap-1.5">
                      <span className="flex items-center justify-between text-[12px] font-medium text-fg">
                        Dim <span className="font-mono text-fg-subtle">{loginBackgroundDim}%</span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={loginBackgroundDim}
                        onChange={(event) => edit({ loginBackgroundDim: Number(event.target.value) })}
                        className="w-full accent-sun-500"
                      />
                    </label>
                  </>
                ) : (
                  <p className="text-[11px] leading-snug text-fg-subtle">
                    The amber dither and real panel preview fill the banner.
                  </p>
                )}

                <label className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-medium text-fg">Logo URL</span>
                  <input
                    className={inputClass}
                    value={loginLogoUrl}
                    onChange={(event) => edit({ loginLogoUrl: event.target.value })}
                    placeholder="Leave blank to use the panel icon"
                  />
                  <span className="text-[11px] leading-snug text-fg-subtle">
                    Replaces the panel icon on auth pages.
                  </span>
                </label>

                <div>
                  <span className="text-[12px] font-medium text-fg">Logo position</span>
                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    {LOGIN_POSITION_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={loginLogoPosition === option.value}
                        onClick={() => edit({ loginLogoPosition: option.value })}
                        className={cn(
                          'rounded-control border px-2 py-1.5 text-[11px] transition-colors',
                          loginLogoPosition === option.value
                            ? 'border-accent bg-accent/10 font-semibold text-fg'
                            : 'border-border bg-surface-2/40 text-fg-subtle hover:text-fg',
                        )}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Login Support Links */}
            <div
              className={cn(
                'rounded-control border border-border bg-bg/40 p-4',
                !showSection('login') && 'hidden',
              )}
            >
              <div className="mb-1 flex items-center justify-between">
                <h3 className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">
                  Support links
                </h3>
                <span className="text-[11px] text-fg-subtle">{loginSupportLinks.length}/4</span>
              </div>
              <p className="mb-3 text-[11px] leading-snug text-fg-subtle">
                Up to four links such as docs, status or Discord.
              </p>

              <div className="flex flex-col gap-2.5">
                {loginSupportLinks.map((link, index) => (
                  <div
                    key={index}
                    className="flex flex-col gap-2 rounded-control border border-border bg-surface-2/30 p-3"
                  >
                    <div className="flex items-end gap-2">
                      <label className="flex flex-1 flex-col gap-1">
                        <span className="text-[11px] font-medium text-fg-muted">Label</span>
                        <input
                          className={inputClass}
                          maxLength={30}
                          value={link.label}
                          onChange={(event) =>
                            setLoginSupportLinks((links) =>
                              links.map((item, itemIndex) =>
                                itemIndex === index ? { ...item, label: event.target.value } : item,
                              ),
                            )
                          }
                          placeholder="Docs"
                        />
                      </label>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Remove link"
                        onClick={() =>
                          setLoginSupportLinks((links) => links.filter((_, itemIndex) => itemIndex !== index))
                        }
                      >
                        <Trash size={15} />
                      </Button>
                    </div>
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] font-medium text-fg-muted">URL</span>
                      <input
                        className={inputClass}
                        value={link.url}
                        onChange={(event) =>
                          setLoginSupportLinks((links) =>
                            links.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, url: event.target.value } : item,
                            ),
                          )
                        }
                        placeholder="https://docs.example.com"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] font-medium text-fg-muted">Icon</span>
                      <select
                        className={inputClass}
                        value={link.icon ?? ''}
                        onChange={(event) =>
                          setLoginSupportLinks((links) =>
                            links.map((item, itemIndex) =>
                              itemIndex === index
                                ? { ...item, icon: event.target.value as LoginSupportIcon | '' }
                                : item,
                            ),
                          )
                        }
                      >
                        {LOGIN_LINK_ICON_OPTIONS.map((option) => (
                          <option key={option.value || 'none'} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                ))}

                {loginSupportLinks.length < 4 ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="gap-1.5 self-start text-[12px]"
                    onClick={() =>
                      setLoginSupportLinks((links) => [
                        ...links,
                        { label: '', url: '', icon: 'link' },
                      ])
                    }
                  >
                    <Plus size={14} />
                    Add link
                  </Button>
                ) : null}
              </div>

              {loginSupportLinks.length > 0 ? (
                <div className="mt-4">
                  <span className="text-[12px] font-medium text-fg">Link position</span>
                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    {LOGIN_POSITION_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={loginLinksPosition === option.value}
                        onClick={() => edit({ loginLinksPosition: option.value })}
                        className={cn(
                          'rounded-control border px-2 py-1.5 text-[11px] transition-colors',
                          loginLinksPosition === option.value
                            ? 'border-accent bg-accent/10 font-semibold text-fg'
                            : 'border-border bg-surface-2/40 text-fg-subtle hover:text-fg',
                        )}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

            {showSection('accent') && <section>
              <div className="mb-3 flex gap-2">
                {(['dark', 'light'] as const).map(mode => (
                  <Button key={mode} size="sm" className="flex-1" aria-pressed={previewMode === mode}
                    variant={previewMode === mode ? 'primary' : 'secondary'} onClick={() => setPreviewMode(mode)}>
                    {mode === 'dark' ? 'Dark palette' : 'Light palette'}
                  </Button>
                ))}
              </div>
              <div className="mb-2 flex justify-between gap-1">
                {POPULAR_ACCENTS.map(item => <button key={item.hex} title={item.label} aria-label={item.label}
                  style={{ backgroundColor: item.hex }} className="size-6 rounded-full border border-border" onClick={() => changePalette({ accent: item.hex })} />)}
              </div>
              <ThemePaletteEditor key={previewMode} colors={colors} change={changePalette} />
            </section>}
            {/* Surface & Dark Tone Section */}
            <div
              className={cn(
                'rounded-control border border-border bg-bg/40 p-4',
                (!showSection('surface') || previewMode !== 'dark') && 'hidden',
              )}
            >
              <div className="mb-4 flex items-center gap-2">
                <PaintBrush size={18} className="text-accent-text" />
                <h2 className="text-[15px] font-semibold text-fg">Dark Surface Styling</h2>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {SURFACE_STYLES.map((style) => {
                  const isSelected = surfaceStyle === style.id
                  return (
                    <button
                      key={style.id}
                      type="button"
                      onClick={() => {
                        const overrides = { ...palettes.dark }
                        delete overrides.bg
                        delete overrides.surface
                        delete overrides.border
                        edit({ preset: 'custom', surfaceStyle: style.id, palettes: { ...palettes, dark: overrides } })
                      }}
                      className={cn(
                        'flex flex-col rounded-control border p-3 text-left transition-all',
                        isSelected
                          ? 'border-accent bg-accent/10 ring-1 ring-accent/50'
                          : 'border-border bg-surface-2/40 hover:bg-surface-2',
                      )}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-fg">{style.title}</span>
                        <div
                          className="flex h-4 w-10 shrink-0 overflow-hidden rounded border"
                          style={{ borderColor: style.border }}
                        >
                          <span className="w-1/2" style={{ backgroundColor: style.bg }} />
                          <span className="w-1/2" style={{ backgroundColor: style.surface }} />
                        </div>
                      </div>
                      <p className="mt-1 text-[11px] text-fg-subtle">{style.desc}</p>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Geometry & Typography */}
            <div
              className={cn(
                'rounded-control border border-border bg-bg/40 p-4',
                !showSection('geometry') && 'hidden',
              )}
            >
              <div className="mb-4 flex items-center gap-2">
                <TextAa size={18} className="text-accent-text" />
                <h2 className="text-[15px] font-semibold text-fg">Geometry & Typography</h2>
              </div>

              <div className="flex flex-col gap-5">
                <div>
                  <p className="text-xs font-medium">Desktop density</p>
                  <div className="mt-2 flex gap-2">
                    {(['compact', 'comfortable'] as const).map(value => (
                      <Button key={value} size="sm" className="flex-1" aria-pressed={density === value}
                        variant={density === value ? 'primary' : 'secondary'} onClick={() => edit({ density: value })}>
                        {value === 'compact' ? 'Compact' : 'Comfortable'}
                      </Button>
                    ))}
                  </div>
                </div>
                {/* Radius */}
                <div>
                  <label className="text-[12px] font-medium text-fg">Corner Radius</label>
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {RADIUS_OPTIONS.map((opt) => {
                      const isSelected = radius === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            edit({ preset: 'custom', radius: opt.id })
                          }}
                          className={cn(
                            'flex flex-col items-center justify-center p-2.5 text-center border transition-all',
                            isSelected
                              ? 'border-accent bg-accent/10 text-fg font-semibold'
                              : 'border-border bg-surface-2/40 text-fg-subtle hover:text-fg hover:bg-surface-2',
                          )}
                          style={{ borderRadius: opt.controlRadius }}
                        >
                          <span className="text-[12px]">{opt.label}</span>
                          <span className="text-[10px] text-fg-subtle">{opt.controlRadius}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Font Family */}
                <div>
                  <label className="text-[12px] font-medium text-fg">Typography Stack</label>
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {FONT_OPTIONS.map((opt) => {
                      const isSelected = font === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            edit({ preset: 'custom', font: opt.id })
                          }}
                          className={cn(
                            'flex flex-col rounded-control border p-2.5 text-left transition-all',
                            isSelected
                              ? 'border-accent bg-accent/10 font-semibold text-fg'
                              : 'border-border bg-surface-2/40 text-fg-subtle hover:text-fg hover:bg-surface-2',
                          )}
                        >
                          <span className="text-[12px] text-fg">{opt.label}</span>
                          <span className="text-[10px] text-fg-subtle truncate">{opt.desc}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Default Mode */}
                <div>
                  <label className="text-[12px] font-medium text-fg">Default Color Scheme</label>
                  <div className="mt-2 flex gap-2">
                    {[
                      { id: 'dark', label: 'Dark Mode', icon: Moon },
                      { id: 'light', label: 'Light Mode', icon: Sun },
                      { id: 'system', label: 'System Auto', icon: Eye },
                    ].map((m) => {
                      const Icon = m.icon
                      const isSelected = defaultMode === m.id
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => edit({ defaultMode: m.id })}
                          className={cn(
                            'flex flex-1 items-center justify-center gap-1.5 rounded-control border py-2 text-[12px] transition-colors',
                            isSelected
                              ? 'border-accent bg-accent/10 font-semibold text-fg'
                              : 'border-border bg-surface-2/40 text-fg-subtle hover:text-fg hover:bg-surface-2',
                          )}
                        >
                          <Icon size={15} />
                          {m.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* Custom CSS Injection */}
            <div
              className={cn(
                'rounded-control border border-border bg-bg/40 p-4',
                !showSection('css') && 'hidden',
              )}
            >
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Code size={18} className="text-accent-text" />
                  <h2 className="text-[15px] font-semibold text-fg">Custom CSS Overrides</h2>
                </div>
                <span className="text-[11px] text-fg-subtle">Appends directly into head</span>
              </div>
              <p className="mb-3 text-[12px] text-fg-subtle leading-relaxed">
                Add custom styles, CSS variables, background patterns, or vendor branding tweaks.
              </p>

              {/* Quick Snippets */}
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-fg-subtle">Quick Snippets:</span>
                {CSS_SNIPPETS.map((snip) => (
                  <button
                    key={snip.label}
                    type="button"
                    onClick={() => {
                      const next = customCss.trim()
                        ? `${customCss.trim()}\n\n${snip.code}`
                        : snip.code
                      edit({ customCss: next })
                    }}
                    className="rounded bg-surface-2 px-2 py-0.5 text-[11px] font-mono text-fg-subtle hover:text-fg hover:bg-surface-2/80 transition-colors"
                  >
                    + {snip.label}
                  </button>
                ))}
              </div>

              <textarea
                value={customCss}
                onChange={(e) => {
                  edit({ customCss: e.target.value })
                }}
                placeholder="/* Custom CSS overrides */&#10;.custom-banner { border-radius: 8px; }"
                rows={6}
                className="w-full rounded-control border border-border bg-surface-2/50 p-3 font-mono text-[12px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
              />
            </div>
          </div>

        </aside>

        <div role="separator" tabIndex={0} aria-label="Resize preview" aria-orientation="vertical"
          aria-valuemin={320} aria-valuemax={620} aria-valuenow={width}
          onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)}
          onPointerMove={event => {
            if (event.currentTarget.hasPointerCapture(event.pointerId) && settings.current) {
              resize(event.clientX - settings.current.getBoundingClientRect().left)
            }
          }}
          onKeyDown={event => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault()
              resize(width + (event.key === 'ArrowLeft' ? -16 : 16))
            }
          }}
          className="hidden w-2 shrink-0 cursor-col-resize touch-none items-center justify-center border-x border-border bg-surface-2 hover:bg-border focus-visible:bg-accent lg:flex">
          <span className="h-10 w-0.5 rounded-full bg-fg-subtle" />
        </div>
        {/* Live Preview */}
        <main className={cn('flex min-h-0 min-w-0 flex-1 flex-col', !mobilePreview && 'max-lg:hidden')}>
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2.5">
            <div
              role="group"
              aria-label="Preview device"
              className="flex items-center rounded-control border border-border bg-surface-2 p-0.5"
            >
              {(
                [
                  { id: 'desktop', label: 'Desktop', icon: Monitor },
                  { id: 'tablet', label: 'Tablet', icon: DeviceTablet },
                  { id: 'mobile', label: 'Mobile', icon: DeviceMobile },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-label={label}
                  title={label}
                  aria-pressed={previewViewport === id}
                  onClick={() => setPreviewViewport(id)}
                  className={cn(
                    'flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors',
                    previewViewport === id
                      ? 'bg-surface text-fg shadow-xs'
                      : 'text-fg-subtle hover:text-fg',
                  )}
                >
                  <Icon size={13} />
                  <span className="hidden sm:inline">{label}</span>
                </button>
              ))}
            </div>

            <div
              role="group"
              aria-label="Preview page"
              className="flex items-center rounded-control border border-border bg-surface-2 p-0.5"
            >
              {(
                [
                  { id: 'panel', label: 'Panel' },
                  { id: 'login', label: 'Login page' },
                ] as const
              ).map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={previewPage === id}
                  onClick={() => setPreviewPage(id)}
                  className={cn(
                    'rounded px-2 py-1 text-[11px] font-medium transition-colors',
                    previewPage === id
                      ? 'bg-surface text-fg shadow-xs'
                      : 'text-fg-subtle hover:text-fg',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            {previewPage === 'panel' ? (
              <div
                role="group"
                aria-label="Preview color scheme"
                className="flex items-center rounded-control border border-border bg-surface-2 p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={previewMode === 'dark'}
                  onClick={() => setPreviewMode('dark')}
                  className={cn(
                    'flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors',
                    previewMode === 'dark'
                      ? 'bg-surface text-fg shadow-xs'
                      : 'text-fg-subtle hover:text-fg',
                  )}
                >
                  <Moon size={12} />
                  Dark
                </button>
                <button
                  type="button"
                  aria-pressed={previewMode === 'light'}
                  onClick={() => setPreviewMode('light')}
                  className={cn(
                    'flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors',
                    previewMode === 'light'
                      ? 'bg-surface text-fg shadow-xs'
                      : 'text-fg-subtle hover:text-fg',
                  )}
                >
                  <Sun size={12} />
                  Light
                </button>
              </div>
            ) : (
              <span className="text-[11px] text-fg-subtle">Auth pages stay dark</span>
            )}

            <div className="ml-auto flex items-center gap-2">
              <span className="hidden items-center gap-1.5 text-[11px] text-fg-subtle sm:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-sun-500" />
                Live preview
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setPreviewRefresh((value) => value + 1)}
                className="h-8 gap-1.5 px-2.5 text-[11px]"
              >
                <ArrowClockwise size={13} />
                Refresh
              </Button>
            </div>
          </div>

          <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-bg/30 p-4 sm:p-6">
            <LivePreview page={previewPage} viewport={previewViewport} refreshKey={previewRefresh} mode={previewMode} theme={theme} />
          </div>
        </main>
      </div>

        {/* Dialog: Reset Defaults Confirmation */}
        <Dialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
          <DialogContent className="max-w-md">
            <DialogTitle>Reset Theme to Default</DialogTitle>
            <DialogDescription>
              Are you sure you want to reset the theme to the default styling? Custom
              accent colors, surface overrides, and custom CSS will be reverted.
            </DialogDescription>

            <div className="mt-5 flex justify-end gap-2.5">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setResetDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="button" variant="danger" onClick={handleResetDefaults}>
                Reset to Defaults
              </Button>
            </div>
          </DialogContent>
        </Dialog>
    </div>
  )
}
