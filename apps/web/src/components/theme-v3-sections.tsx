import { CalendarBlank, Plus, Trash } from '@phosphor-icons/react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import type {
  AdminThemeSettings,
  BorderStyle,
  ButtonStyle,
  CardElevation,
  EmailTheme,
  PublicConfig,
  TableStyle,
  ThemeSchedule,
} from '@/lib/api'
import { THEME_PRESETS } from '@/lib/theme-utils'
import { cn } from '@/lib/utils'

const fieldClass =
  'h-9 w-full min-w-0 rounded-control border border-field-border bg-field-bg px-3 text-[12px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none'

function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  const [typing, setTyping] = useState<string>()
  const safe = /^#[0-9a-f]{6}$/i.test(value) ? value : '#f97316'
  return (
    <div className="flex items-center justify-between gap-2 py-1.5 text-[12px]">
      <span className="text-fg-muted">{label}</span>
      <div className="flex shrink-0 items-center gap-1.5 rounded-control border border-border bg-field-bg px-1.5">
        <input type="color" aria-label={`Email ${label}`} value={safe} onChange={(e) => onChange(e.target.value)} className="size-5 cursor-pointer border-0 bg-transparent" />
        <input
          aria-label={`Email ${label} hex`}
          value={typing ?? safe}
          maxLength={7}
          spellCheck={false}
          aria-invalid={typing !== undefined}
          className="h-7 w-[66px] bg-transparent font-mono text-[11px] uppercase aria-invalid:text-danger"
          onChange={(e) => {
            const hex = e.target.value
            if (/^#[0-9a-f]{6}$/i.test(hex)) {
              setTyping(undefined)
              onChange(hex)
            } else {
              setTyping(hex)
            }
          }}
          onBlur={() => setTyping(undefined)}
        />
      </div>
    </div>
  )
}

