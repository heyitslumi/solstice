import {
  ArrowClockwise,
  ArrowLeft,
  Check,
  Code,
  DeviceMobile,
  DeviceTablet,
  DownloadSimple,
  Eye,
  FloppyDisk,
  Layout,
  MagnifyingGlass,
  Monitor,
  Moon,
  PaintBrush,
  Palette,
  Sparkle,
  Sun,
  TextAa,
  UploadSimple,
} from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { api, type LoginLayout } from '@/lib/api'
import { useAppConfig } from '@/lib/config'
import {
  applyThemeToDom,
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
    title: 'Midnight Navy',
    desc: 'Deep navy-tinted dark surfaces (default)',
    bg: '#0e1420',
    surface: '#141c2b',
    border: '#232e42',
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
]

type ThemeCategoryId = 'presets' | 'colors' | 'login' | 'typography' | 'css'
type ThemeSectionId = 'presets' | 'login' | 'accent' | 'surface' | 'geometry' | 'css'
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
    description: 'Accent colour and the dark surface palette.',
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
    description: 'Corner radius, typeface stack and the default colour scheme.',
    icon: TextAa,
  },
  {
    id: 'css',
    label: 'Custom CSS',
    description: 'Append custom styles directly to the panel head.',
    icon: Code,
  },
]

const THEME_SECTIONS: Array<{
  id: ThemeSectionId
  category: ThemeCategoryId
  keywords: string
}> = [
  { id: 'presets', category: 'presets', keywords: 'theme presets one-click visual styles sunset cyberpunk emerald nordic oled rose amethyst' },
  { id: 'login', category: 'login', keywords: 'login page layout sign in split centered card panels flat preview' },
  { id: 'accent', category: 'colors', keywords: 'primary accent color colour hex palette ember gold cyan blue green purple rose oled' },
  { id: 'surface', category: 'colors', keywords: 'dark surface styling midnight oled black slate zinc background' },
  { id: 'geometry', category: 'typography', keywords: 'geometry typography corner radius typeface font default color scheme dark light system' },
  { id: 'css', category: 'css', keywords: 'custom css overrides styles snippets scrollbar glow header' },
]

const PREVIEW_VIEWPORTS: Record<PreviewViewport, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 834, height: 900 },
  mobile: { width: 390, height: 844 },
}

function LoginPreviewFrame({
  layout,
  viewport,
  refreshKey,
}: {
  layout: LoginLayout
  viewport: PreviewViewport
  refreshKey: number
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
        className="relative shrink-0 overflow-hidden rounded-[14px] border border-border bg-[#0e1420] shadow-[0_24px_80px_-32px_rgba(3,7,18,0.55)]"
        style={{ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }}
      >
        <iframe
          key={`${layout}-${viewport}-${refreshKey}`}
          src={`/login?preview=1&layout=${layout}`}
          title="Login page preview"
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 origin-top-left border-0"
          style={{ width: size.width, height: size.height, transform: `scale(${scale})` }}
        />
      </div>
    </div>
  )
}

