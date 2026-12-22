import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { ThemePalette } from '@/lib/api'
import { contrastRatio, paletteLabels } from '@/lib/theme-utils'

type Token = keyof ThemePalette
const checks: [Token, Token][] = [
  ['fg', 'surface'], ['fg', 'bg'], ['fg-muted', 'surface'], ['fg-muted', 'bg'],
  ['accent-text', 'surface'], ['accent-text', 'bg'], ['accent-fg', 'accent'],
]

function ColorField({ label, value, change }: { label: string; value: string; change: (hex: string) => void }) {
  const [typing, setTyping] = useState<string>()
  return (
    <div className="flex items-center justify-between gap-2 py-2">
      <span>{label}</span>
      <div className="flex items-center gap-2 rounded-control border border-border bg-field-bg px-2">
        <input type="color" aria-label={label} value={value} onChange={e => change(e.target.value)}
          className="size-6 cursor-pointer border-0 bg-transparent" />
        <input aria-label={`${label} hex`} value={typing ?? value} maxLength={7} spellCheck={false}
          className="h-8 w-16 bg-transparent font-mono text-xs uppercase aria-invalid:text-danger"
          aria-invalid={typing !== undefined}
          onChange={e => {
            const hex = e.target.value
            if (/^#[a-f0-9]{6}$/i.test(hex)) {
              setTyping(undefined)
              change(hex)
            } else setTyping(hex)
          }}
          onBlur={() => setTyping(undefined)} />
      </div>
    </div>
  )
}

export function ThemePaletteEditor({ colors, change }: {
  colors: ThemePalette
  change: (patch: Partial<ThemePalette>) => void
}) {
  const warnings = checks.filter(([text, bg]) => contrastRatio(colors[text], colors[bg]) < 4.5)
  return (
    <div className="text-[13px]">
      <div className="divide-y divide-border">
        {(Object.keys(paletteLabels) as Token[]).map(key => (
          <ColorField key={key} label={paletteLabels[key]} value={colors[key]} change={hex => change({ [key]: hex })} />
        ))}
      </div>
      <div className="mt-3 rounded-control border border-border p-3 text-xs" aria-live="polite">
        <p className="font-medium">{warnings.length ? 'Contrast below 4.5:1' : 'Text contrast meets 4.5:1'}</p>
        {warnings.map(([text, bg]) => {
          const ratio = contrastRatio(colors[text], colors[bg])
          const fix = contrastRatio('#ffffff', colors[bg]) >= 4.5 ? '#ffffff' : '#000000'
          return (
            <div key={text + bg} className="mt-2 flex items-center justify-between gap-2">
              <span>{paletteLabels[text]} on {paletteLabels[bg].toLowerCase()} · {ratio.toFixed(2)}:1</span>
              <Button size="sm" variant="secondary" aria-label={`Fix ${paletteLabels[text]} on ${paletteLabels[bg]}`}
                onClick={() => change({ [text]: fix })}>Fix</Button>
            </div>
          )
        })}
        <p className="mt-1 text-fg-muted">Checks palette colors only, before custom CSS.</p>
      </div>
    </div>
  )
}
