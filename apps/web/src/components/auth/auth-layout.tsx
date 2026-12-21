import {
  BookOpen,
  DiscordLogo,
  Envelope,
  GithubLogo,
  Heartbeat,
  LinkSimple,
} from '@phosphor-icons/react'
import { Fragment, type ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'

import { AuthFooter } from '@/components/auth/auth-footer'
import Grainient from '@/components/auth/Grainient'
import { WelcomeBand } from '@/components/auth/welcome-band'
import type { LoginSupportLink, LoginSupportIcon } from '@/lib/api'
import { useAppConfig } from '@/lib/config'
import { cn } from '@/lib/utils'

// Sunrise, read bottom -> top: night, ember, amber, first light.
const SUNRISE = ['#000000', '#000000', '#1f0a02', '#7a2a07', '#e0620d', '#fba64a', '#ffe7c2']

function SunriseBrand({ className }: { className?: string }) {
  const { config } = useAppConfig()
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <img
        src={config.loginLogoUrl?.trim() || config.icon || '/brand/mark.svg'}
        alt=""
        className="h-5 w-5 shrink-0 object-contain"
      />
      <span className="text-[17px] leading-none font-medium tracking-[-0.01em]">
        {config.name || 'Solstice'}
      </span>
    </span>
  )
}

const SUPPORT_ICONS = {
  discord: DiscordLogo,
  github: GithubLogo,
  docs: BookOpen,
  status: Heartbeat,
  mail: Envelope,
  link: LinkSimple,
} as const

function visibleSupportLinks(links: LoginSupportLink[] | undefined) {
  return (links ?? [])
    .filter((link) => link.label?.trim() && link.url?.trim())
    .slice(0, 4)
}

function Brand() {
  const { config } = useAppConfig()
  return (
    <div className="flex items-center gap-2.5">
      <img
        src={config.loginLogoUrl?.trim() || config.icon || '/brand/mark.svg'}
        alt=""
        className="h-8 w-auto max-w-[32px] max-h-[32px] shrink-0 object-contain"
      />
      <span className="text-[13px] leading-none font-semibold tracking-[0.24em] text-fg uppercase">
        {config.name || 'Solstice'}
      </span>
    </div>
  )
}

function SupportLinks({
  links,
  variant,
}: {
  links: LoginSupportLink[]
  variant: 'header' | 'aboveForm'
}) {
  if (links.length === 0) return null

  return (
    <nav
      aria-label="Support links"
      className={
        variant === 'header'
          ? 'ml-auto flex flex-wrap items-center justify-end gap-1.5'
          : 'mb-5 flex flex-wrap items-center justify-center gap-2'
      }
    >
      {links.map((link, index) => {
        const iconName = link.icon as LoginSupportIcon | undefined
        const Icon = iconName ? SUPPORT_ICONS[iconName] : null
        const external = /^https?:\/\//i.test(link.url)
        return (
          <a
            key={`${link.label}-${index}`}
            href={link.url}
            target={external ? '_blank' : undefined}
            rel={external ? 'noreferrer' : undefined}
            title={link.label}
            className={
              variant === 'header'
                ? 'inline-flex items-center gap-1.5 rounded-control px-2 py-1.5 text-[12px] text-fg-muted transition-colors hover:bg-white/[0.05] hover:text-fg'
                : 'inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.03] px-3 py-1 text-[12px] text-fg-muted transition-colors hover:bg-white/[0.07] hover:text-fg'
            }
          >
            {Icon ? <Icon size={14} aria-hidden="true" /> : null}
            {link.label}
          </a>
        )
      })}
    </nav>
  )
}

