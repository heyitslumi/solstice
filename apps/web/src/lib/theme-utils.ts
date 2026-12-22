import type { AdminThemeSettings, ThemePalette } from './api'
import { resolveMonoFontStack } from './console-themes'

export type LightStyle = 'paper' | 'mist' | 'moss' | 'frost' | 'white' | 'blush' | 'lilac'
export type DarkStyle = 'midnight' | 'oled' | 'slate' | 'zinc' | 'contrast' | 'grayscale'

export interface ThemePreset {
  id: string
  name: string
  description: string
  accentColor: string
  surfaceStyle: DarkStyle
  lightStyle: LightStyle
  radius: 'sharp' | 'default' | 'round' | 'pill'
  font: 'geist' | 'inter' | 'roboto' | 'system' | 'mono'
}

export const DARK_SURFACES: Record<DarkStyle, { bg: string; surface: string; surface2: string; border: string; borderStrong: string; fg?: string }> = {
  midnight: { bg: '#050505', surface: '#0e0e0e', surface2: '#171717', border: '#242424', borderStrong: '#3a3a3a' },
  oled: { bg: '#000000', surface: '#0a0a0a', surface2: '#141414', border: '#222222', borderStrong: '#333333' },
  slate: { bg: '#0b1120', surface: '#131c31', surface2: '#1e293b', border: '#29354d', borderStrong: '#3d4d6e' },
  zinc: { bg: '#09090b', surface: '#121215', surface2: '#1c1c21', border: '#27272a', borderStrong: '#3f3f46' },
  contrast: { bg: '#000000', surface: '#050505', surface2: '#111111', border: '#666666', borderStrong: '#999999', fg: '#ffffff' },
  grayscale: { bg: '#111111', surface: '#191919', surface2: '#232323', border: '#343434', borderStrong: '#4c4c4c', fg: '#f4f4f4' },
}

/* Light-mode surface treatments, one per preset. Kept deliberately subtle:
   near-white surfaces with a whisper of the preset's hue. */
export const LIGHT_STYLES: Record<LightStyle, { bg: string; surface: string; surface2: string; border: string; borderStrong: string }> = {
  paper: { bg: '#faf7f2', surface: '#fffdf9', surface2: '#f3ede3', border: '#e7ddcd', borderStrong: '#d3c5ab' },
  mist: { bg: '#f2f4f7', surface: '#fcfdfe', surface2: '#e8ecf1', border: '#dbe1e9', borderStrong: '#bcc6d2' },
  moss: { bg: '#f1f6f1', surface: '#fcfffc', surface2: '#e6efe6', border: '#d5e2d5', borderStrong: '#b3c8b3' },
  frost: { bg: '#eef4fa', surface: '#f8fcfe', surface2: '#e2ecf5', border: '#d2dfee', borderStrong: '#aec6dd' },
  white: { bg: '#ffffff', surface: '#ffffff', surface2: '#f4f4f5', border: '#e4e4e7', borderStrong: '#c9c9ce' },
  blush: { bg: '#faf2f4', surface: '#fffbfc', surface2: '#f5e6ea', border: '#ecd3da', borderStrong: '#d9aeb9' },
  lilac: { bg: '#f5f2fa', surface: '#fdfcff', surface2: '#eae5f4', border: '#d9cfee', borderStrong: '#bdaed9' },
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'solstice',
    name: 'Sunset',
    description: 'Warm gold, ember orange and near-black neutral surfaces (Official)',
    accentColor: '#fd9d1e',
    surfaceStyle: 'midnight',
    lightStyle: 'paper',
    radius: 'default',
    font: 'geist',
  },
  {
    id: 'cyberpunk',
    name: 'Cyberpunk Neon',
    description: 'Electric cyan highlight over deep midnight black',
    accentColor: '#06b6d4',
    surfaceStyle: 'midnight',
    lightStyle: 'mist',
    radius: 'sharp',
    font: 'mono',
  },
  {
    id: 'emerald',
    name: 'Emerald Forest',
    description: 'Lush emerald green on balanced dark slate surfaces',
    accentColor: '#10b981',
    surfaceStyle: 'slate',
    lightStyle: 'moss',
    radius: 'default',
    font: 'inter',
  },
  {
    id: 'nordic',
    name: 'Nordic Frost',
    description: 'Arctic sky blue with soft rounded curves and cool slate',
    accentColor: '#38bdf8',
    surfaceStyle: 'slate',
    lightStyle: 'frost',
    radius: 'round',
    font: 'inter',
  },
  {
    id: 'oled',
    name: 'OLED Pitch Black',
    description: 'True #000000 monochrome with sharp corners',
    accentColor: '#ffffff',
    surfaceStyle: 'oled',
    lightStyle: 'white',
    radius: 'sharp',
    font: 'geist',
  },
  {
    id: 'high-contrast',
    name: 'High contrast',
    description: 'Strong borders and crisp yellow accent for readability',
    accentColor: '#facc15',
    surfaceStyle: 'contrast',
    lightStyle: 'white',
    radius: 'sharp',
    font: 'geist',
  },
  {
    id: 'grayscale',
    name: 'Grayscale',
    description: 'Calm monochrome surfaces with neutral contrast',
    accentColor: '#d4d4d8',
    surfaceStyle: 'grayscale',
    lightStyle: 'white',
    radius: 'default',
    font: 'geist',
  },
  {
    id: 'rose',
    name: 'Rose Quartz',
    description: 'Vibrant crimson rose with smooth rounded geometry',
    accentColor: '#f43f5e',
    surfaceStyle: 'zinc',
    lightStyle: 'blush',
    radius: 'round',
    font: 'geist',
  },
  {
    id: 'amethyst',
    name: 'Royal Amethyst',
    description: 'Deep royal purple with modern balanced curves',
    accentColor: '#a855f7',
    surfaceStyle: 'midnight',
    lightStyle: 'lilac',
    radius: 'default',
    font: 'geist',
  },
]

