import {
  ArrowBendUpLeft,
  ChartLineUp,
  ClockCounterClockwise,
  CloudArrowDown,
  Disc,
  FloppyDisk,
  FolderSimple,
  Gear,
  Globe,
  HardDrives,
  Heartbeat,
  House,
  LinkSimple,
  List,
  MapPin,
  MegaphoneSimple,
  PaintBrush,
  DesktopTower,
  ShieldStar,
  SquaresFour,
  Users,
} from '@phosphor-icons/react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useRef, useState, useEffect, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

import { UserMenu } from '@/components/user-menu'
import { AnnouncementBanners } from '@/components/announcement-banner'
import { Button } from '@/components/ui/button'
import { useAppConfig } from '@/lib/config'
import { SiteFooter } from '@/components/site-footer'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'

/** Matches --ease-out-expo in index.css so the drawer moves like the rest of the app. */
const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1]

interface NavItem {
  label: string
  icon: ReactNode
  to?: string
}

const CLIENT_NAV: NavItem[] = [
  { label: 'Overview', icon: <SquaresFour size={17} aria-hidden />, to: '/dashboard' },
  { label: 'Servers', icon: <HardDrives size={17} aria-hidden />, to: '/servers' },
  { label: 'Snapshots', icon: <ClockCounterClockwise size={17} aria-hidden />, to: '/snapshots' },
  { label: 'Network', icon: <Globe size={17} aria-hidden />, to: '/network' },
  { label: 'Usage', icon: <ChartLineUp size={17} aria-hidden />, to: '/usage' },
]

interface AdminNavSection {
  title: string
  items: NavItem[]
}

const ADMIN_NAV_SECTIONS: AdminNavSection[] = [
  {
    title: 'OVERVIEW & HEALTH',
    items: [
      { label: 'Control Center', icon: <House size={16} aria-hidden />, to: '/admin' },
      { label: 'System Health', icon: <Heartbeat size={16} aria-hidden />, to: '/admin?tab=health' },
    ],
  },
  {
    title: 'USERS & ACCESS',
    items: [
      { label: 'Users', icon: <Users size={16} aria-hidden />, to: '/admin/users' },
      { label: 'OAuth Providers', icon: <LinkSimple size={16} aria-hidden />, to: '/admin/oauth-providers' },
      { label: 'Activity', icon: <ClockCounterClockwise size={16} aria-hidden />, to: '/admin/activity' },
    ],
  },
  {
    title: 'SERVERS',
    items: [
      { label: 'Servers', icon: <DesktopTower size={16} aria-hidden />, to: '/admin/servers' },
      { label: 'Port Forwards', icon: <Globe size={16} aria-hidden />, to: '/admin/port-forwards' },
    ],
  },
  {
    title: 'MEDIA',
    items: [
      { label: 'Template Groups', icon: <FloppyDisk size={16} aria-hidden />, to: '/admin/template-groups' },
      { label: 'Templates', icon: <FloppyDisk size={16} aria-hidden />, to: '/admin/templates' },
      { label: 'Template Manager', icon: <CloudArrowDown size={16} aria-hidden />, to: '/admin/templates?manager=1' },
      { label: 'Template Collections', icon: <FloppyDisk size={16} aria-hidden /> },
      { label: 'CD/DVD', icon: <Disc size={16} aria-hidden /> },
    ],
  },
  {
    title: 'INFRASTRUCTURE',
    items: [
      { label: 'Nodes', icon: <HardDrives size={16} aria-hidden />, to: '/admin/nodes' },
      { label: 'Locations', icon: <MapPin size={16} aria-hidden />, to: '/admin/locations' },
    ],
  },
  {
    title: 'SYSTEM',
    items: [
      { label: 'Settings', icon: <Gear size={16} aria-hidden />, to: '/admin/settings' },
      { label: 'Announcements', icon: <MegaphoneSimple size={16} aria-hidden />, to: '/admin/announcements' },
      { label: 'Assets', icon: <FolderSimple size={16} aria-hidden />, to: '/admin/assets' },
      { label: 'Theme Editor', icon: <PaintBrush size={16} aria-hidden />, to: '/admin/theme' },
    ],
  },
]

function readPanelBg(): { url: string; dim: number; blur: number } | null {
  if (typeof document === 'undefined' || !document.documentElement.dataset.panelBg) return null
  try {
    return JSON.parse(document.documentElement.dataset.panelBg) as { url: string; dim: number; blur: number }
  } catch {
    return null
  }
}

