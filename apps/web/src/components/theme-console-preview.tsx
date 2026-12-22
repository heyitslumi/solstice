import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { AnsiColorKey, ConsoleCursorStyle, ConsoleTheme, MonoFont } from '@/lib/api'
import { ANSI_COLORS, CONSOLE_PRESETS, resolveConsoleTheme } from '@/lib/console-themes'
import { cn } from '@/lib/utils'

function ConsoleColorInput({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  const [typing, setTyping] = useState<string>()
  const safeHex = /^#[a-f0-9]{6}$/i.test(value) ? value : '#000000'
  return (
    <div className="flex items-center justify-between gap-2 py-1.5 text-xs">
      <span className="truncate text-fg-muted">{label}</span>
      <div className="flex shrink-0 items-center gap-1.5 rounded-control border border-border bg-field-bg px-1.5">
        <input
          type="color"
          aria-label={`Console ${label}`}
          value={safeHex}
          onChange={(e) => onChange(e.target.value)}
          className="size-5 cursor-pointer border-0 bg-transparent"
        />
        <input
          aria-label={`Console ${label} hex`}
          value={typing ?? safeHex}
          maxLength={7}
          spellCheck={false}
          aria-invalid={typing !== undefined}
          className="h-7 w-[66px] bg-transparent font-mono text-[11px] uppercase aria-invalid:text-danger"
          onChange={(e) => {
            const hex = e.target.value
            if (/^#[a-f0-9]{6}$/i.test(hex)) {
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

export function ConsolePreview({ consoleTheme, monoFont }: { consoleTheme: ConsoleTheme; monoFont: MonoFont }) {
  const r = resolveConsoleTheme(consoleTheme, monoFont)
  const cursorNode =
    r.cursorStyle === 'block' ? (
      <span className="inline-block w-[0.6ch] align-middle" style={{ backgroundColor: r.cursor, color: r.background }}>&nbsp;</span>
    ) : r.cursorStyle === 'underline' ? (
      <span className="inline-block w-[0.75ch] border-b-2 align-baseline" style={{ borderColor: r.cursor }}>&nbsp;</span>
    ) : (
      <span className="inline-block h-[1em] w-[2px] align-middle" style={{ backgroundColor: r.cursor }} />
    )

  return (
    <div
      className="flex h-full w-full max-w-[820px] flex-col overflow-hidden rounded-control border border-border shadow-lg"
      style={{ backgroundColor: r.background, color: r.foreground, fontFamily: r.fontFamily }}
    >
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-2 text-[11px]" style={{ color: r.ansi.brightBlack }}>
        <span>atlas-api — root@fra-01</span>
        <span className="font-mono uppercase">{r.preset} · {r.cursorStyle} · {r.lineHeight.toFixed(2)}×</span>
      </div>
      <div className="flex-1 overflow-auto p-4 text-[13px]" style={{ lineHeight: r.lineHeight }}>
        <p>
          <span style={{ color: r.ansi.green }}>root@atlas-api</span>
          <span style={{ color: r.ansi.brightBlack }}>:</span>
          <span style={{ color: r.ansi.blue }}>~</span>
          <span style={{ color: r.ansi.brightBlack }}># </span>
          <span>systemctl status incus --no-pager</span>
        </p>
        <p>
          <span style={{ color: r.ansi.brightGreen }}>●</span>{' '}
          <span className="font-semibold">incus.service</span> — Incus Container &amp; VM Manager
        </p>
        <p className="pl-3">
          Active: <span style={{ color: r.ansi.green }}>active (running)</span> since Thu 2026-12-10 08:14:22 UTC
        </p>
        <p className="mt-2">
          <span style={{ color: r.ansi.green }}>root@atlas-api</span>
          <span style={{ color: r.ansi.brightBlack }}>:</span>
          <span style={{ color: r.ansi.blue }}>/srv/app</span>
          <span style={{ color: r.ansi.brightBlack }}># </span>
          <span>ls -la</span>
        </p>
        <p>
          <span style={{ color: r.ansi.brightBlack }}>drwxr-xr-x 4 root root 4096 Dec 22 09:41 </span>
          <span style={{ color: r.ansi.blue }}>config/</span>
        </p>
        <p>
          <span style={{ color: r.ansi.brightBlack }}>-rwxr-xr-x 1 root root 1824 Dec 22 09:40 </span>
          <span style={{ color: r.ansi.green }}>deploy.sh</span>
        </p>
        <p>
          <span style={{ color: r.ansi.brightBlack }}>-rw-r--r-- 1 root root  412 Dec 22 09:38 </span>
          <span style={{ color: r.ansi.yellow }}>warnings.log</span>
          <span style={{ color: r.ansi.brightBlack }}> · </span>
          <span style={{ color: r.ansi.red }}>1 failed probe</span>
        </p>
        <p className="mt-2">
          <span style={{ color: r.ansi.magenta }}>[info]</span>{' '}
          <span style={{ color: r.ansi.cyan }}>snapshot</span>{' '}
          <span className="rounded px-1" style={{ backgroundColor: r.selectionBackground }}>daily-backup</span>{' '}
          verified in 0.42s
        </p>
        <p className="mt-2">
          <span style={{ color: r.ansi.green }}>root@atlas-api</span>
          <span style={{ color: r.ansi.brightBlack }}>:</span>
          <span style={{ color: r.ansi.blue }}>/srv/app</span>
          <span style={{ color: r.ansi.brightBlack }}># </span>
          {cursorNode}
        </p>
      </div>
      <div className="border-t border-white/10 px-4 py-3">
        <p className="mb-1.5 text-[10px] tracking-wider uppercase" style={{ color: r.ansi.brightBlack }}>
          ANSI 16-color palette
        </p>
        <div className="grid grid-cols-8 gap-1">
          {ANSI_COLORS.map(({ key, label }) => (
            <div key={key} title={`${label}: ${r.ansi[key]}`} className="h-4 rounded-[3px] border border-white/10" style={{ backgroundColor: r.ansi[key] }} />
          ))}
        </div>
      </div>
    </div>
  )
}

export function ConsoleThemeEditor({
  value,
  onChange,
  onPreviewConsole,
}: {
  value: ConsoleTheme
  onChange: (next: ConsoleTheme) => void
  onPreviewConsole: () => void
}) {
  const [showAnsi, setShowAnsi] = useState(false)
  const resolved = resolveConsoleTheme(value)

  function updateCore(patch: Partial<ConsoleTheme>) {
    onChange({ ...value, ...patch })
    onPreviewConsole()
  }

  function updateAnsi(key: AnsiColorKey, hex: string) {
    onChange({ ...value, ansi: { ...(value.ansi ?? {}), [key]: hex } })
    onPreviewConsole()
  }

  const hasOverrides = Boolean(
    value.background || value.foreground || value.cursor || value.selectionBackground || (value.ansi && Object.keys(value.ansi).length > 0),
  )

  return (
    <div className="flex flex-col gap-5">
      <div data-setting="console-preset" className="rounded-control border border-border bg-bg/40 p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-[14px] font-semibold text-fg">Terminal palette</h2>
          {hasOverrides && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-[11px]"
              onClick={() => updateCore({ background: undefined, foreground: undefined, cursor: undefined, selectionBackground: undefined, ansi: {} })}
            >
              Reset overrides
            </Button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {CONSOLE_PRESETS.map((preset) => {
            const active = value.preset === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  onChange({ preset: preset.id, cursorStyle: value.cursorStyle, lineHeight: value.lineHeight })
                  onPreviewConsole()
                }}
                className={cn(
                  'flex flex-col gap-2 rounded-control border p-2.5 text-left transition-colors',
                  active ? 'border-accent bg-accent/10 ring-1 ring-accent/40' : 'border-border bg-surface-2/40 hover:bg-surface-2',
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="truncate text-[12px] font-medium text-fg">{preset.name}</span>
                  <span className="size-3 shrink-0 rounded-full border border-white/15" style={{ backgroundColor: preset.cursor }} />
                </div>
                <div className="flex h-3 w-full overflow-hidden rounded-[3px] border border-white/10" style={{ backgroundColor: preset.background }}>
                  {(['red', 'green', 'yellow', 'blue', 'magenta', 'cyan'] as const).map((k) => (
                    <span key={k} className="flex-1" style={{ backgroundColor: preset.ansi[k] }} />
                  ))}
                </div>
              </button>
            )
          })}
        </div>
      </div>

      <div className="rounded-control border border-border bg-bg/40 p-4">
        <div data-setting="console-cursor">
          <p className="text-[12px] font-medium text-fg">Cursor style</p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {(['block', 'bar', 'underline'] as ConsoleCursorStyle[]).map((style) => (
              <Button
                key={style}
                size="sm"
                aria-pressed={value.cursorStyle === style}
                variant={value.cursorStyle === style ? 'primary' : 'secondary'}
                onClick={() => updateCore({ cursorStyle: style })}
              >
                {style === 'block' ? 'Block' : style === 'bar' ? 'Bar' : 'Underline'}
              </Button>
            ))}
          </div>
        </div>

        <div data-setting="console-line-height" className="mt-4">
          <div className="flex items-center justify-between text-[12px]">
            <label htmlFor="console-line-height" className="font-medium text-fg">Line height</label>
            <span className="font-mono text-fg-muted">{value.lineHeight.toFixed(2)}</span>
          </div>
          <input
            id="console-line-height"
            type="range"
            min={1}
            max={1.8}
            step={0.05}
            value={value.lineHeight}
            onChange={(e) => updateCore({ lineHeight: Number(e.target.value) })}
            className="mt-2 w-full accent-accent"
          />
        </div>
      </div>

      <div data-setting="console-colors" className="rounded-control border border-border bg-bg/40 p-4">
        <h3 className="mb-2 text-[13px] font-semibold text-fg">Core colors</h3>
        <div className="divide-y divide-border">
          <ConsoleColorInput label="Background" value={resolved.background} onChange={(hex) => updateCore({ background: hex })} />
          <ConsoleColorInput label="Foreground" value={resolved.foreground} onChange={(hex) => updateCore({ foreground: hex })} />
          <ConsoleColorInput label="Cursor" value={resolved.cursor} onChange={(hex) => updateCore({ cursor: hex })} />
        </div>

        <button
          type="button"
          aria-expanded={showAnsi}
          onClick={() => setShowAnsi((prev) => !prev)}
          className="mt-3 flex w-full items-center justify-between rounded-control border border-border bg-surface-2/40 px-3 py-2 text-[12px] font-medium text-fg hover:bg-surface-2"
        >
          <span>ANSI 16-color overrides</span>
          <span className="text-[11px] text-fg-muted">{showAnsi ? 'Hide' : 'Show'}</span>
        </button>

        {showAnsi && (
          <div data-setting="console-ansi" className="mt-3 space-y-3">
            {(['normal', 'bright'] as const).map((group) => (
              <div key={group}>
                <p className="mb-1 text-[11px] font-medium tracking-wider text-fg-subtle uppercase">
                  {group === 'normal' ? 'Normal (0–7)' : 'Bright (8–15)'}
                </p>
                <div className="divide-y divide-border">
                  {ANSI_COLORS.filter((c) => c.group === group).map((c) => (
                    <ConsoleColorInput
                      key={c.key}
                      label={c.label}
                      value={resolved.ansi[c.key]}
                      onChange={(hex) => updateAnsi(c.key, hex)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