export interface ThemeConfigInput {
  palettes?: AdminThemeSettings['palettes']
  density?: AdminThemeSettings['density']
  monoFont?: AdminThemeSettings['monoFont']
  sidebarMode?: AdminThemeSettings['sidebarMode']
  motion?: AdminThemeSettings['motion']
  borderStyle?: AdminThemeSettings['borderStyle']
  cardElevation?: AdminThemeSettings['cardElevation']
  buttonStyle?: AdminThemeSettings['buttonStyle']
  tableStyle?: AdminThemeSettings['tableStyle']
  panelBackgroundUrl?: string
  panelBackgroundDim?: number
  panelBackgroundBlur?: number
  sidebarFooter?: string
  accentColor?: string
  surfaceStyle?: string
  lightStyle?: string
  radius?: string
  font?: string
  customCss?: string
}

const FALLBACK_ACCENT = '#fd9d1e'

function parseHexColor(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
  if (!match) return null
  let digits = match[1]
  if (digits.length === 3) {
    digits = digits
      .split('')
      .map((d) => d + d)
      .join('')
  }
  const num = parseInt(digits, 16)
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255]
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

export function contrastRatio(a: string, b: string): number {
  const rgbA = parseHexColor(a)
  const rgbB = parseHexColor(b)
  if (!rgbA || !rgbB) return 21
  const [lighter, darker] = [relativeLuminance(rgbA), relativeLuminance(rgbB)].sort((x, y) => y - x)
  return (lighter + 0.05) / (darker + 0.05)
}

export const paletteLabels: ThemePalette = {
  bg: 'Background', surface: 'Surface', border: 'Border', fg: 'Text', 'fg-muted': 'Muted text',
  accent: 'Accent', 'accent-fg': 'Text on accent', 'accent-text': 'Links',
}

function accentBlock(selector: string, accent: string, includeText: boolean): string {
  return `
${selector} {
  --accent: ${accent};
  --ring: ${accent};
  --color-sun-500: ${accent};${includeText ? `\n  --accent-text: ${accent};` : ''}
  --accent-hover: color-mix(in oklab, ${accent} 85%, white);
  --accent-active: color-mix(in oklab, ${accent} 85%, black);
}`
}