function AuthHeader({ className }: { className?: string }) {
  const { config } = useAppConfig()
  const links = visibleSupportLinks(config.loginSupportLinks)
  const logoInHeader = config.loginLogoPosition !== 'aboveForm'
  const linksInHeader = config.loginLinksPosition === 'header' && links.length > 0
  if (!logoInHeader && !linksInHeader) return null

  return (
    <header className={cn('auth-header flex items-center justify-between gap-4', className)}>
      {logoInHeader ? <Brand /> : <span />}
      {linksInHeader ? <SupportLinks links={links} variant="header" /> : null}
    </header>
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

const LOGIN_LAYOUTS = ['split', 'centered', 'panels', 'flat', 'sunrise'] as const

export function AuthLayout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  const [searchParams] = useSearchParams()
  const { config } = useAppConfig()
  const preview = searchParams.get('preview') === '1'
  const requested = searchParams.get('layout')
  const layout =
    preview && LOGIN_LAYOUTS.includes(requested as (typeof LOGIN_LAYOUTS)[number])
      ? (requested as (typeof LOGIN_LAYOUTS)[number])
      : (config.loginLayout ?? 'sunrise')

  const logoAboveForm = config.loginLogoPosition === 'aboveForm'
  const links = visibleSupportLinks(config.loginSupportLinks)
  const linksAboveForm = config.loginLinksPosition === 'aboveForm' && links.length > 0
  const footerLine = config.loginFooter?.trim()
  const bannerImage =
    config.loginBannerMode === 'image' ? config.loginBackgroundUrl?.trim() || undefined : undefined
  const bannerDim = config.loginBackgroundDim ?? 75

  // The auth surface is a fixed dark poster, so the form, preview and legal
  // text stay consistent across the user's saved panel theme.
  const formBody = (
    <>
      {children}
      {footerLine ? (
        <p className="mt-6 text-center text-[12px] leading-[1.6] text-fg-muted">{footerLine}</p>
      ) : null}
    </>
  )

  const content = (
    <div key={pathname} className="mx-auto w-full max-w-[400px]">
      {logoAboveForm ? (
        <div className="mb-6 flex justify-center">
          <Brand />
        </div>
      ) : null}
      {linksAboveForm ? <SupportLinks links={links} variant="aboveForm" /> : null}
      {formBody}
      <AuthLegal />
    </div>
  )

  if (layout === 'sunrise') {
    return (
      <div
        data-login-layout="sunrise"
        className="dark flex min-h-[100dvh] bg-black font-sans text-fg antialiased lg:h-[100dvh] lg:min-h-0 lg:overflow-hidden"
      >
        <main className="flex min-h-[100dvh] w-full flex-col bg-black px-6 py-8 lg:h-[100dvh] lg:min-h-0 lg:w-1/2 lg:overflow-y-auto">
          {config.loginLinksPosition !== 'aboveForm' && links.length > 0 ? (
            <div className="mb-4 flex w-full justify-end">
              <SupportLinks links={links} variant="header" />
            </div>
          ) : null}
          <div className="flex flex-1 items-center justify-center">
            <div key={pathname} className="w-full max-w-[360px]">
              <div
                className={cn(
                  'mb-10 flex justify-center text-white',
                  logoAboveForm ? '' : 'lg:hidden',
                )}
              >
                <SunriseBrand />
              </div>
              {linksAboveForm ? <SupportLinks links={links} variant="aboveForm" /> : null}
              {formBody}
            </div>
          </div>
          <div className="mx-auto w-full max-w-[360px]">
            <AuthLegal />
          </div>
        </main>

        <aside className="hidden p-3 lg:block lg:w-1/2">
          <div className="relative isolate flex h-full min-h-[560px] flex-col items-center justify-end overflow-hidden rounded-[24px] px-10 pb-[18%] text-center">
            {bannerImage ? (
              <>
                <img
                  src={bannerImage}
                  alt=""
                  className="absolute inset-0 -z-10 h-full w-full object-cover"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0 -z-10 bg-[#070b12]"
                  style={{ opacity: Math.max(0, Math.min(100, bannerDim)) / 100 }}
                />
              </>
            ) : (
              <>
                <div className="absolute inset-0 -z-20 bg-[linear-gradient(to_bottom,#ffe7c2_0%,#fba64a_14%,#e0620d_30%,#7a2a07_48%,#1f0a02_64%,#000_80%)]" />
                <Grainient
                  colors={SUNRISE}
                  angle={0}
                  speed={0.35}
                  flow={0.45}
                  intro={false}
                  softness={1}
                  silk={0.25}
                  grainAmount={0.11}
                  grainSize={1.1}
                  saturation={0.92}
                  stir={0.6}
                  clickSwirl={false}
                  className="!absolute inset-0 -z-10"
                />
              </>
            )}
            <SunriseBrand className="text-white" />
            <h2 className="mt-5 max-w-[440px] text-[34px] leading-[1.15] font-medium tracking-[-0.025em] text-balance text-white">
              Your servers, right where you left them.
            </h2>
            <p className="mt-3 max-w-[340px] text-[15px] leading-relaxed text-neutral-300">
              Manage servers, snapshots and network allocations from one place.
            </p>
          </div>
        </aside>
      </div>
    )
  }

  if (layout === 'split') {
    return (
      <div className="dark flex min-h-[100dvh] bg-bg font-sans text-fg antialiased lg:h-[100dvh] lg:min-h-0 lg:overflow-hidden">
        <div className="relative isolate flex min-h-[100dvh] min-w-0 flex-1 flex-col px-5 pt-6 pb-0 sm:px-8 sm:pt-7 lg:h-[100dvh] lg:min-h-0 lg:w-[clamp(680px,58vw,1120px)] lg:flex-none lg:overflow-y-auto">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[60%] bg-[radial-gradient(ellipse_at_bottom,rgba(253,157,30,0.14),transparent_65%)]"
          />
          <AuthHeader className="border-b border-white/[0.07] pb-5 lg:pb-5" />

          <main className="auth-body flex flex-1 flex-col items-center justify-center py-10 sm:py-14 lg:py-10">
            {content}
          </main>

          <AuthFooter />
        </div>

        <WelcomeBand imageUrl={bannerImage} imageDim={bannerDim} />
      </div>
    )
  }

  if (layout === 'panels') {
    return (
      <div className="dark relative isolate flex min-h-[100dvh] flex-col overflow-hidden bg-bg font-sans text-fg antialiased">
        <AuthBackdrop />
        <AuthHeader className="relative z-10 px-5 pt-6 sm:px-8 sm:pt-7" />

        <main className="auth-body relative z-10 flex flex-1 items-center justify-center px-4 py-8 sm:px-6 sm:py-10">
          <div className="grid w-full max-w-[920px] overflow-hidden rounded-panel border border-white/[0.1] bg-surface shadow-[0_24px_80px_-32px_rgba(3,7,18,0.9)] lg:grid-cols-[minmax(0,1fr)_minmax(0,46%)]">
            <div className="flex items-center justify-center p-6 sm:p-10">{content}</div>
            <WelcomeBand variant="panel" imageUrl={bannerImage} imageDim={bannerDim} />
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
      <AuthHeader className="relative z-10 px-5 pt-6 sm:px-8 sm:pt-7" />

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
