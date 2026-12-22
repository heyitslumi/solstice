// Route: /servers/setup (new servers) or embedded in server detail
// for bare servers awaiting their first OS install.
import { CaretDown, HardDrives } from '@phosphor-icons/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'

import { LoadingRows, Refresh } from '@/components/fleet'
import { useInventory } from '@/lib/use-inventory'
import { AppShell } from '@/components/app-shell'
import { Alert } from '@/components/ui/alert'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import { useAppConfig } from '@/lib/config'
import { useDirtyForm } from '@/components/unsaved-changes-provider'

interface OsOption {
  id: string
  name: string
  version: string
  variant: string
  group: string
  warning?: string
  description?: string
  eolDate?: string | null
  eolAction?: string
  eolActionDays?: number
  eolWarning?: string
  eolWarningDays?: number
}

const SWAPS = ['None', '256 MB', '512 MB', '768 MB', '1 GB', '1.5 GB']
const DNS_PROVIDERS: Array<{ slug: string | null; name: string; primary: string; secondary: string }> = [
  { slug: null, name: 'System Default', primary: '8.8.8.8', secondary: '8.8.4.4' },
  { slug: 'google', name: 'Google', primary: '8.8.8.8', secondary: '8.8.4.4' },
  { slug: 'cloudflare', name: 'Cloudflare', primary: '1.1.1.1', secondary: '1.0.0.1' },
  { slug: 'quad9', name: 'Quad9', primary: '9.9.9.9', secondary: '149.112.112.112' },
  { slug: null, name: 'OpenDNS', primary: '208.67.222.222', secondary: '208.67.220.220' },
  { slug: 'adguard', name: 'AdGuard', primary: '94.140.14.14', secondary: '94.140.15.15' },
  { slug: 'mullvad', name: 'Mullvad', primary: '193.138.218.74', secondary: '193.138.218.75' },
  { slug: null, name: 'Canadian Shield', primary: '93.146.6.10', secondary: '93.146.6.11' },
  { slug: null, name: 'LibreDNS', primary: '116.203.185.107', secondary: '116.203.185.108' },
  { slug: null, name: 'DNS.Watch', primary: '84.200.69.80', secondary: '84.200.70.40' },
  { slug: null, name: 'Yandex', primary: '77.88.8.8', secondary: '77.88.8.1' },
]

function variantDesc(o: OsOption): string {
  if (o.description && o.description.trim()) {
    return o.description.trim()
  }
  const v = o.variant.toLowerCase()
  if (v.includes('minimal')) return 'Minimal installation with limited packages. New packages are easily installed using the distro package manager.'
  if (v.includes('cloud')) return 'Cloud image with cloud-init support for automated provisioning.'
  return 'Standard installation.'
}

const GROUP_DESC: Record<string, string> = {
  debian: 'Debian GNU/Linux, is a Linux distribution composed of free and open-source software, developed by the community-supported Debian Project.',
  ubuntu: 'Ubuntu is a free and open-source Linux distribution based on Debian, developed by Canonical.',
  almalinux: 'AlmaLinux is a free, open-source, RHEL-compatible Linux distribution.',
  centos: 'CentOS is a free, open-source, RHEL-compatible Linux distribution.',
  fedora: 'Fedora is a free, open-source Linux distribution created by the Fedora Project.',
  rockylinux: 'Rocky Linux is a community enterprise operating system, binary-compatible with RHEL.',
  opensuse: 'openSUSE is a free, open-source Linux distribution developed by the openSUSE Project.',
  oracle: 'Oracle Linux is a free, open-source Linux distribution based on RHEL.',
}

function groupDesc(group: string): string {
  return GROUP_DESC[group.toLowerCase().replace(/[^a-z]/g, '')] || 'Linux distribution images for Incus.'
}

function tzOffsetLabel(tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'longOffset',
    }).formatToParts(new Date())
    const off = parts.find((p) => p.type === 'timeZoneName')?.value || ''
    return off.replace('GMT', 'UTC')
  } catch {
    return ''
  }
}