export function ComponentStylesSection({
  borderStyle,
  cardElevation,
  buttonStyle,
  tableStyle,
  onChange,
}: {
  borderStyle: BorderStyle
  cardElevation: CardElevation
  buttonStyle: ButtonStyle
  tableStyle: TableStyle
  onChange: (patch: Partial<AdminThemeSettings>) => void
}) {
  const groups = [
    {
      id: 'border-style',
      label: 'Border style',
      value: borderStyle,
      options: [
        { id: 'subtle', label: 'Subtle' },
        { id: 'crisp', label: 'Crisp' },
        { id: 'none', label: 'None' },
      ] as const,
      apply: (v: BorderStyle) => onChange({ borderStyle: v }),
    },
    {
      id: 'card-elevation',
      label: 'Card elevation',
      value: cardElevation,
      options: [
        { id: 'flat', label: 'Flat' },
        { id: 'bordered', label: 'Bordered' },
        { id: 'elevated', label: 'Elevated' },
      ] as const,
      apply: (v: CardElevation) => onChange({ cardElevation: v }),
    },
    {
      id: 'button-style',
      label: 'Button style',
      value: buttonStyle,
      options: [
        { id: 'solid', label: 'Solid' },
        { id: 'soft', label: 'Soft' },
        { id: 'outline', label: 'Outline' },
      ] as const,
      apply: (v: ButtonStyle) => onChange({ buttonStyle: v }),
    },
    {
      id: 'table-style',
      label: 'Table style',
      value: tableStyle,
      options: [
        { id: 'lined', label: 'Lined' },
        { id: 'striped', label: 'Striped' },
        { id: 'compact', label: 'Compact' },
      ] as const,
      apply: (v: TableStyle) => onChange({ tableStyle: v }),
    },
  ]

  return (
    <div data-setting="component-styles" className="space-y-4 rounded-control border border-border bg-bg/40 p-4">
      <h2 className="text-[14px] font-semibold text-fg">Surface &amp; component style</h2>
      {groups.map((group) => (
        <div key={group.id} data-setting={group.id} className="rounded-control">
          <p className="text-[12px] font-medium text-fg">{group.label}</p>
          <div className="mt-1.5 grid grid-cols-3 gap-1.5">
            {group.options.map((opt) => (
              <Button
                key={opt.id}
                size="sm"
                aria-pressed={group.value === opt.id}
                variant={group.value === opt.id ? 'primary' : 'secondary'}
                onClick={() => group.apply(opt.id as never)}
              >
                {opt.label}
              </Button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

export function EmailPreview({ emailTheme, config }: { emailTheme: EmailTheme; config: PublicConfig }) {
  const appName = config.name || 'Solstice'
  const logo = emailTheme.logoUrl.trim()
  const safeLogo = logo && /^https?:\/\//i.test(logo) ? logo : ''
  const footer = emailTheme.footerText.trim() || `Sent by ${appName}`

  return (
    <div
      className="flex h-full w-full items-center justify-center overflow-auto rounded-control border border-border p-6"
      style={{ backgroundColor: emailTheme.backgroundColor }}
    >
      <div
        className="w-full max-w-[520px] overflow-hidden rounded-[10px] border border-[#e6e1da] bg-white shadow-sm"
        style={{ color: emailTheme.textColor }}
      >
        <div
          className="flex items-center justify-between border-b border-[#e6e1da] px-6 py-4"
          style={{ borderTop: `4px solid ${emailTheme.accentColor}` }}
        >
          {safeLogo ? (
            <img src={safeLogo} alt={appName} className="h-7 max-w-[160px] object-contain" />
          ) : (
            <span className="text-[13px] font-bold tracking-[0.14em] uppercase">{appName}</span>
          )}
          <span className="text-[11px] opacity-60">
            {emailTheme.enabled ? 'Branded template' : 'Default plain HTML'}
          </span>
        </div>

        <div className="space-y-3 px-6 py-6 text-[13px] leading-relaxed">
          <p className="font-semibold">Your sign-in code</p>
          <p>Use the one-time code below to finish signing in to {appName}.</p>
          <div
            className="inline-block rounded-[8px] px-4 py-2 font-mono text-[18px] font-bold tracking-[0.2em]"
            style={{ backgroundColor: `${emailTheme.accentColor}1a`, color: emailTheme.accentColor, border: `1px solid ${emailTheme.accentColor}55` }}
          >
            482 915
          </div>
          <p className="text-[12px] opacity-75">
            This code expires in 10 minutes. If you did not request it, you can safely ignore this message.
          </p>
        </div>

        <div className="border-t border-[#e6e1da] px-6 py-3.5 text-[11px] opacity-75" style={{ backgroundColor: emailTheme.backgroundColor }}>
          {footer}
        </div>
      </div>
    </div>
  )
}

export function EmailThemeEditor({
  value,
  onChange,
  onPreviewEmail,
}: {
  value: EmailTheme
  onChange: (next: EmailTheme) => void
  onPreviewEmail: () => void
}) {
  function patch(next: Partial<EmailTheme>) {
    onChange({ ...value, ...next })
    onPreviewEmail()
  }

  return (
    <div className="space-y-4 rounded-control border border-border bg-bg/40 p-4">
      <div data-setting="email-enabled" className="flex items-center justify-between gap-3 rounded-control">
        <div>
          <p className="text-[13px] font-semibold text-fg">Use themed email templates</p>
          <p className="text-[11px] text-fg-muted">Wraps outgoing HTML emails in your branded frame.</p>
        </div>
        <Switch checked={value.enabled} onCheckedChange={(checked) => patch({ enabled: checked })} aria-label="Use themed email templates" />
      </div>

      <div data-setting="email-colors" className="divide-y divide-border rounded-control border-t border-border pt-2">
        <ColorRow label="Accent" value={value.accentColor} onChange={(hex) => patch({ accentColor: hex })} />
        <ColorRow label="Background" value={value.backgroundColor} onChange={(hex) => patch({ backgroundColor: hex })} />
        <ColorRow label="Text" value={value.textColor} onChange={(hex) => patch({ textColor: hex })} />
      </div>

      <div data-setting="email-branding" className="space-y-3 rounded-control border-t border-border pt-3">
        <label className="block space-y-1">
          <span className="text-[12px] font-medium text-fg">Logo URL (optional)</span>
          <input
            value={value.logoUrl}
            onChange={(e) => patch({ logoUrl: e.target.value })}
            placeholder="https://panel.example/logo.png"
            className={fieldClass}
          />
        </label>
        <label className="block space-y-1">
          <span className="text-[12px] font-medium text-fg">Footer text</span>
          <input
            value={value.footerText}
            maxLength={200}
            onChange={(e) => patch({ footerText: e.target.value })}
            placeholder="Managed by your operations team"
            className={fieldClass}
          />
        </label>
      </div>
    </div>
  )
}

export function SchedulesEditor({
  schedules,
  currentTheme,
  onChange,
}: {
  schedules: ThemeSchedule[]
  currentTheme: AdminThemeSettings
  onChange: (next: ThemeSchedule[]) => void
}) {
  const today = new Date().toISOString().slice(0, 10)
  const [name, setName] = useState('')
  const [startDate, setStartDate] = useState(today)
  const [endDate, setEndDate] = useState(today)
  const [preset, setPreset] = useState('nordic')
  const [useSnapshot, setUseSnapshot] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  function addSchedule(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return setFormError('Enter a schedule name.')
    if (!startDate || !endDate || startDate > endDate) return setFormError('End date must be on or after start date.')
    if (schedules.length >= 12) return setFormError('Up to 12 schedules are supported.')
    const entry: ThemeSchedule = {
      id: `sched-${Date.now()}`,
      name: name.trim().slice(0, 60),
      startDate,
      endDate,
      preset,
      enabled: true,
      ...(useSnapshot
        ? {
            snapshot: {
              accentColor: currentTheme.accentColor,
              surfaceStyle: currentTheme.surfaceStyle,
              radius: currentTheme.radius,
              font: currentTheme.font,
              density: currentTheme.density,
            },
          }
        : {}),
    }
    onChange([...schedules, entry])
    setName('')
    setFormError(null)
  }

  return (
    <div className="space-y-4">
      <form data-setting="schedules-form" onSubmit={addSchedule} className="space-y-3 rounded-control border border-border bg-bg/40 p-4">
        <div className="flex items-center gap-2">
          <CalendarBlank size={16} className="text-accent-text" aria-hidden />
          <h2 className="text-[14px] font-semibold text-fg">Add seasonal schedule</h2>
        </div>

        <label className="block space-y-1">
          <span className="text-[12px] font-medium text-fg">Name</span>
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Winter Frost" className={fieldClass} />
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-fg-muted">Start date</span>
            <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={fieldClass} />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-fg-muted">End date</span>
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className={fieldClass} />
          </label>
        </div>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-fg-muted">Preset</span>
          <select value={preset} onChange={(e) => setPreset(e.target.value)} className={fieldClass}>
            {THEME_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>

        <div className="flex items-center justify-between gap-2 text-[12px]">
          <span className="text-fg-muted">Capture current draft snapshot</span>
          <Switch checked={useSnapshot} onCheckedChange={setUseSnapshot} aria-label="Capture current draft snapshot" />
        </div>

        {formError && <p role="alert" className="text-[11px] text-danger">{formError}</p>}

        <Button type="submit" size="sm" variant="secondary" className="gap-1.5">
          <Plus size={14} aria-hidden />
          Add schedule
        </Button>
      </form>

      <div data-setting="schedules-list" className="divide-y divide-border rounded-control border border-border bg-bg/40">
        {schedules.length === 0 ? (
          <p className="p-4 text-[12px] text-fg-muted">No scheduled themes yet.</p>
        ) : (
          schedules.map((item) => {
            const active = item.enabled && item.startDate <= today && today <= item.endDate
            return (
              <div key={item.id} className="flex items-start justify-between gap-3 p-3.5 text-[12px]">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-fg">{item.name}</span>
                    {active && (
                      <span className="rounded bg-success-surface px-1.5 py-0.5 text-[10px] font-medium text-success">
                        Active today
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-fg-muted">
                    {item.startDate} → {item.endDate} · {THEME_PRESETS.find((p) => p.id === item.preset)?.name ?? item.preset}
                    {item.snapshot ? ' (snapshot)' : ''}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Switch
                    checked={item.enabled}
                    onCheckedChange={(checked) => onChange(schedules.map((s) => (s.id === item.id ? { ...s, enabled: checked } : s)))}
                    aria-label={`Enable ${item.name}`}
                  />
                  <button
                    type="button"
                    aria-label={`Delete ${item.name}`}
                    title={`Delete ${item.name}`}
                    onClick={() => onChange(schedules.filter((s) => s.id !== item.id))}
                    className={cn('flex size-7 items-center justify-center rounded-control text-fg-muted hover:bg-danger-surface hover:text-danger')}
                  >
                    <Trash size={14} aria-hidden />
                  </button>
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
