import { Check, Copy, Globe, ShareNetwork, Trash } from '@phosphor-icons/react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import type { AdminThemeSettings, PublicConfig } from '@/lib/api'
import { decodeShareCode, encodeShareCode, summarizeThemeDiff } from '@/lib/theme-draft'
import { DARK_SURFACES, LIGHT_STYLES, type DarkStyle, type LightStyle } from '@/lib/theme-utils'
import { cn } from '@/lib/utils'

const RADIUS_PREVIEW: Record<string, string> = {
  sharp: '2px',
  default: '5px',
  round: '8px',
  pill: '999px',
}

export function PresetMiniCard({
  name,
  subtitle,
  selected,
  customized,
  mode,
  accentColor,
  surfaceStyle,
  lightStyle = 'paper',
  radius,
  onClick,
  actions,
}: {
  name: string
  subtitle?: string
  selected: boolean
  customized?: boolean
  mode: 'dark' | 'light'
  accentColor: string
  surfaceStyle: string
  lightStyle?: LightStyle
  radius: string
  onClick: () => void
  actions?: React.ReactNode
}) {
  const palette = mode === 'dark'
    ? DARK_SURFACES[surfaceStyle as DarkStyle] ?? DARK_SURFACES.midnight
    : LIGHT_STYLES[lightStyle] ?? LIGHT_STYLES.paper
  const r = RADIUS_PREVIEW[radius] ?? '5px'
  const fg = mode === 'dark' ? (palette as { fg?: string }).fg ?? '#fafafa' : '#17120d'

  return (
    <div
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-control border transition-colors',
        selected ? 'border-accent bg-accent/10 ring-1 ring-accent/50' : 'border-border bg-surface-2/40 hover:border-border-strong hover:bg-surface-2',
      )}
    >
      <button type="button" onClick={onClick} aria-pressed={selected} className="block w-full p-2.5 pb-1.5 text-left">
        {/* Mini schematic panel preview */}
        <div
          aria-hidden
          className="flex h-16 w-full overflow-hidden border"
          style={{ backgroundColor: palette.bg, borderColor: palette.border, borderRadius: r }}
        >
          <div className="flex w-7 shrink-0 flex-col gap-1 border-r p-1.5" style={{ backgroundColor: palette.surface, borderColor: palette.border }}>
            <span className="h-1.5 w-full rounded-full" style={{ backgroundColor: accentColor }} />
            <span className="h-1 w-4/5 rounded-full opacity-35" style={{ backgroundColor: fg }} />
            <span className="h-1 w-3/5 rounded-full opacity-25" style={{ backgroundColor: fg }} />
            <span className="h-1 w-4/5 rounded-full opacity-25" style={{ backgroundColor: fg }} />
          </div>
          <div className="flex flex-1 flex-col gap-1.5 p-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="h-1.5 w-10 rounded-full opacity-75" style={{ backgroundColor: fg }} />
              <span className="h-2.5 w-6" style={{ backgroundColor: accentColor, borderRadius: r }} />
            </div>
            <div className="grid flex-1 grid-cols-2 gap-1">
              <span className="border" style={{ backgroundColor: palette.surface, borderColor: palette.border, borderRadius: r }} />
              <span className="border" style={{ backgroundColor: palette.surface, borderColor: palette.border, borderRadius: r }} />
            </div>
            <span className="h-1.5 w-full border opacity-80" style={{ backgroundColor: palette.surface, borderColor: palette.border, borderRadius: r }} />
          </div>
        </div>
      </button>

      <div className="flex items-start justify-between gap-1.5 px-2.5 pb-2.5">
        <button type="button" onClick={onClick} className="min-w-0 flex-1 text-left">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[12px] font-semibold text-fg">{name}</span>
            {customized && <span className="rounded bg-surface-2 px-1 py-0.5 text-[9px] font-medium text-fg-muted uppercase">Edited</span>}
            {selected && <Check size={13} weight="bold" className="shrink-0 text-accent-text" aria-hidden />}
          </div>
          {subtitle && <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-fg-subtle">{subtitle}</p>}
        </button>
        {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
      </div>
    </div>
  )
}

export function BrowserLinkPreview({ config }: { config: PublicConfig }) {
  const host = (() => {
    try {
      return new URL(config.url || window.location.origin).host
    } catch {
      return config.url || 'panel.example'
    }
  })()
  const themeColor = /^#[0-9a-f]{3,6}$/i.test(config.metaThemeColor ?? '') ? config.metaThemeColor! : '#f97316'

  return (
    <div data-setting="browser-preview" className="rounded-control border border-border bg-bg/40 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold text-fg">Browser bar &amp; link preview</h2>
        <Link to="/admin/settings" className="text-[11px] font-medium text-accent-text hover:underline">
          Edit metadata
        </Link>
      </div>

      {/* Browser tab bar */}
      <div className="overflow-hidden rounded-control border border-border bg-surface">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2" style={{ borderTop: `3px solid ${themeColor}` }}>
          <img src={config.icon || '/brand/mark.svg'} alt="" className="size-4 shrink-0 rounded-[2px] object-contain" />
          <span className="truncate text-[12px] font-medium text-fg">{config.name || 'Solstice'}</span>
          <span className="ml-auto font-mono text-[10px] uppercase text-fg-subtle">{themeColor}</span>
        </div>
        <div className="flex items-center gap-1.5 bg-surface-2/60 px-3 py-1.5 text-[11px] text-fg-muted">
          <Globe size={12} className="shrink-0" aria-hidden />
          <span className="truncate">{host}</span>
        </div>
      </div>

      {/* Social share card preview */}
      <div className="mt-3 overflow-hidden rounded-control border border-border bg-surface">
        {config.metaPreviewImage && (
          <img src={config.metaPreviewImage} alt="" className="h-24 w-full object-cover border-b border-border" />
        )}
        <div className="p-3">
          <p className="text-[10px] font-medium tracking-wider text-fg-subtle uppercase">{host}</p>
          <p className="mt-0.5 truncate text-[13px] font-semibold text-fg">{config.name || 'Solstice'}</p>
          <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-fg-muted">
            {config.metaDescription || config.tagline || 'Self-hosted VPS management panel.'}
          </p>
        </div>
      </div>
    </div>
  )
}

