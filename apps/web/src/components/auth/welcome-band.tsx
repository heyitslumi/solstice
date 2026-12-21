import { useEffect, useRef } from 'react'

// Ordered dither band behind the panel preview. 16px squares, amber palette,
// drifting slowly at about 12fps; the real dashboard sits on top of it.
const CELL = 16
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
const PALETTE = [
  '#2b1204',
  '#431d06',
  '#5e2a08',
  '#7d380a',
  '#9a4a06',
  '#b95a0a',
  '#d96d0e',
  '#f08514',
  '#fd9d1e',
  '#ffb640',
  '#fd9d1e',
  '#f08514',
  '#d96d0e',
  '#b95a0a',
  '#9a4a06',
  '#7d380a',
  '#5e2a08',
  '#431d06',
]

export function WelcomeBand({
  variant = 'side',
  imageUrl,
  imageDim = 75,
}: {
  variant?: 'side' | 'panel'
  imageUrl?: string
  imageDim?: number
}) {
  const bandRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const image = imageUrl?.trim() ?? ''

  useEffect(() => {
    if (image) return
    const band = bandRef.current
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!band || !canvas || !context) return

    let drift = 0
    let frame = 0
    let last = 0
    let on = true
    let resize: ResizeObserver | undefined
    let seen: IntersectionObserver | undefined

    const paint = () => {
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (!width || !height) return

      const dpr = Math.min(2, window.devicePixelRatio || 1)
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr)
        canvas.height = Math.round(height * dpr)
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0)

      const cols = Math.ceil(width / CELL)
      const rows = Math.ceil(height / CELL)
      const n = PALETTE.length
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const t = (0.72 * (col / cols) + 0.28 * (row / rows)) * 0.5 + drift
          const at = (((t % 1) + 1) % 1) * n
          const index = Math.floor(at)
          const pick =
            at - index > (BAYER[(row & 3) * 4 + (col & 3)] + 0.5) / 16
              ? (index + 1) % n
              : index
          context.fillStyle = PALETTE[pick]
          context.fillRect(col * CELL, row * CELL, CELL, CELL)
        }
      }
    }

    const tick = (now: number) => {
      if (!on) return
      if (now - last > 80) {
        drift = (drift + (now - (last || now)) / 1000 / 60) % 1
        last = now
        paint()
      }
      frame = requestAnimationFrame(tick)
    }

    paint()
    resize = new ResizeObserver(paint)
    resize.observe(canvas)
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      seen = new IntersectionObserver(([entry]) => {
        const wasOn = on
        on = !!entry?.isIntersecting
        if (on && !wasOn) {
          last = 0
          frame = requestAnimationFrame(tick)
        }
      })
      seen.observe(band)
      frame = requestAnimationFrame(tick)
    }

    return () => {
      on = false
      cancelAnimationFrame(frame)
      resize?.disconnect()
      seen?.disconnect()
    }
  }, [image])

  const side = variant === 'side'
  const dim = Math.max(0, Math.min(100, imageDim)) / 100

  return (
    <div
      ref={bandRef}
      aria-hidden="true"
      className={
        side
          ? 'sticky top-0 hidden h-svh min-w-0 flex-1 overflow-hidden border-l border-white/[0.09] bg-[#2b1204] lg:block'
          : 'relative hidden h-full min-h-[560px] w-full overflow-hidden border-l border-white/[0.09] bg-[#2b1204] lg:block'
      }
    >
      {image ? (
        <>
          <img src={image} alt="" className="absolute inset-0 h-full w-full object-cover" />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-[#070b12]"
            style={{ opacity: dim }}
          />
        </>
      ) : (
        <>
          <canvas ref={canvasRef} className="absolute inset-0 size-full" />
          <div
            className={
              side
                ? 'absolute top-[24%] left-[10%] w-[clamp(1200px,120%,1600px)] max-w-none overflow-hidden rounded-l-[1.125rem] border border-r-0 border-white/[0.16] bg-[#0e1420] shadow-[0_1px_2px_rgba(3,7,18,0.5),0_32px_80px_-24px_rgba(3,7,18,0.85)]'
                : 'absolute top-[18%] left-[10%] w-[900px] max-w-none overflow-hidden rounded-l-[1.125rem] border border-r-0 border-white/[0.16] bg-[#0e1420] shadow-[0_1px_2px_rgba(3,7,18,0.5),0_32px_80px_-24px_rgba(3,7,18,0.85)]'
            }
          >
            <img
              src="/shots/overview.webp"
              alt=""
              width={1600}
              height={1000}
              loading="lazy"
              decoding="async"
              className="block h-auto w-full select-none"
            />
          </div>
        </>
      )}
    </div>
  )
}
