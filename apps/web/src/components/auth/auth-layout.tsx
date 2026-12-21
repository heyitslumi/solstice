import { Fragment, type ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'

import { AuthFooter } from '@/components/auth/auth-footer'
import { WelcomeBand } from '@/components/auth/welcome-band'
import { useAppConfig } from '@/lib/config'

function Brand() {
  const { config } = useAppConfig()
  return (
    <div className="flex items-center gap-2.5">
      <img
        src={config.icon || '/brand/mark.svg'}
        alt=""
        className="h-8 w-auto max-w-[32px] max-h-[32px] shrink-0 object-contain"
      />
      <span className="text-[13px] leading-none font-semibold tracking-[0.24em] text-fg uppercase">
        {config.name || 'Solstice'}
      </span>
    </div>
  )
}

function AuthBackdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute inset-0 hairline-grid text-white/[0.03]" />
      <div className="absolute -top-48 -right-48 size-[38rem] rounded-full sun-glow opacity-20 blur-[100px]" />
      <div className="absolute -bottom-56 -left-40 size-[32rem] rounded-full sun-glow opacity-10 blur-[100px]" />
    </div>
  )
}

function AuthLegal() {
  const { config } = useAppConfig()
  const links = [
    { label: 'Terms of Service', href: config.legalTermsUrl?.trim() },
    { label: 'Acceptable Use Policy', href: config.legalAupUrl?.trim() },
    { label: 'Privacy Policy', href: config.legalPrivacyUrl?.trim() },
  ].filter((item): item is { label: string; href: string } => Boolean(item.href))

  if (links.length === 0) return null

  return (
    <p className="mt-8 text-center text-[12px] leading-[1.6] text-balance text-fg-muted">
      By continuing, you agree to our{' '}
      {links.map((link, index) => (
        <Fragment key={link.label}>
          {index > 0 ? (index === links.length - 1 ? (links.length > 2 ? ', and ' : ' and ') : ', ') : ''}
          <a
            href={link.href}
            target="_blank"
            rel="noreferrer"
            className="text-fg underline decoration-white/20 underline-offset-4 transition-colors hover:text-accent-text hover:decoration-accent/60"
          >
            {link.label}
          </a>
        </Fragment>
      ))}
      .
    </p>
  )
}

const LOGIN_LAYOUTS = ['split', 'centered', 'panels', 'flat'] as const

export function AuthLayout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  const [searchParams] = useSearchParams()
  const { config } = useAppConfig()
  const preview = searchParams.get('preview') === '1'
  const requested = searchParams.get('layout')
  const layout =
    preview && LOGIN_LAYOUTS.includes(requested as (typeof LOGIN_LAYOUTS)[number])
      ? (requested as (typeof LOGIN_LAYOUTS)[number])
      : (config.loginLayout ?? 'split')

  // The auth surface is a fixed dark poster, so the form, preview and legal
  // text stay consistent across the user's saved panel theme.
  const content = (
    <div key={pathname} className="mx-auto w-full max-w-[400px]">
      {children}
      <AuthLegal />
    </div>
  )

  if (layout === 'split') {
    return (
      <div className="dark flex min-h-[100dvh] bg-bg font-sans text-fg antialiased lg:h-[100dvh] lg:min-h-0 lg:overflow-hidden">
        <div className="relative isolate flex min-h-[100dvh] min-w-0 flex-1 flex-col px-5 pt-6 pb-0 sm:px-8 sm:pt-7 lg:h-[100dvh] lg:min-h-0 lg:w-[clamp(680px,58vw,1120px)] lg:flex-none lg:overflow-y-auto">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[60%] bg-[radial-gradient(ellipse_at_bottom,rgba(253,157,30,0.14),transparent_65%)]"
          />
          <header className="auth-header flex items-center justify-between gap-4 border-b border-white/[0.07] pb-5 lg:pb-5">
            <Brand />
          </header>

          <main className="auth-body flex flex-1 flex-col items-center justify-center py-10 sm:py-14 lg:py-10">
            {content}
          </main>

          <AuthFooter />
        </div>

        <WelcomeBand />
      </div>
    )
  }

  if (layout === 'panels') {
    return (
      <div className="dark relative isolate flex min-h-[100dvh] flex-col overflow-hidden bg-bg font-sans text-fg antialiased">
        <AuthBackdrop />
        <header className="auth-header relative z-10 flex items-center justify-between gap-4 px-5 pt-6 sm:px-8 sm:pt-7">
          <Brand />
        </header>

        <main className="auth-body relative z-10 flex flex-1 items-center justify-center px-4 py-8 sm:px-6 sm:py-10">
          <div className="grid w-full max-w-[920px] overflow-hidden rounded-panel border border-white/[0.1] bg-surface shadow-[0_24px_80px_-32px_rgba(3,7,18,0.9)] lg:grid-cols-[minmax(0,1fr)_minmax(0,46%)]">
            <div className="flex items-center justify-center p-6 sm:p-10">{content}</div>
            <WelcomeBand variant="panel" />
          </div>
        </main>

        <div className="relative z-10">
          <AuthFooter />
        </div>
      </div>
    )
  }

  return (
    <div className="dark relative isolate flex min-h-[100dvh] flex-col overflow-hidden bg-bg font-sans text-fg antialiased">
      <AuthBackdrop />
      <header className="auth-header relative z-10 flex items-center justify-between gap-4 px-5 pt-6 sm:px-8 sm:pt-7">
        <Brand />
      </header>

      <main className="auth-body relative z-10 flex flex-1 items-center justify-center px-5 py-10 sm:px-8 sm:py-14">
        {layout === 'centered' ? (
          <div className="w-full max-w-[460px] rounded-panel border border-white/[0.1] bg-surface p-6 shadow-[0_24px_80px_-32px_rgba(3,7,18,0.9)] sm:p-8">
            {content}
          </div>
        ) : (
          content
        )}
      </main>

      <div className="relative z-10">
        <AuthFooter />
      </div>
    </div>
  )
}