export function ShareImportDialog({
  open,
  onOpenChange,
  currentTheme,
  pendingImport,
  onClearPending,
  includeCssExport,
  onIncludeCssExportChange,
  onApply,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  currentTheme: AdminThemeSettings
  pendingImport: { theme: AdminThemeSettings; hasCss: boolean; source: string } | null
  onClearPending: () => void
  includeCssExport: boolean
  onIncludeCssExportChange: (value: boolean) => void
  onApply: (theme: AdminThemeSettings, includeCss: boolean) => void
}) {
  const [paste, setPaste] = useState('')
  const [pasteError, setPasteError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [importCss, setImportCss] = useState(false)
  const [parsed, setParsed] = useState<{ theme: AdminThemeSettings; hasCss: boolean; source: string } | null>(null)

  const active = pendingImport ?? parsed
  const shareCode = encodeShareCode(currentTheme, includeCssExport)
  const diff = active ? summarizeThemeDiff(currentTheme, active.theme, importCss) : []

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(shareCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setPasteError('Could not copy to clipboard. Select and copy the code manually.')
    }
  }

  function handleValidatePaste() {
    try {
      const decoded = decodeShareCode(paste, currentTheme)
      setParsed({ ...decoded, source: 'Shared theme code' })
      setPasteError(null)
    } catch {
      setParsed(null)
      setPasteError('Invalid share code. Paste a full code starting with solstice1:.')
    }
  }

  function close() {
    setPaste('')
    setPasteError(null)
    setParsed(null)
    setImportCss(false)
    onClearPending()
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? close() : onOpenChange(true))}>
      <DialogContent className="max-w-lg p-5">
        <DialogTitle className="flex items-center gap-2 text-[16px] font-semibold text-fg">
          <ShareNetwork size={18} className="text-accent-text" aria-hidden />
          {active ? 'Review imported theme' : 'Share or import theme code'}
        </DialogTitle>
        <DialogDescription className="mt-1 text-[12px] text-fg-muted">
          {active
            ? `Check what changes before applying from ${active.source}.`
            : 'Copy a compact code to share your draft, or paste one to preview changes.'}
        </DialogDescription>

        {active ? (
          <div className="mt-4 space-y-3">
            <div className="rounded-control border border-border bg-surface-2/40 p-3 text-[12px]">
              <p className="font-medium text-fg">
                {diff.length ? `${diff.length} setting${diff.length === 1 ? '' : 's'} will change:` : 'Matches your current draft.'}
              </p>
              {diff.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {diff.map((label) => (
                    <span key={label} className="rounded-control border border-border bg-surface px-2 py-0.5 text-[11px] text-fg-muted">
                      {label}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {active.hasCss && (
              <div className="flex items-center justify-between gap-3 rounded-control border border-border bg-bg/40 p-3">
                <div className="min-w-0">
                  <p className="text-[12px] font-medium text-fg">Include custom CSS</p>
                  <p className="text-[11px] text-fg-muted">Custom CSS runs on the panel. Keep off unless you trust the source.</p>
                </div>
                <Switch checked={importCss} onCheckedChange={setImportCss} aria-label="Include imported custom CSS" />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" size="sm" onClick={close}>Cancel</Button>
              <Button
                size="sm"
                onClick={() => {
                  onApply(active.theme, importCss)
                  close()
                }}
              >
                Apply to draft
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="space-y-2 rounded-control border border-border bg-bg/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[12px] font-medium text-fg">Your share code</p>
                <label className="flex items-center gap-2 text-[11px] text-fg-muted">
                  <span>Include CSS</span>
                  <Switch checked={includeCssExport} onCheckedChange={onIncludeCssExportChange} aria-label="Include custom CSS in export and share code" />
                </label>
              </div>
              <textarea
                readOnly
                rows={3}
                value={shareCode}
                aria-label="Shareable theme code"
                className="w-full break-all rounded-control border border-border bg-field-bg p-2 font-mono text-[11px] text-fg-muted"
              />
              <Button size="sm" variant="secondary" onClick={handleCopy} className="gap-1.5">
                {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
                {copied ? 'Copied' : 'Copy code'}
              </Button>
            </div>

            <div className="space-y-2">
              <label htmlFor="paste-theme-code" className="text-[12px] font-medium text-fg">Paste a theme code</label>
              <textarea
                id="paste-theme-code"
                rows={3}
                value={paste}
                onChange={(e) => {
                  setPaste(e.target.value)
                  setPasteError(null)
                }}
                placeholder="solstice1:..."
                className="w-full rounded-control border border-border bg-field-bg p-2 font-mono text-[11px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
              />
              {pasteError && <Alert tone="danger">{pasteError}</Alert>}
              <div className="flex justify-end gap-2 pt-1">
                <Button variant="secondary" size="sm" onClick={close}>Close</Button>
                <Button size="sm" disabled={!paste.trim()} onClick={handleValidatePaste}>Review code</Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function PresetActionIcon({ label, danger, onClick, children }: {
  label: string
  danger?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'flex size-6 items-center justify-center rounded-control text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg',
        danger && 'hover:bg-danger-surface hover:text-danger',
      )}
    >
      {children}
    </button>
  )
}

export { Trash }