function LoginLayoutPreview({ layout, accentColor }: { layout: LoginLayout; accentColor: string }) {
  const lines = (
    <>
      <span className="block h-1.5 w-1/2 rounded-full bg-white/60" />
      <span className="block h-1 w-full rounded-full bg-white/15" />
      <span className="block h-1 w-full rounded-full bg-white/15" />
      <span className="mt-1 block h-2.5 w-full rounded-[3px]" style={{ backgroundColor: accentColor }} />
    </>
  )
  const preview = (
    <div className="relative h-full flex-1 overflow-hidden bg-[linear-gradient(135deg,#3b1d08,#9a4a06_50%,#ffb640)]">
      <div className="absolute top-[24%] left-[10%] h-[64%] w-[90%] rounded-l-[4px] border border-r-0 border-white/20 bg-[#0e1420]" />
    </div>
  )

  if (layout === 'split') {
    return (
      <div className="flex h-20 w-full overflow-hidden rounded-md border border-white/[0.08] bg-[#0e1420]">
        <div className="flex w-1/2 items-center justify-center p-3">
          <div className="flex w-full flex-col gap-1.5">{lines}</div>
        </div>
        {preview}
      </div>
    )
  }

  if (layout === 'panels') {
    return (
      <div className="flex h-20 w-full items-center justify-center overflow-hidden rounded-md border border-white/[0.08] bg-[#0e1420] p-2">
        <div className="flex h-full w-[92%] overflow-hidden rounded border border-white/15 bg-[#141c2b]">
          <div className="flex w-1/2 items-center justify-center p-2">
            <div className="flex w-full flex-col gap-1.5">{lines}</div>
          </div>
          {preview}
        </div>
      </div>
    )
  }

  if (layout === 'centered') {
    return (
      <div className="flex h-20 w-full items-center justify-center overflow-hidden rounded-md border border-white/[0.08] bg-[#0e1420] p-2">
        <div className="flex w-[58%] flex-col gap-1.5 rounded-md border border-white/15 bg-[#141c2b] p-2.5">
          {lines}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-20 w-full items-center justify-center overflow-hidden rounded-md border border-white/[0.08] bg-[#0e1420] p-2">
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
  const { refreshConfig } = useAppConfig()
  const navigate = useNavigate()

  const [loading, setLoading] = useState(true)
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveSuccess, setSaveSuccess] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resetDialogOpen, setResetDialogOpen] = useState(false)

  // Theme settings state
  const [preset, setPreset] = useState('solstice')
  const [accentColor, setAccentColor] = useState('#fd9d1e')
  const [surfaceStyle, setSurfaceStyle] = useState('midnight')
  const [radius, setRadius] = useState('default')
  const [font, setFont] = useState('geist')
  const [customCss, setCustomCss] = useState('')
  const [defaultMode, setDefaultMode] = useState('dark')
  const [loginLayout, setLoginLayout] = useState<LoginLayout>('split')

  // Interactive preview mode toggle (dark vs light simulation)
  const [previewMode, setPreviewMode] = useState<'dark' | 'light'>('dark')
  const [activeCategory, setActiveCategory] = useState<ThemeCategoryId>('presets')
  const [query, setQuery] = useState('')
  const [previewPage, setPreviewPage] = useState<PreviewPage>('panel')
  const [previewViewport, setPreviewViewport] = useState<PreviewViewport>('desktop')
  const [previewRefresh, setPreviewRefresh] = useState(0)

  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // Load current settings from backend
  useEffect(() => {
    async function load() {
      setLoading(true)
      const res = await api.adminSettings()
      if (res.ok && res.data.theme) {
        const t = res.data.theme
        setPreset(t.preset || 'solstice')
        setAccentColor(t.accentColor || '#fd9d1e')
        setSurfaceStyle(t.surfaceStyle || 'midnight')
        setRadius(t.radius || 'default')
        setFont(t.font || 'geist')
        setCustomCss(t.customCss || '')
        setDefaultMode(t.defaultMode || 'dark')
        setLoginLayout(t.loginLayout || 'split')
        setSavedSnapshot(JSON.stringify({
          preset: t.preset || 'solstice',
          accentColor: t.accentColor || '#fd9d1e',
          surfaceStyle: t.surfaceStyle || 'midnight',
          radius: t.radius || 'default',
          font: t.font || 'geist',
          customCss: t.customCss || '',
          defaultMode: t.defaultMode || 'dark',
          loginLayout: t.loginLayout || 'split',
        }))

        // Apply immediately to preview live DOM
        applyThemeToDom({
          accentColor: t.accentColor,
          surfaceStyle: t.surfaceStyle,
          radius: t.radius,
          font: t.font,
          customCss: t.customCss,
        })
      }
      setLoading(false)
    }
    load()
  }, [])

  // Live update the DOM whenever any setting changes in the form
  function handleLiveChange(updates: {
    accentColor?: string
    surfaceStyle?: string
    radius?: string
    font?: string
    customCss?: string
  }) {
    applyThemeToDom({
      accentColor: updates.accentColor ?? accentColor,
      surfaceStyle: updates.surfaceStyle ?? surfaceStyle,
      radius: updates.radius ?? radius,
      font: updates.font ?? font,
      customCss: updates.customCss ?? customCss,
    })
  }

  function handleSelectPreset(p: ThemePreset) {
    setPreset(p.id)
    setAccentColor(p.accentColor)
    setSurfaceStyle(p.surfaceStyle)
    setRadius(p.radius)
    setFont(p.font)

    handleLiveChange({
      accentColor: p.accentColor,
      surfaceStyle: p.surfaceStyle,
      radius: p.radius,
      font: p.font,
    })
  }

  async function handleSave() {
    setSaving(true)
    setError(null)
    setSaveSuccess(false)

    const res = await api.adminUpdateThemeSettings({
      preset,
      accentColor,
      surfaceStyle,
      radius,
      font,
      customCss,
      defaultMode,
      loginLayout,
    })

    setSaving(false)
    if (res.ok) {
      setSaveSuccess(true)
      setSavedSnapshot(JSON.stringify({
        preset, accentColor, surfaceStyle, radius, font, customCss, defaultMode, loginLayout,
      }))
      await refreshConfig()
      setTimeout(() => setSaveSuccess(false), 3500)
    } else {
      setError(res.error.message || 'Failed to save theme settings.')
    }
  }

  function handleResetDefaults() {
    const def = THEME_PRESETS[0]
    setPreset(def.id)
    setAccentColor(def.accentColor)
    setSurfaceStyle(def.surfaceStyle)
    setRadius(def.radius)
    setFont(def.font)
    setCustomCss('')
    setDefaultMode('dark')
    setLoginLayout('split')

    handleLiveChange({
      accentColor: def.accentColor,
      surfaceStyle: def.surfaceStyle,
      radius: def.radius,
      font: def.font,
      customCss: '',
    })

    setResetDialogOpen(false)
  }

  function handleExportJson() {
    const payload = {
      preset,
      accentColor,
      surfaceStyle,
      radius,
      font,
      customCss,
      defaultMode,
      loginLayout,
      exportedAt: new Date().toISOString(),
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `panel-theme-${preset || 'custom'}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  function handleImportJson(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return

    const reader = new FileReader()
    reader.onload = (event) => {
      try {
        const data = JSON.parse(event.target?.result as string)
        if (data.accentColor) setAccentColor(data.accentColor)
        if (data.surfaceStyle) setSurfaceStyle(data.surfaceStyle)
        if (data.radius) setRadius(data.radius)
        if (data.font) setFont(data.font)
        if (data.customCss !== undefined) setCustomCss(data.customCss)
        if (data.defaultMode) setDefaultMode(data.defaultMode)
        if (LOGIN_LAYOUTS.some((layout) => layout.id === data.loginLayout)) setLoginLayout(data.loginLayout)
        if (data.preset) setPreset(data.preset)

        handleLiveChange({
          accentColor: data.accentColor,
          surfaceStyle: data.surfaceStyle,
          radius: data.radius,
          font: data.font,
          customCss: data.customCss,
        })
      } catch {
        setError('Invalid theme JSON file.')
      }
    }
    reader.readAsText(file)
    e.target.value = ''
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
  const dirty = savedSnapshot !== null && savedSnapshot !== JSON.stringify({
    preset, accentColor, surfaceStyle, radius, font, customCss, defaultMode, loginLayout,
  })

  return (
    <div className="fixed inset-0 z-[120] flex flex-col bg-bg font-sans text-fg antialiased">
      <input
        type="file"
        ref={fileInputRef}
        accept=".json,application/json"
        className="hidden"
        onChange={handleImportJson}
      />

      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Back to admin"
          title="Back to admin"
          onClick={() => navigate('/admin')}
        >
          <ArrowLeft size={18} />
        </Button>

        <div className="mr-auto min-w-0">
          <p className="truncate text-[13px] font-semibold text-fg">Theme Editor</p>
          <p className="truncate text-[11px] text-fg-subtle">
            {loading ? 'Loading theme…' : dirty ? 'Unsaved changes' : 'All changes saved'}
          </p>
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            className="gap-1.5 px-2.5 text-[12px]"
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
            className="gap-1.5 px-2.5 text-[12px]"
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
            className="gap-1.5 px-2.5 text-[12px]"
            title="Reset defaults"
          >
            <ArrowClockwise size={15} />
            <span className="hidden md:inline">Reset</span>
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={saving || loading}
            onClick={handleSave}
            className="ml-1 gap-1.5 px-3 text-[12px]"
          >
            <FloppyDisk size={15} weight="bold" />
            {loading ? 'Loading...' : saving ? 'Saving...' : 'Save Theme'}
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        {/* Category Sidebar */}
        <aside className="flex w-full shrink-0 flex-col border-b border-border bg-surface lg:w-[220px] lg:border-r lg:border-b-0">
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
                className="h-9 w-full rounded-control border border-border bg-surface-2/50 pr-3 pl-9 text-[12px] text-fg placeholder:text-fg-subtle focus:border-sun-500 focus:outline-none"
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
                      ? 'bg-sun-500/12 font-semibold text-fg'
                      : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
                  )}
                >
                  <Icon size={15} className={isSelected ? 'text-sun-500' : 'text-fg-subtle'} />
                  {category.label}
                </button>
              )
            })}
          </nav>
        </aside>

        {/* Settings Column */}
        <aside className="flex min-h-0 w-full shrink-0 flex-col border-b border-border bg-surface lg:w-[380px] lg:border-r lg:border-b-0 xl:w-[410px]">
          <div className="shrink-0 border-b border-border px-5 pt-4 pb-3">
            <h2 className="text-[16px] font-semibold tracking-tight text-fg">
              {search ? 'Search results' : activeMeta.label}
            </h2>
            <p className="mt-0.5 text-[12px] leading-relaxed text-fg-subtle">
              {search ? `Settings matching “${query.trim()}”.` : activeMeta.description}
            </p>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
            {error && <Alert tone="danger">{error}</Alert>}
            {saveSuccess && (
              <Alert tone="success">
                Theme settings successfully updated and applied globally.
              </Alert>
            )}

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
                  <Sparkle size={18} className="text-sun-500" />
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
                          ? 'border-sun-500 bg-sun-500/10 shadow-sm ring-1 ring-sun-500/50'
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
                          {isSelected && <Check size={14} className="text-sun-500 font-bold" />}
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
              <div className="mb-1 flex items-center gap-2">
                <Eye size={18} className="text-sun-500" />
                <h2 className="text-[15px] font-semibold text-fg">Login Page Layout</h2>
              </div>
              <p className="mb-3 text-[12px] text-fg-subtle">
                Choose how the sign-in page is arranged for visitors before they sign in.
              </p>

              <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
                {LOGIN_LAYOUTS.map((layout) => {
                  const isSelected = loginLayout === layout.id
                  return (
                    <button
                      key={layout.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => {
                        setLoginLayout(layout.id)
                        setPreviewPage('login')
                      }}
                      className={cn(
                        'flex flex-col rounded-control border p-2 text-left transition-all',
                        isSelected
                          ? 'border-sun-500 bg-sun-500/10 ring-1 ring-sun-500/50'
                          : 'border-border bg-surface-2/40 hover:border-border-strong hover:bg-surface-2',
                      )}
                    >
                      <LoginLayoutPreview layout={layout.id} accentColor={accentColor} />
                      <span className="mt-2 text-[12px] font-semibold text-fg">{layout.title}</span>
                      <span className="mt-0.5 text-[10px] leading-snug text-fg-subtle">{layout.desc}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Accent Colors Section */}
            <div
              className={cn(
                'rounded-control border border-border bg-bg/40 p-4',
                !showSection('accent') && 'hidden',
              )}
            >
              <div className="mb-4 flex items-center gap-2">
                <Palette size={18} className="text-sun-500" />
                <h2 className="text-[15px] font-semibold text-fg">Primary Accent Color</h2>
              </div>

              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {POPULAR_ACCENTS.map((item) => {
                    const isSelected = accentColor.toLowerCase() === item.hex.toLowerCase()
                    return (
                      <button
                        key={item.hex}
                        type="button"
                        onClick={() => {
                          setAccentColor(item.hex)
                          setPreset('custom')
                          handleLiveChange({ accentColor: item.hex })
                        }}
                        className={cn(
                          'flex items-center gap-2.5 rounded-control border p-2 text-[12px] transition-colors',
                          isSelected
                            ? 'border-sun-500 bg-sun-500/10 font-semibold text-fg'
                            : 'border-border bg-surface-2/40 text-fg-subtle hover:text-fg hover:bg-surface-2',
                        )}
                      >
                        <span
                          className="size-4 rounded-full border border-black/20 shrink-0 shadow-sm"
                          style={{ backgroundColor: item.hex }}
                        />
                        <span className="truncate">{item.label}</span>
                      </button>
                    )
                  })}
                </div>

                <div className="flex items-center gap-3 rounded-control border border-border bg-surface-2/40 p-3">
                  <input
                    type="color"
                    aria-label="Custom color picker"
                    value={accentColor.startsWith('#') ? accentColor : '#fd9d1e'}
                    onChange={(e) => {
                      setAccentColor(e.target.value)
                      setPreset('custom')
                      handleLiveChange({ accentColor: e.target.value })
                    }}
                    className="size-9 cursor-pointer rounded border border-border bg-transparent p-0.5"
                  />
                  <div className="flex flex-1 flex-col">
                    <label className="text-[11px] font-medium text-fg-subtle">
                      Custom Hex Code
                    </label>
                    <input
                      type="text"
                      value={accentColor}
                      onChange={(e) => {
                        setAccentColor(e.target.value)
                        setPreset('custom')
                        if (/^#[0-9A-Fa-f]{6}$/.test(e.target.value)) {
                          handleLiveChange({ accentColor: e.target.value })
                        }
                      }}
                      placeholder="#fd9d1e"
                      className="mt-0.5 h-8 w-36 rounded border border-border bg-surface px-2 font-mono text-[12px] text-fg focus:border-sun-500 focus:outline-none"
                    />
                  </div>
                  <span
                    className="size-7 rounded-control border border-border shadow-sm shrink-0"
                    style={{ backgroundColor: accentColor }}
                  />
                </div>
              </div>
            </div>

            {/* Surface & Dark Tone Section */}
            <div
              className={cn(
                'rounded-control border border-border bg-bg/40 p-4',
                !showSection('surface') && 'hidden',
              )}
            >
              <div className="mb-4 flex items-center gap-2">
                <PaintBrush size={18} className="text-sun-500" />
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
                        setSurfaceStyle(style.id)
                        setPreset('custom')
                        handleLiveChange({ surfaceStyle: style.id })
                      }}
                      className={cn(
                        'flex flex-col rounded-control border p-3 text-left transition-all',
                        isSelected
                          ? 'border-sun-500 bg-sun-500/10 ring-1 ring-sun-500/50'
                          : 'border-border bg-surface-2/40 hover:bg-surface-2',
                      )}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[13px] font-semibold text-fg">{style.title}</span>
                        <div
                          className="flex h-4 w-10 overflow-hidden rounded border"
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
                <TextAa size={18} className="text-sun-500" />
                <h2 className="text-[15px] font-semibold text-fg">Geometry & Typography</h2>
              </div>

              <div className="flex flex-col gap-5">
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
                            setRadius(opt.id)
                            setPreset('custom')
                            handleLiveChange({ radius: opt.id })
                          }}
                          className={cn(
                            'flex flex-col items-center justify-center p-2.5 text-center border transition-all',
                            isSelected
                              ? 'border-sun-500 bg-sun-500/10 text-fg font-semibold'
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
                            setFont(opt.id)
                            setPreset('custom')
                            handleLiveChange({ font: opt.id })
                          }}
                          className={cn(
                            'flex flex-col rounded-control border p-2.5 text-left transition-all',
                            isSelected
                              ? 'border-sun-500 bg-sun-500/10 font-semibold text-fg'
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
                          onClick={() => setDefaultMode(m.id)}
                          className={cn(
                            'flex flex-1 items-center justify-center gap-1.5 rounded-control border py-2 text-[12px] transition-colors',
                            isSelected
                              ? 'border-sun-500 bg-sun-500/10 font-semibold text-fg'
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
                  <Code size={18} className="text-sun-500" />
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
                      setCustomCss(next)
                      handleLiveChange({ customCss: next })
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
                  setCustomCss(e.target.value)
                  handleLiveChange({ customCss: e.target.value })
                }}
                placeholder="/* Custom CSS overrides */&#10;.custom-banner { border-radius: 8px; }"
                rows={6}
                className="w-full rounded-control border border-border bg-surface-2/50 p-3 font-mono text-[12px] text-fg placeholder:text-fg-subtle focus:border-sun-500 focus:outline-none"
              />
            </div>
          </div>

        </aside>

        {/* Live Preview */}
        <main className="flex min-h-[60vh] min-w-0 flex-1 flex-col lg:min-h-0">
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
            {previewPage === 'login' ? (
              <LoginPreviewFrame
                layout={loginLayout}
                viewport={previewViewport}
                refreshKey={previewRefresh}
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center overflow-y-auto">
                <div
                  className={cn(
                    'flex w-full flex-col gap-4 rounded-panel border border-border p-4 shadow-sm transition-colors',
                    previewMode === 'dark' ? 'dark bg-bg text-fg' : 'bg-white text-slate-900',
                    previewViewport === 'tablet' && 'mx-auto max-w-[520px]',
                    previewViewport === 'mobile' && 'mx-auto max-w-[300px]',
                  )}
                >
                  {/* Mock Header */}
                  <div className="flex items-center justify-between border-b border-border pb-3">
                    <div className="flex items-center gap-2">
                      <div
                        className="size-6 rounded-control flex items-center justify-center text-white font-bold text-[11px]"
                        style={{ backgroundColor: accentColor }}
                      >
                        S
                      </div>
                      <span className="font-bold text-[13px]">Node #01</span>
                    </div>
                    <span
                      className="rounded-control px-2 py-0.5 text-[11px] font-medium"
                      style={{
                        backgroundColor: `color-mix(in oklab, ${accentColor} 18%, transparent)`,
                        color: accentColor,
                      }}
                    >
                      Online
                    </span>
                  </div>

                  {/* Buttons Sandbox */}
                  <div className="flex flex-col gap-2">
                    <span className="text-[11px] font-medium text-fg-subtle">Buttons</span>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="primary" size="sm" className="text-[12px]">
                        Primary Button
                      </Button>
                      <Button variant="secondary" size="sm" className="text-[12px]">
                        Secondary
                      </Button>
                      <Button variant="danger" size="sm" className="text-[12px]">
                        Danger
                      </Button>
                    </div>
                  </div>

                  {/* Badges Sandbox */}
                  <div className="flex flex-col gap-2">
                    <span className="text-[11px] font-medium text-fg-subtle">Badges</span>
                    <div className="flex flex-wrap gap-1.5">
                      <span
                        className="rounded-control px-2 py-0.5 text-[11px] font-medium border"
                        style={{
                          borderColor: accentColor,
                          color: accentColor,
                        }}
                      >
                        Accent Highlight
                      </span>
                      <span className="rounded-control bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[11px] text-emerald-400 font-medium">
                        Running
                      </span>
                      <span className="rounded-control bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[11px] text-amber-400 font-medium">
                        Warning
                      </span>
                      <span className="rounded-control bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-400 font-medium">
                        Stopped
                      </span>
                    </div>
                  </div>

                  {/* Form Elements Sandbox */}
                  <div className="flex flex-col gap-2">
                    <span className="text-[11px] font-medium text-fg-subtle">Form Input</span>
                    <input
                      type="text"
                      readOnly
                      defaultValue="instance-01.example.com"
                      className="h-9 w-full rounded-control border border-border bg-surface-2/60 px-3 text-[12px] text-fg focus:border-sun-500 focus:outline-none"
                    />
                  </div>

                  {/* Mock Metric Card */}
                  <div className="rounded-control border border-border bg-surface p-3">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="text-fg-subtle">CPU Allocation</span>
                      <span className="font-mono font-medium">68%</span>
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: '68%', backgroundColor: accentColor }}
                      />
                    </div>
                  </div>

                  {/* Mock Alert */}
                  <div
                    className="flex items-center gap-2 rounded-control border p-2.5 text-[12px]"
                    style={{
                      borderColor: `color-mix(in oklab, ${accentColor} 40%, transparent)`,
                      backgroundColor: `color-mix(in oklab, ${accentColor} 10%, transparent)`,
                    }}
                  >
                    <Sparkle size={15} style={{ color: accentColor }} className="shrink-0" />
                    <span>System announcement style with active accent coloring.</span>
                  </div>
                </div>
              </div>
            )}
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