function DnsDropdown({
  value,
  onChange,
  secondary,
}: {
  value: number
  onChange: (i: number) => void
  secondary?: boolean
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])
  const current = DNS_PROVIDERS[value]
  const ip = secondary ? current.secondary : current.primary
  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={`${inputClass} flex h-auto items-center gap-3 py-2 text-left`}
      >
        {current.slug ? (
          <img src={`https://cdn.simpleicons.org/${current.slug}`} alt="" className="size-4 flex-none" />
        ) : (
          <span className="flex size-4 flex-none items-center justify-center rounded-full bg-field-bg text-[9px] font-bold text-fg-muted">{current.name[0]}</span>
        )}
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium">{current.name}</span>
          {ip && <span className="block text-[11px] text-fg-subtle">{ip}</span>}
        </span>
        <CaretDown size={14} className={`ml-auto flex-none text-fg-subtle transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-36 overflow-y-auto rounded-control border border-border bg-surface p-1 shadow-xl">
          {DNS_PROVIDERS.map((d, i) => {
            const dip = secondary ? d.secondary : d.primary
            return (
              <button
                key={d.name}
                type="button"
                onClick={() => { onChange(i); setOpen(false) }}
                className={`flex w-full items-center gap-2.5 rounded-control px-2 py-1.5 text-left hover:bg-field-bg ${i === value ? 'bg-surface-2' : ''}`}
              >
                {d.slug ? (
                  <img src={`https://cdn.simpleicons.org/${d.slug}`} alt="" className="size-4 flex-none" />
                ) : (
                  <span className="flex size-4 flex-none items-center justify-center rounded-full bg-field-bg text-[9px] font-bold text-fg-muted">{d.name[0]}</span>
                )}
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-medium">{d.name}</span>
                  {dip && <span className="block text-[11px] text-fg-subtle">{dip}</span>}
                </span>
                {i === value && <span className="ml-auto font-bold text-success">✓</span>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

const inputClass =
  'h-10 min-w-0 w-full rounded-control border border-field-border bg-field-bg px-3 text-[13px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none'

export function ServerSetupPage({
  instanceId: instanceIdProp,
  instanceName,
  hostMode: hostModeProp,
}: {
  instanceId?: string
  instanceName?: string
  hostMode?: 'create' | 'install' | 'rebuild'
} = {}) {
  const navigate = useNavigate()
  const routeParams = useParams<{ id?: string }>()
  const isRebuild = hostModeProp === 'rebuild'
  const instanceId = instanceIdProp || (isRebuild ? routeParams.id : undefined)
  const [osOptions, setOsOptions] = useState<OsOption[]>([])
  const { data: keyList, loading: keysLoading, loadError: keysError, refresh: refreshKeys } = useInventory(api.listSshKeys)
  const sshKeys = keyList?.keys ?? []
  const [selectedOs, setSelectedOs] = useState<OsOption | null>(null)
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const [swap, setSwap] = useState('512 MB')
  const [checkedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const selectedKeys = new Set(sshKeys.filter(k => checkedKeys.has(k.id)).map(k => k.id))
  const [name, setName] = useState(instanceName || '')
  useEffect(() => {
    if (!isRebuild || !instanceId) return
    let active = true
    api.getInstance(instanceId).then((res) => {
      if (active && res.ok) setName(res.data.instance.name)
    })
    return () => {
      active = false
    }
  }, [isRebuild, instanceId])
  const [hostname, setHostname] = useState('')
  const [tz, setTz] = useState('Europe/Paris')
  const [dns1, setDns1] = useState(0)
  const [dns2, setDns2] = useState(0)
  const [directSsh, setDirectSsh] = useState(true)
  const { config } = useAppConfig()
  const [advOpen, setAdvOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [phase, setPhase] = useState<'form' | 'progress'>('form')
  const [complete, setComplete] = useState(false)
  const [templatesLoading, setTemplatesLoading] = useState(true)
  const [templatesError, setTemplatesError] = useState(false)
  const [accessWarning, setAccessWarning] = useState<{ id: string; message: string } | null>(null)
  const [createError, setCreateError] = useState<string | null>(null)
  const [logLines, setLogLines] = useState<string[]>([])

  const isFormDirty = phase === 'form' && Boolean(selectedOs || name || hostname)
  useDirtyForm(isFormDirty)

  useEffect(() => {
    let active = true
    ;(async () => {
      // Prefer the rich admin shape (group/version/variant), fall back to public list.
      const adminRes = await api.adminListOsTemplates()
      if (!active) return
      if (adminRes.ok) {
        setOsOptions(
          adminRes.data
            .filter((t) => {
              if (!t.eolDate || t.eolAction === 'none') return true
              const eolTime = new Date(t.eolDate).getTime()
              const now = Date.now()
              const daysDiff = (now - eolTime) / (1000 * 60 * 60 * 24)
              if (t.eolAction === 'on_date' && daysDiff >= 0) return false
              if (t.eolAction === 'before_date' && daysDiff >= -(t.eolActionDays || 60)) return false
              if (t.eolAction === 'after_date' && daysDiff >= (t.eolActionDays || 60)) return false
              return true
            })
            .map((t) => ({
              id: t.id,
              name: t.name,
              version: t.version || '',
              variant: t.variant || '',
              group: t.groupName || t.os || t.name,
              description: t.description || '',
              eolDate: t.eolDate,
              eolWarning: t.eolWarning,
              eolWarningDays: t.eolWarningDays,
            })),
        )
      } else {
        const pub = await api.listOsTemplates()
        if (!active) return
        if (!pub.ok) setTemplatesError(true)
        if (pub.ok) {
          setOsOptions(
            pub.data.templates.map((t) => ({ ...t, version: '', variant: '', group: t.name })),
          )
        }
      }
      setTemplatesLoading(false)
    })()
    return () => {
      active = false
    }
  }, [])

  // No pre-selected OS; require user to pick one.
  const groups = useMemo(() => {
    const map = new Map<string, OsOption[]>()
    for (const o of osOptions) {
      if (!map.has(o.group)) map.set(o.group, [])
      map.get(o.group)!.push(o)
    }
    return [...map.entries()]
  }, [osOptions])

  const timezones = useMemo(() => {
    try {
      return Intl.supportedValuesOf('timeZone') as string[]
    } catch {
      return ['Europe/Paris', 'Europe/London', 'UTC']
    }
  }, [])

  const noKeysSelected = selectedKeys.size === 0
  const directSshEnabled = config.directSsh !== false && directSsh
  const osLabel = selectedOs
    ? `${selectedOs.name} ${selectedOs.version} ${selectedOs.variant}`.trim()
    : ''

  function toggleKey(id: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function startInstall() {
    if (!selectedOs) return
    setConfirmOpen(false)
    setPhase('progress')
    setComplete(false)
    setLogLines([])
    setCreateError(null)
    setAccessWarning(null)
    const push = (line: string) => setLogLines((prev) => [...prev, line])
    push(`\u2192 Creating server "${name || 'server'}"`)
    push(`\u2192 Resolving template ${osLabel}`)

    const swapMb = swap === 'None' ? 0 : Math.round(parseFloat(swap) * (swap.includes('GB') ? 1024 : 1))
    const dnsServers = [DNS_PROVIDERS[dns1].primary, DNS_PROVIDERS[dns2].secondary].filter(Boolean)

    const res = isRebuild && instanceId
      ? await api.rebuildInstance(instanceId, {
          name: name.trim().toLowerCase() || undefined,
          templateId: selectedOs.id,
          hostname: hostname.trim() || undefined,
          timezone: tz,
          swapMb,
          dnsServers,
          sshKeyIds: [...selectedKeys],
          directSsh: directSshEnabled,
        })
      : instanceId
      ? await api.installOs(instanceId, {
          templateId: selectedOs.id,
          hostname: hostname.trim() || undefined,
          timezone: tz,
          swapMb,
          dnsServers,
          sshKeyIds: [...selectedKeys],
          directSsh: directSshEnabled,
        })
      : await api.createInstance({
          name: name.trim().toLowerCase(),
          type: 'kvm',
          templateId: selectedOs.id,
          hostname: hostname.trim() || undefined,
          timezone: tz,
          swapMb,
          dnsServers,
          sshKeyIds: [...selectedKeys],
          directSsh: directSshEnabled,
        })

    if (!res.ok) {
      // In case of a gateway timeout (504), check if the server was actually installed
      if (instanceId && (res.error.message?.includes('504') || res.error.message?.includes('timed out'))) {
        push('ℹ Checking server installation state...')
        const check = await api.getInstance(instanceId).catch(() => null)
        if (check?.ok && check.data.instance?.os) {
          push('✓ Server setup completed successfully in background')
          push('✓ Provisioning complete')
          setComplete(true)
          setTimeout(() => navigate(`/servers/${instanceId}`), 1000)
          return
        }
      }
      push('✗ ' + (res.error.message || 'Provisioning failed.'))
      setCreateError(res.error.message || 'Provisioning failed.')
      return
    }

    const created = res.data
    push('\u2713 Server created')
    push('\u2192 Pulling OS image')
    push('\u2713 Image ready')
    push('\u2192 Configuring cloud-init')
    push(noKeysSelected ? '→ Root password requested' : `→ ${selectedKeys.size} SSH key(s) selected`)
    push(created.passwordEmailed ? '✓ Access email sent' : '⚠ Access email not confirmed')
    push('\u2192 Starting server')
    push(created.sshHostPort ? `\u2713 Direct SSH enabled (port ${created.sshHostPort})` : '\u2713 Server started')
    push('\u2713 Provisioning complete')
    setComplete(true)
    const targetId = created.id || instanceId
    if (targetId && (!created.passwordEmailed || (directSshEnabled && !created.sshHostPort))) {
      const message = [
        !created.passwordEmailed && (noKeysSelected
          ? 'Password email unconfirmed. Contact your administrator if you cannot sign in.'
          : 'Access email unconfirmed. Use your selected SSH key to sign in.'),
        directSshEnabled && !created.sshHostPort && 'Direct SSH was requested but no forwarded port was reported.',
      ].filter(Boolean).join(' ')
      setAccessWarning({ id: targetId, message })
    } else if (targetId) {
      setTimeout(() => navigate(`/servers/${targetId}`), 1000)
    }
  }

  if (phase === 'progress') {
    return (
      <AppShell title="Server setup" flush>
        <div className="flex flex-1 flex-col gap-4 bg-surface p-4 [overflow-wrap:anywhere] sm:p-6">
          <h2 role="status" className="text-base font-semibold">
            {createError ? 'Installation failed' : complete ? `Installed ${osLabel}` : `Installing ${osLabel}…`}
          </h2>
          {accessWarning && (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-control border border-amber-500/30 bg-amber-500/10 p-4 text-[13px]">
              <span>{accessWarning.message}</span>
              <Button size="sm" variant="secondary" onClick={() => navigate(`/servers/${accessWarning.id}`)}>Go to Server</Button>
            </div>
          )}

          {createError && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-danger/30 bg-danger-surface p-4 text-[13px] text-danger">
              <span role="alert">{createError}</span>
              <Button size="sm" variant="secondary" onClick={() => setPhase('form')}>Back to setup</Button>
              {instanceId && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => navigate(`/servers/${instanceId}`)}
                >
                  Go to Server
                </Button>
              )}
            </div>
          )}

          {/* Minimalist Provisioning Terminal Log */}
          <div className="overflow-hidden rounded-control border border-border bg-surface-2">
            <div className="flex items-center justify-between border-b border-border/80 bg-surface/40 px-4 py-2.5">
              <span className="font-mono text-[11px] uppercase tracking-wider text-fg-subtle">
                provisioning log
              </span>

            </div>
            <div className="max-h-60 overflow-y-auto p-4 font-mono text-[12px] leading-relaxed">
              {logLines.map((line, i) => (
                <p
                  key={i}
                  className={
                    line.includes('✓') || line.includes('OK')
                      ? 'text-success'
                      : line.includes('→')
                        ? 'text-accent'
                        : 'text-fg-subtle'
                  }
                >

                  {line}
                </p>
              ))}
              {!complete && !createError && (
                <p className="animate-pulse text-fg-subtle mt-1">▌</p>
              )}
            </div>
          </div>
        </div>
      </AppShell>
    )
  }

  return (
    <AppShell title={isRebuild ? 'Rebuild server' : 'Server setup'} flush>
      <div className="flex-1 bg-surface [overflow-wrap:anywhere]">
        <div className="grid grid-cols-1 gap-4 border-b border-border px-4 py-4 sm:px-6 xl:grid-cols-[minmax(0,1fr)_300px] xl:items-start xl:gap-8">
          <div className="min-w-0 space-y-5">
            {isRebuild && (
              <div className="flex flex-wrap items-center gap-3 rounded-control border border-danger/40 bg-danger-surface p-4">
                <p className="text-[13px] font-medium text-danger">Rebuilding deletes all existing data and installs a fresh operating system.</p>
                <Button
                  size="sm"
                  variant="secondary"
                  className="flex-none"
                  onClick={() => navigate(`/servers/${instanceId}`)}
                >
                  Cancel Rebuild
                </Button>
              </div>
            )}

            <section>
              <label htmlFor="server-name" className="text-sm font-semibold">Server name</label>
              <div className="mt-2 flex items-center gap-2">
                <input
                  id="server-name" className={inputClass}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="my-server"
                  disabled={!!instanceId && !isRebuild}
                />
                <Button
                  variant="secondary"
                  onClick={() => setName(`server-${Math.floor(Math.random() * 900 + 100)}`)}
                  disabled={!!instanceId && !isRebuild}
                >
                  Random
                </Button>
              </div>
            </section>

            <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="hostname" className="text-sm font-semibold">Hostname <span className="text-xs font-normal text-fg-muted">(optional)</span></label>
                <input className={`${inputClass} mt-2`} id="hostname" value={hostname} onChange={(e) => setHostname(e.target.value)} placeholder="server.example.com" />
              </div>
              <div>
                <label htmlFor="timezone" className="text-sm font-semibold">Time zone</label>
                <div className="relative mt-2">
                  <select className={`${inputClass} appearance-none pr-8`} id="timezone" value={tz} onChange={(e) => setTz(e.target.value)}>
                    {timezones.map((z) => (
                      <option key={z} value={z}>({tzOffsetLabel(z)}) {z}</option>
                    ))}
                  </select>
                  <CaretDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-fg-subtle" />
                </div>
              </div>
            </section>

            <section>
              <h2 className="text-sm font-semibold">Operating system</h2>
              <p className="text-[12px] text-fg-subtle">Choose a distribution and version.</p>
              {templatesLoading && <LoadingRows label="operating systems" />}
              {templatesError && <Alert tone="danger">Could not load operating systems. Reload to try again.</Alert>}
              <div className="mt-3 divide-y divide-border border-y border-border">
                {groups.map(([group, options]) => (
                  <div key={group} className="overflow-hidden">
                    <button
                      type="button"
                      className={`flex w-full items-center gap-3 px-4 py-3 text-left text-sm font-medium ${openGroup === group ? 'bg-surface-2' : ''}`}
                      aria-expanded={openGroup === group}
                      onClick={() => setOpenGroup(openGroup === group ? null : group)}
                    >
                      <HardDrives size={17} className="text-fg-muted" aria-hidden />
                      {group}
                      <span className="rounded-full bg-field-bg px-2 py-0.5 text-[11px] text-fg-subtle">{options.length}</span>
                      <CaretDown size={15} className={`ml-auto flex-none text-fg-subtle transition-transform ${openGroup === group ? 'rotate-180' : ''}`} />
                    </button>
                    <div
                      className="grid transition-[grid-template-rows] duration-300 ease-out"
                      inert={openGroup !== group}
                      style={{ gridTemplateRows: openGroup === group ? '1fr' : '0fr' }}
                    >
                      <div className="overflow-hidden">
                        <p className="px-4 pt-4 text-[12px] leading-relaxed text-fg-subtle">{groupDesc(group)}</p>
                        <div className="flex flex-col gap-3 p-4">
                        {options.map((o) => (
                          <button
                            key={o.id}
                            type="button"
                            aria-pressed={selectedOs?.id === o.id}
                            onClick={() => setSelectedOs(o)}
                            className={`relative w-full rounded-control border bg-field-bg text-left transition-all ${selectedOs?.id === o.id ? 'border-success p-4' : 'border-border p-4 hover:border-fg-subtle/40'}`}
                          >
                            {selectedOs?.id === o.id && <span className="absolute right-3 top-3 font-bold text-success">✓</span>}
                            <div className="flex items-center gap-2.5">
                              <p className="text-sm font-medium">{`${o.name} ${o.version} ${o.variant}`.trim()}</p>
                              {(() => {
                                if (!o.eolDate || o.eolWarning !== 'before_date') return null
                                const eolTime = new Date(o.eolDate).getTime()
                                const daysDiff = (eolTime - Date.now()) / (1000 * 60 * 60 * 24)
                                const warnDays = o.eolWarningDays || 90
                                if (daysDiff > 0 && daysDiff <= warnDays) {
                                  return (
                                    <span className="ml-auto rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-400">
                                      EOL in {Math.ceil(daysDiff)}d
                                    </span>
                                  )
                                }
                                if (daysDiff <= 0) {
                                  return (
                                    <span className="ml-auto rounded bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-400">
                                      End of Life
                                    </span>
                                  )
                                }
                                return null
                              })()}
                            </div>
                            {o.warning && <p className="mt-1 text-[12px] text-amber-700 dark:text-amber-400">{o.warning}</p>}
                            <p className="mt-1 text-xs text-fg-muted">{variantDesc(o)}</p>
                          </button>
                        ))}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
                {!templatesLoading && !templatesError && osOptions.length === 0 && <p className="text-sm text-fg-subtle">No OS templates available.</p>}
              </div>
            </section>

            {selectedOs && (
              <>
                <section>
                  <h2 className="text-sm font-semibold">Swap Space</h2>
                  <p className="text-[12px] text-fg-subtle">Swap acts as backup memory to prevent crashes when physical memory is full. The chosen amount will be reserved on the storage disk.</p>
                  <div className="mt-3 flex flex-wrap gap-2.5">
                    {SWAPS.map((s) => (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={swap === s}
                        onClick={() => setSwap(s)}
                        className={`relative flex-1 rounded-control border px-6 py-3 text-[14px] font-medium transition-all ${swap === s ? 'border-success bg-emerald-500/10' : 'border-border bg-field-bg hover:border-fg-subtle/40'}`}
                      >
                        {swap === s && <span className="absolute -right-1.5 -top-1.5 flex size-4 items-center justify-center rounded-full bg-emerald-500 text-[10px] font-bold text-emerald-950">✓</span>}
                        {s}
                      </button>
                    ))}
                  </div>
                </section>

                <section>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="mr-auto text-sm font-semibold">SSH keys</h2>
                    <Button size="sm" variant="secondary" asChild><a href="/account#ssh" target="_blank" rel="noreferrer">Manage keys</a></Button>
                    <Refresh loading={keysLoading} onClick={refreshKeys} />
                  </div>
                  <p className="text-xs text-fg-muted">Selected keys are installed for the root user.</p>
                  {keysError && <Alert tone="danger">Could not load SSH keys. Refresh to try again.</Alert>}
                  {keysLoading ? <LoadingRows label="SSH keys" /> : keysError && !keyList ? null : sshKeys.length === 0 ? (
                    <div className="mt-2 rounded-control border border-border bg-surface p-8 text-center text-sm text-fg-subtle">No SSH Keys found</div>
                  ) : (
                    <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
                      {sshKeys.map((k) => (
                        <button
                          key={k.id}
                          type="button"
                          aria-pressed={selectedKeys.has(k.id)}
                          onClick={() => toggleKey(k.id)}
                          className={`relative rounded-control border bg-surface p-4 text-left ${selectedKeys.has(k.id) ? 'border-success' : 'border-border'}`}
                        >
                          {selectedKeys.has(k.id) && <span className="absolute right-0 top-0 flex size-5 items-center justify-center rounded-bl-lg bg-emerald-500 text-[11px] font-bold text-emerald-950">✓</span>}
                          <p className="text-sm font-medium">{k.name}</p>
                          <p className="text-[12px] text-fg-subtle">Owner: You</p>
                          <p className="text-[12px] text-fg-subtle">Created: {new Date(k.createdAt).toLocaleString()}</p>
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                {noKeysSelected && !keysLoading && (
                  <div className="flex gap-3 rounded-control border border-accent/30 bg-accent/10 p-4">
                    <span className="flex size-6 flex-none items-center justify-center rounded-control font-bold text-accent-text">i</span>
                    <div>
                      <p className="text-sm font-semibold">No SSH Keys Selected</p>
                      <p className="text-[12px] text-fg-muted">Without an SSH key, the panel will request a root password and try to email it to you.</p>
                    </div>
                  </div>
                )}
              </>
            )}

            <section>
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">Advanced</h2>
                <Button variant="secondary" size="sm" aria-expanded={advOpen} onClick={() => setAdvOpen(!advOpen)}>
                  {advOpen ? 'Hide options' : 'Show options'}
                </Button>
              </div>
              <div className="grid transition-[grid-template-rows] duration-300 ease-out" style={{ gridTemplateRows: advOpen ? '1fr' : '0fr' }}>
                <div inert={!advOpen} style={{ overflow: advOpen ? 'visible' : 'hidden' }}>
              {config.directSsh !== false && (
              <div className="mt-3 rounded-control border border-border bg-surface p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium">Direct SSH</p>
                    <p className="text-[12px] text-fg-subtle">Automatically enable SSH port forwarding when the server is built.</p>
                  </div>
                  <Switch checked={directSsh} onCheckedChange={setDirectSsh} aria-label="Direct SSH" />
                </div>
              </div>
              )}
              <h2 className="mt-6 text-sm font-semibold">IPv4 Public DNS Resolvers</h2>
              <p className="text-[12px] text-fg-subtle">A server requires two DNS resolvers. You may swap the system defaults for a preferred set of public resolvers.</p>
              <div className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <p className="text-[12px] text-fg-subtle">Primary</p>
                  <DnsDropdown value={dns1} onChange={setDns1} />
                </div>
                <div>
                  <p className="text-[12px] text-fg-subtle">Secondary</p>
                  <DnsDropdown value={dns2} onChange={setDns2} secondary />
                </div>
              </div>
                </div>
              </div>
            </section>

          </div>
          <aside className="border-t border-border pt-4 xl:sticky xl:top-4 xl:border-t-0 xl:border-l xl:pt-0 xl:pl-6">
            <h2 className="text-sm font-semibold">Installation summary</h2>
            <dl className="my-3 divide-y divide-border text-[13px]">
              {[
                ['Name', name || '—'], ['Operating system', osLabel || 'Not selected'],
                ['Time zone', tz], ['Swap', swap], ['SSH keys', keyList ? String(selectedKeys.size) : '—'],
                ['Direct SSH', directSshEnabled ? 'Enabled' : 'Disabled'],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-fg-muted">{label}</dt><dd className="text-right">{value}</dd>
                </div>
              ))}
            </dl>
            <Button className="w-full" disabled={keysLoading || !selectedOs || !name.trim()} onClick={() => setConfirmOpen(true)}>
              {isRebuild ? 'Review rebuild' : 'Review installation'}
            </Button>
          </aside>
        </div>
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogTitle className="text-center">Are you sure you want to install {osLabel} on this server{noKeysSelected ? ' without any SSH keys' : ''}?</DialogTitle>
          <DialogDescription className="text-center">
            {isRebuild
              ? 'This will wipe all existing data and install a fresh operating system.'
              : 'This will provision the operating system and configure network and cloud-init settings.'}
          </DialogDescription>
          {selectedOs?.warning && <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">{selectedOs.warning}</p>}
          <div className="mt-4 flex gap-3">
            <Button variant="secondary" className="flex-1" onClick={() => setConfirmOpen(false)}>Cancel</Button>
            <Button className="flex-1" onClick={startInstall}>Install Now</Button>
          </div>
        </DialogContent>
      </Dialog>
    </AppShell>
  )
}
