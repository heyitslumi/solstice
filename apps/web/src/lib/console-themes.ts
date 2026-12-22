import type { AnsiColorKey, ConsoleTheme, MonoFont } from './api'

export const MONO_FONT_OPTIONS: Array<{ id: MonoFont; label: string; desc: string; stack: string }> = [
  { id: 'geist-mono', label: 'Geist Mono', desc: 'Default technical monospace', stack: "'Geist Mono Variable', ui-monospace, SFMono-Regular, Menlo, monospace" },
  { id: 'jetbrains', label: 'JetBrains Mono', desc: 'Crisp ligature-ready coding font', stack: "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace" },
  { id: 'fira', label: 'Fira Code', desc: 'Compact developer typeface', stack: "'Fira Code Variable', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, monospace" },
  { id: 'system-mono', label: 'System Mono', desc: 'Native OS monospace stack', stack: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace' },
]

export const ANSI_COLORS: Array<{ key: AnsiColorKey; label: string; group: 'normal' | 'bright' }> = [
  { key: 'black', label: 'Black', group: 'normal' },
  { key: 'red', label: 'Red', group: 'normal' },
  { key: 'green', label: 'Green', group: 'normal' },
  { key: 'yellow', label: 'Yellow', group: 'normal' },
  { key: 'blue', label: 'Blue', group: 'normal' },
  { key: 'magenta', label: 'Magenta', group: 'normal' },
  { key: 'cyan', label: 'Cyan', group: 'normal' },
  { key: 'white', label: 'White', group: 'normal' },
  { key: 'brightBlack', label: 'Bright black', group: 'bright' },
  { key: 'brightRed', label: 'Bright red', group: 'bright' },
  { key: 'brightGreen', label: 'Bright green', group: 'bright' },
  { key: 'brightYellow', label: 'Bright yellow', group: 'bright' },
  { key: 'brightBlue', label: 'Bright blue', group: 'bright' },
  { key: 'brightMagenta', label: 'Bright magenta', group: 'bright' },
  { key: 'brightCyan', label: 'Bright cyan', group: 'bright' },
  { key: 'brightWhite', label: 'Bright white', group: 'bright' },
]

export interface ConsolePreset {
  id: string
  name: string
  background: string
  foreground: string
  cursor: string
  selectionBackground: string
  ansi: Record<AnsiColorKey, string>
}

export const CONSOLE_PRESETS: ConsolePreset[] = [
  {
    id: 'solstice',
    name: 'Solstice',
    background: '#0d1117',
    foreground: '#e6edf3',
    cursor: '#fd9d1e',
    selectionBackground: '#fd9d1e55',
    ansi: {
      black: '#0d1117', red: '#f85149', green: '#3fb950', yellow: '#d29922',
      blue: '#58a6ff', magenta: '#bc8cff', cyan: '#39c5cf', white: '#b1bac4',
      brightBlack: '#6e7681', brightRed: '#ff7b72', brightGreen: '#56d364', brightYellow: '#e3b341',
      brightBlue: '#79c0ff', brightMagenta: '#d2a8ff', brightCyan: '#56d4dd', brightWhite: '#f0f6fc',
    },
  },
  {
    id: 'dracula',
    name: 'Dracula',
    background: '#282a36',
    foreground: '#f8f8f2',
    cursor: '#ff79c6',
    selectionBackground: '#44475a99',
    ansi: {
      black: '#21222c', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c',
      blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
      brightBlack: '#6272a4', brightRed: '#ff6e6e', brightGreen: '#69ff94', brightYellow: '#ffffa5',
      brightBlue: '#d6acff', brightMagenta: '#ff92df', brightCyan: '#a4ffff', brightWhite: '#ffffff',
    },
  },
  {
    id: 'nord',
    name: 'Nord',
    background: '#2e3440',
    foreground: '#d8dee9',
    cursor: '#88c0d0',
    selectionBackground: '#4c566a88',
    ansi: {
      black: '#3b4252', red: '#bf616a', green: '#a3be8c', yellow: '#ebcb8b',
      blue: '#81a1c1', magenta: '#b48ead', cyan: '#88c0d0', white: '#e5e9f0',
      brightBlack: '#4c566a', brightRed: '#d08770', brightGreen: '#a3be8c', brightYellow: '#ebcb8b',
      brightBlue: '#81a1c1', brightMagenta: '#b48ead', brightCyan: '#8fbcbb', brightWhite: '#eceff4',
    },
  },
  {
    id: 'monokai',
    name: 'Monokai',
    background: '#272822',
    foreground: '#f8f8f2',
    cursor: '#fd971f',
    selectionBackground: '#49483e99',
    ansi: {
      black: '#272822', red: '#f92672', green: '#a6e22e', yellow: '#f4bf75',
      blue: '#66d9ef', magenta: '#ae81ff', cyan: '#a1efe4', white: '#f8f8f2',
      brightBlack: '#75715e', brightRed: '#f92672', brightGreen: '#a6e22e', brightYellow: '#e6db74',
      brightBlue: '#66d9ef', brightMagenta: '#ae81ff', brightCyan: '#a1efe4', brightWhite: '#f9f8f5',
    },
  },
  {
    id: 'solarized',
    name: 'Solarized',
    background: '#002b36',
    foreground: '#839496',
    cursor: '#b58900',
    selectionBackground: '#073642cc',
    ansi: {
      black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900',
      blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
      brightBlack: '#586e75', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83',
      brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3',
    },
  },
  {
    id: 'high-contrast',
    name: 'High contrast',
    background: '#000000',
    foreground: '#ffffff',
    cursor: '#ffff00',
    selectionBackground: '#ffffff44',
    ansi: {
      black: '#000000', red: '#ff5555', green: '#55ff55', yellow: '#ffff55',
      blue: '#5599ff', magenta: '#ff55ff', cyan: '#55ffff', white: '#cccccc',
      brightBlack: '#888888', brightRed: '#ff8888', brightGreen: '#88ff88', brightYellow: '#ffff88',
      brightBlue: '#88bbff', brightMagenta: '#ff88ff', brightCyan: '#88ffff', brightWhite: '#ffffff',
    },
  },
]

export const DEFAULT_CONSOLE_THEME: ConsoleTheme = {
  preset: 'solstice',
  cursorStyle: 'bar',
  lineHeight: 1.25,
}

export function resolveMonoFontStack(monoFont?: MonoFont): string {
  return (MONO_FONT_OPTIONS.find((item) => item.id === monoFont) ?? MONO_FONT_OPTIONS[0]).stack
}

export function resolveConsoleTheme(input?: Partial<ConsoleTheme>, monoFont?: MonoFont) {
  const base = CONSOLE_PRESETS.find((item) => item.id === input?.preset) ?? CONSOLE_PRESETS[0]
  const background = input?.background ?? base.background
  const foreground = input?.foreground ?? base.foreground
  const cursor = input?.cursor ?? base.cursor
  const selectionBackground = input?.selectionBackground ?? base.selectionBackground
  const ansi = { ...base.ansi, ...(input?.ansi ?? {}) }
  const cursorStyle: ConsoleTheme['cursorStyle'] =
    input?.cursorStyle === 'block' || input?.cursorStyle === 'underline' ? input.cursorStyle : 'bar'
  const rawLineHeight = Number(input?.lineHeight)
  const lineHeight = Number.isFinite(rawLineHeight) ? Math.min(1.8, Math.max(1, rawLineHeight)) : 1.25

  return {
    preset: input?.preset ?? base.id,
    cursorStyle,
    lineHeight,
    fontFamily: resolveMonoFontStack(monoFont),
    theme: {
      background,
      foreground,
      cursor,
      cursorAccent: background,
      selectionBackground,
      ...ansi,
    },
    ansi,
    background,
    foreground,
    cursor,
    selectionBackground,
  }
}
