import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

interface AuthHeadingProps {
  title: string
  description: string
  children?: ReactNode
}

export function AuthHeading({ title, description, children }: AuthHeadingProps) {
  return (
    <div className="animate-fade-up flex flex-col gap-2">
      <h1 className="text-[clamp(1.875rem,2.8vw,2.375rem)] leading-[1.1] font-semibold tracking-[-0.045em] text-balance text-fg">
        {title}
      </h1>
      <p className="text-[14px] leading-relaxed text-fg-muted sm:text-[15px]">{description}</p>
      {children}
    </div>
  )
}

interface AuthSwitchProps {
  prompt: string
  linkLabel: string
  to: string
}

export function AuthSwitch({ prompt, linkLabel, to }: AuthSwitchProps) {
  return (
    <p className="animate-fade-up text-[13px] text-fg-muted" style={{ animationDelay: '280ms' }}>
      {prompt}{' '}
      <Link to={to} className="font-medium text-accent-text underline-offset-4 hover:underline">
        {linkLabel}
      </Link>
    </p>
  )
}