export function generateThemeCss(config: ThemeConfigInput): string {
  const rules: string[] = []

  // Accent color. Extreme accents are scoped to the mode they remain visible
  // in: near-white vanishes on light surfaces, near-black on dark ones. The
  // other mode falls back to the default amber so controls never go invisible.
  const accent = config.accentColor?.trim()
  if (accent && accent.toLowerCase() !== FALLBACK_ACCENT) {
    const nearWhite = contrastRatio(accent, '#ffffff') < 1.5
    const nearBlack = !nearWhite && contrastRatio(accent, '#000000') < 1.5
    if (nearWhite) {
      rules.push(accentBlock(':root', FALLBACK_ACCENT, false))
      rules.push(accentBlock('.dark', accent, true))
    } else if (nearBlack) {
      rules.push(accentBlock(':root', accent, false))
      rules.push(accentBlock('.dark', FALLBACK_ACCENT, true))
    } else {
      rules.push(accentBlock(':root', accent, false))
      rules.push(accentBlock('.dark', accent, true))
    }
  }

  // Radius
  if (config.radius === 'sharp') {
    rules.push(`
:root, .dark {
  --radius-control: 0.25rem !important;
  --radius-panel: 0.375rem !important;
}`)
  } else if (config.radius === 'round') {
    rules.push(`
:root, .dark {
  --radius-control: 0.875rem !important;
  --radius-panel: 1.5rem !important;
}`)
  } else if (config.radius === 'pill') {
    rules.push(`
:root, .dark {
  --radius-control: 9999px !important;
  --radius-panel: 1.5rem !important;
}`)
  }

  // Surface Style (dark mode)
  if (config.surfaceStyle && config.surfaceStyle !== 'midnight' && config.surfaceStyle in DARK_SURFACES) {
    const dark = DARK_SURFACES[config.surfaceStyle as DarkStyle]
    rules.push(`
.dark {
  --bg: ${dark.bg} !important;
  --surface: ${dark.surface} !important;
  --surface-2: ${dark.surface2} !important;
  --border: ${dark.border} !important;
  --border-strong: ${dark.borderStrong} !important;${dark.fg ? `\n  --fg: ${dark.fg} !important;` : ''}
}`)
  }

  // Light surface treatment (light mode only). Scoped to :root without
  // .dark: the !important flags would otherwise beat the dark theme and
  // wash dark mode out with light surfaces.
  if (config.lightStyle && config.lightStyle !== 'paper' && LIGHT_STYLES[config.lightStyle as LightStyle]) {
    const light = LIGHT_STYLES[config.lightStyle as LightStyle]
    rules.push(`
:root:not(.dark) {
  --bg: ${light.bg} !important;
  --surface: ${light.surface} !important;
  --surface-2: ${light.surface2} !important;
  --border: ${light.border} !important;
  --border-strong: ${light.borderStrong} !important;
}`)
  }

  // Font family
  if (config.font === 'inter') {
    rules.push(`body { font-family: 'Inter Variable', 'Inter', system-ui, sans-serif !important; }`)
  } else if (config.font === 'roboto') {
    rules.push(`body { font-family: 'Roboto Variable', 'Roboto', system-ui, sans-serif !important; }`)
  } else if (config.font === 'system') {
    rules.push(`body { font-family: system-ui, -apple-system, sans-serif !important; }`)
  } else if (config.font === 'mono') {
    rules.push(`body { font-family: var(--font-mono) !important; }`)
  }

  // Monospace font family
  if (config.monoFont && config.monoFont !== 'geist-mono') {
    const stack = resolveMonoFontStack(config.monoFont)
    rules.push(`:root, .dark { --font-mono: ${stack} !important; }`)
  }

  for (const mode of ['dark', 'light'] as const) {
    const colors = config.palettes?.[mode]
    if (!colors) continue
    const selector = mode === 'dark' ? ':root.dark' : ':root:not(.dark)'
    const overrides = Object.entries(colors).filter(([key, value]) =>
      Object.hasOwn(paletteLabels, key) && /^#[0-9a-f]{6}$/i.test(value))
    if (overrides.some(([key]) => key === 'accent')) rules.push(accentBlock(selector, colors.accent!, false))
    rules.push(`${selector} {${overrides.map(([key, value]) => `--${key}:${value} !important;`).join('')}}`)
  }
  if (config.density === 'compact') {
    rules.push(`@media (min-width: 768px) {
      main, aside, header { --spacing: 0.21875rem; }
    }`)
  }
  if (config.motion === 'reduced') {
    rules.push(`*, *::before, *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
      scroll-behavior: auto !important;
    }`)
  }

  // Surface & component styles
  if (config.borderStyle === 'crisp') {
    rules.push(`:root { --border: #c6bdb0 !important; --border-strong: #9f9587 !important; }
.dark { --border: #383838 !important; --border-strong: #525252 !important; }`)
  } else if (config.borderStyle === 'none') {
    rules.push(`:root, .dark { --border: transparent !important; --border-strong: transparent !important; }`)
  }

  if (config.cardElevation === 'flat') {
    rules.push(`.rounded-panel { box-shadow: none !important; }`)
  } else if (config.cardElevation === 'elevated') {
    rules.push(`.rounded-panel { box-shadow: 0 10px 30px -12px rgba(0,0,0,0.18), 0 2px 6px -2px rgba(0,0,0,0.08) !important; }
.dark .rounded-panel { box-shadow: 0 16px 38px -14px rgba(0,0,0,0.65), inset 0 1px 0 rgba(255,255,255,0.06) !important; }`)
  }

  if (config.buttonStyle === 'soft') {
    rules.push(`button[data-variant="primary"], a[data-variant="primary"] {
      background-color: color-mix(in oklab, var(--accent) 18%, var(--surface)) !important;
      color: var(--accent-text) !important;
      border: 1px solid color-mix(in oklab, var(--accent) 38%, transparent) !important;
      box-shadow: none !important;
    }
    button[data-variant="primary"]:hover, a[data-variant="primary"]:hover {
      background-color: color-mix(in oklab, var(--accent) 26%, var(--surface)) !important;
    }`)
  } else if (config.buttonStyle === 'outline') {
    rules.push(`button[data-variant="primary"], a[data-variant="primary"] {
      background-color: transparent !important;
      color: var(--fg) !important;
      border: 1px solid var(--fg) !important;
      box-shadow: none !important;
    }
    button[data-variant="primary"]:hover, a[data-variant="primary"]:hover {
      background-color: color-mix(in oklab, var(--fg) 8%, transparent) !important;
    }`)
  }

  if (config.tableStyle === 'striped') {
    rules.push(`table tbody tr:nth-child(even) { background-color: color-mix(in oklab, var(--surface-2) 55%, transparent); }`)
  } else if (config.tableStyle === 'compact') {
    rules.push(`table th, table td { padding-top: 0.375rem !important; padding-bottom: 0.375rem !important; }`)
  }

  // Custom CSS injection
  if (config.customCss?.trim()) {
    rules.push(`\n/* Custom CSS */\n${config.customCss.trim()}`)
  }

  return rules.join('\n')
}

export function applyThemeToDom(config: ThemeConfigInput) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (config.sidebarMode === 'slim') root.dataset.sidebar = 'slim'
  else delete root.dataset.sidebar
  if (config.motion === 'reduced') root.dataset.motion = 'reduced'
  else delete root.dataset.motion
  if (config.sidebarFooter?.trim()) root.dataset.sidebarFooter = config.sidebarFooter.trim().slice(0, 120)
  else delete root.dataset.sidebarFooter
  const bgUrl = config.panelBackgroundUrl?.trim()
  const safeBg = bgUrl && ((bgUrl.startsWith('/') && !bgUrl.startsWith('//')) || /^https?:\/\//i.test(bgUrl)) ? bgUrl : ''
  if (safeBg) root.dataset.panelBg = JSON.stringify({ url: safeBg, dim: config.panelBackgroundDim ?? 80, blur: config.panelBackgroundBlur ?? 0 })
  else delete root.dataset.panelBg

  let el = document.getElementById('solstice-theme-override') as HTMLStyleElement | null
  const css = generateThemeCss(config)

  if (!css.trim()) {
    if (el) el.remove()
    return
  }

  if (!el) {
    el = document.createElement('style')
    el.id = 'solstice-theme-override'
    document.head.appendChild(el)
  }
  el.textContent = css
}