function useThemeFlags() {
  const [flags, setFlags] = useState(() => ({
    slim: typeof document !== 'undefined' && document.documentElement.dataset.sidebar === 'slim',
    reduced: typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduced',
    sidebarFooter: typeof document !== 'undefined' ? document.documentElement.dataset.sidebarFooter ?? '' : '',
    panelBg: readPanelBg(),
  }))
  useEffect(() => {
    const sync = () => setFlags({
      slim: document.documentElement.dataset.sidebar === 'slim',
      reduced: document.documentElement.dataset.motion === 'reduced',
      sidebarFooter: document.documentElement.dataset.sidebarFooter ?? '',
      panelBg: readPanelBg(),
    })
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-sidebar', 'data-motion', 'data-sidebar-footer', 'data-panel-bg'],
    })
    return () => observer.disconnect()
  }, [])
  return flags
}

function SidebarContent({ onNavigate, slim = false, footer = '' }: { onNavigate?: (to?: string) => void; slim?: boolean; footer?: string }) {
  const { pathname, search } = useLocation()
  const { user } = useSession()
  const { config } = useAppConfig()
  const isAdminArea = pathname.startsWith('/admin')

  function handleLinkClick(e: React.MouseEvent<HTMLAnchorElement>, to?: string) {
    if (!onNavigate) return
    if (!to || (pathname + search) === to) {
      onNavigate()
      return
    }
    e.preventDefault()
    onNavigate(to)
  }

  return (
    <div className={cn('flex h-full flex-col gap-5 py-4', slim ? 'px-2' : 'px-3')}>
      {/* Brand header */}
      <Link
        to={isAdminArea ? '/admin' : '/dashboard'}
        onClick={(e) => handleLinkClick(e, isAdminArea ? '/admin' : '/dashboard')}
        aria-label={slim ? config.name || 'Solstice' : undefined}
        title={slim ? config.name || 'Solstice' : undefined}
        className={cn('flex items-center rounded-control py-1.5', slim ? 'justify-center px-1' : 'gap-2.5 px-2')}
      >
        <img
          src={config.icon || '/brand/mark.svg'}
          alt=""
          className="h-6 w-auto max-w-[24px] max-h-[24px] shrink-0 object-contain"
        />
        {!slim && (
          <span className="truncate text-[12px] leading-none font-semibold tracking-[0.2em] text-fg uppercase">
            {config.name || 'Solstice'}
          </span>
        )}
      </Link>

      {/* Admin Mode Sidebar */}
      {isAdminArea ? (
        <div className={cn('flex flex-1 flex-col gap-5 overflow-y-auto', !slim && 'pr-1')}>
          {/* Back to Client App */}
          <Link
            to="/dashboard"
            onClick={(e) => handleLinkClick(e, '/dashboard')}
            aria-label={slim ? 'Exit to Client Area' : undefined}
            title={slim ? 'Exit to Client Area' : undefined}
            className={cn(
              'flex items-center rounded-control border border-border bg-transparent py-2 text-[12px] font-medium text-fg-muted transition-colors hover:border-border-strong hover:bg-surface-2 hover:text-fg',
              slim ? 'justify-center px-2' : 'gap-2.5 px-3',
            )}
          >
            <ArrowBendUpLeft size={15} weight="bold" aria-hidden />
            {!slim && 'Exit to Client Area'}
          </Link>

          {/* Categorized Admin Sections */}
          {ADMIN_NAV_SECTIONS.map((section) => (
            <div key={section.title} className="flex flex-col gap-1">
              {!slim && (
                <span className="px-2.5 text-[10px] font-medium tracking-[0.14em] text-fg-subtle uppercase">
                  {section.title}
                </span>
              )}
              <div className="flex flex-col gap-0.5">
                {section.items.map((item) => {
                  const currentFull = pathname + (search || '')
                  const active = item.to
                    ? item.to === '/admin'
                      ? currentFull === '/admin' || currentFull === '/admin?tab=overview'
                      : item.to === '/admin/settings'
                        ? pathname.startsWith('/admin/settings')
                        : item.to === '/admin/announcements'
                          ? pathname.startsWith('/admin/announcements')
                          : item.to === '/admin/assets'
                            ? pathname.startsWith('/admin/assets')
                            : item.to === '/admin/theme'
                              ? pathname.startsWith('/admin/theme')
                              : item.to === '/admin/locations'
                                ? pathname.startsWith('/admin/locations')
                                : item.to === '/admin/nodes'
                                  ? pathname.startsWith('/admin/nodes')
                                  : item.to === '/admin/users'
                                    ? pathname.startsWith('/admin/users')
                                    : item.to === '/admin/oauth-providers'
                                      ? pathname.startsWith('/admin/oauth-providers')
                                      : item.to === '/admin/activity'
                                        ? pathname.startsWith('/admin/activity')
                                        : item.to === '/admin/template-groups'
                                          ? pathname.startsWith('/admin/template-groups')
                                          : item.to === '/admin/templates'
                                            ? pathname.startsWith('/admin/templates')
                                            : item.to === '/admin/servers'
                                            ? pathname.startsWith('/admin/servers')
                                            : currentFull === item.to
                    : false

                  if (!item.to) {
                    return (
                      <span
                        key={item.label}
                        className="flex items-center gap-2.5 rounded-control px-2.5 py-1.5 text-[12px] text-fg-subtle/70"
                      >
                        {item.icon}
                        {item.label}
                        <span className="ml-auto font-mono text-[9px] tracking-wide text-fg-subtle/50 uppercase">
                          soon
                        </span>
                      </span>
                    )
                  }

                  return (
                    <Link
                      key={item.label}
                      to={item.to}
                      onClick={(e) => handleLinkClick(e, item.to)}
                      aria-current={active ? 'page' : undefined}
                      aria-label={slim ? item.label : undefined}
                      title={slim ? item.label : undefined}
                      className={cn(
                        'flex items-center rounded-control py-1.5 text-[12px] transition-colors',
                        slim ? 'justify-center px-2' : 'gap-2.5 px-2.5',
                        active
                          ? 'bg-white/[0.07] font-medium text-fg'
                          : 'text-fg-muted hover:bg-white/[0.04] hover:text-fg',
                      )}
                    >
                      {item.icon}
                      {!slim && item.label}
                    </Link>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* Regular Client Sidebar */
        <nav className="flex flex-col gap-0.5">
          {CLIENT_NAV.map((item) => {
            if (!item.to) {
              return (
                <span
                  key={item.label}
                  className="flex items-center gap-2.5 rounded-control px-2.5 py-2 text-[13px] text-fg-subtle"
                >
                  {item.icon}
                  {item.label}
                  <span className="ml-auto font-mono text-[10px] tracking-wide text-fg-subtle/70 uppercase">
                    soon
                  </span>
                </span>
              )
            }

            const active = pathname === item.to

            return (
              <Link
                key={item.label}
                to={item.to}
                onClick={(e) => handleLinkClick(e, item.to)}
                aria-current={active ? 'page' : undefined}
                aria-label={slim ? item.label : undefined}
                title={slim ? item.label : undefined}
                className={cn(
                  'flex items-center rounded-control py-2 text-[13px] transition-colors duration-150',
                  slim ? 'justify-center px-2' : 'gap-2.5 px-2.5',
                  active
                    ? 'bg-white/[0.07] font-medium text-fg'
                    : 'text-fg-muted hover:bg-white/[0.04] hover:text-fg',
                )}
              >
                {item.icon}
                {!slim && item.label}
              </Link>
            )
          })}

          {user?.isAdmin ? (
            <>
              <div className="my-2 h-px bg-border" />
              <Link
                to="/admin"
                onClick={(e) => handleLinkClick(e, '/admin')}
                aria-current={pathname.startsWith('/admin') ? 'page' : undefined}
                aria-label={slim ? 'Admin' : undefined}
                title={slim ? 'Admin' : undefined}
                className={cn(
                  'flex items-center rounded-control py-2 text-[13px] transition-colors duration-150',
                  slim ? 'justify-center px-2' : 'gap-2.5 px-2.5',
                  pathname.startsWith('/admin')
                    ? 'bg-white/[0.07] font-medium text-fg'
                    : 'text-fg-muted hover:bg-white/[0.04] hover:text-fg',
                )}
              >
                <ShieldStar size={17} aria-hidden />
                {!slim && 'Admin'}
              </Link>
            </>
          ) : null}
        </nav>
      )}

      <div className="mt-auto space-y-2">
        <UserMenu onNavigate={onNavigate} slim={slim} />
        {!slim && footer && (
          <p className="truncate px-2 text-center text-[10px] text-fg-subtle" title={footer}>
            {footer}
          </p>
        )}
      </div>
    </div>
  )
}

interface AppShellProps {
  title: ReactNode
  description?: string
  actions?: ReactNode
  children: ReactNode
  /** Let the page own the full content area (no max-width or padding). */
  flush?: boolean
}

export function AppShell({ title, description, actions, children, flush = false }: AppShellProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const osReduceMotion = useReducedMotion()
  const { slim, reduced, sidebarFooter, panelBg } = useThemeFlags()
  const reduceMotion = osReduceMotion || reduced
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const pendingNavRef = useRef<string | null>(null)

  function handleNavigate(to?: string) {
    if (to && to !== pathname) {
      pendingNavRef.current = to
      setTimeout(() => {
        if (pendingNavRef.current) {
          const dest = pendingNavRef.current
          pendingNavRef.current = null
          navigate(dest)
        }
      }, 350)
    } else {
      pendingNavRef.current = null
    }
    setMenuOpen(false)
  }

  function handleExitComplete() {
    if (pendingNavRef.current) {
      const dest = pendingNavRef.current
      pendingNavRef.current = null
      navigate(dest)
    }
  }

  return (
    <div className="flex h-[100dvh] overflow-hidden">
      {/*
        Block, not flex. As a flex container this aside sized its single child by
        content, which ran 6px wider than the fixed 240px column and pushed a
        horizontal overflow into the shell. It is also deliberately not `sticky`:
        the dialog scroll-lock sets `overflow: hidden` on the body, which makes the
        body the sticky scrollport, and the sidebar then snaps to document-top and
        leaves the viewport entirely on any scrolled page.
      */}
      <aside className={cn('hidden h-full shrink-0 border-r border-border bg-surface lg:block', slim ? 'w-16' : 'w-60')}>
        <SidebarContent slim={slim} footer={sidebarFooter} />
      </aside>

      <AnimatePresence onExitComplete={handleExitComplete}>
        {menuOpen ? (
          <>
            <motion.button
              key="drawer-backdrop"
              type="button"
              aria-label="Close menu"
              className="fixed inset-0 z-50 cursor-default bg-black/55 lg:hidden"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduceMotion ? 0 : 0.2, ease: EASE_OUT_EXPO }}
              onClick={() => {
                pendingNavRef.current = null
                setMenuOpen(false)
              }}
            />
            <motion.aside
              key="drawer-panel"
              className="fixed inset-y-0 left-0 z-50 w-64 border-r border-border bg-surface lg:hidden"
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ duration: reduceMotion ? 0 : 0.32, ease: EASE_OUT_EXPO }}
            >
              <SidebarContent onNavigate={handleNavigate} footer={sidebarFooter} />
            </motion.aside>
          </>
        ) : null}
      </AnimatePresence>

      <div className="relative flex min-w-0 flex-1 flex-col">
        {panelBg && (
          <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
            <img
              src={panelBg.url}
              alt=""
              className="h-full w-full scale-105 object-cover"
              style={{ filter: panelBg.blur > 0 ? `blur(${panelBg.blur}px)` : undefined }}
            />
            <div className="absolute inset-0 bg-bg" style={{ opacity: Math.min(1, Math.max(0, panelBg.dim / 100)) }} />
          </div>
        )}
        <header className={cn('relative z-10 shrink-0 border-b border-border', panelBg ? 'bg-surface/90' : 'bg-surface')}>
          <div className={cn('flex min-h-[68px] w-full items-center gap-3 px-4 py-3.5 sm:px-6', !flush && 'mx-auto max-w-[1500px]')}>
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              aria-label="Open menu"
              onClick={() => {
                setMenuOpen(true)
              }}
            >
              <List size={18} aria-hidden />
            </Button>

            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[14px] leading-tight font-medium tracking-[-0.01em] text-fg">
                {title}
              </h1>
              {description ? (
                <p className="truncate text-[12px] text-fg-subtle">{description}</p>
              ) : null}
            </div>

            {actions}
          </div>
        </header>

        <main className="relative z-10 flex-1 overflow-y-auto">
          <div
            className={cn(
              'mx-auto flex w-full max-w-[1500px] flex-col px-4 py-6 sm:px-6 lg:py-8',
              flush && 'max-w-none min-h-full px-0 py-0 sm:px-0 lg:py-0',
            )}
          >
            {flush ? (
              <div className="empty:hidden px-4 pt-4 sm:px-6">
                <AnnouncementBanners />
              </div>
            ) : (
              <AnnouncementBanners />
            )}
            {children}
          </div>
        </main>
        <SiteFooter />
      </div>
    </div>
  )
}
