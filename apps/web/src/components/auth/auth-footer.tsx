import { useAppConfig } from '@/lib/config'

export function AuthFooter() {
  const { config } = useAppConfig()
  const name = config.name || 'Solstice'
  return (
    <footer className="auth-footer border-t border-border">
      <div className="px-5 py-4 sm:px-8 lg:px-12">
        <p className="font-mono text-[11px] tracking-wide text-fg-subtle">
          © {new Date().getFullYear()} {name} — powered by{' '}
          <a
            href="https://solstice.host"
            target="_blank"
            rel="noreferrer"
            className="transition-colors hover:text-accent-text"
          >
            Solstice
          </a>
        </p>
      </div>
    </footer>
  )
}
