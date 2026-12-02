import * as React from 'react'
import { animate, motionSafe, springs } from '../../motion/index.js'
import { usePrefersReducedMotion } from '../../motion/react.js'
import { cn } from '../../lib/utils.js'

export interface RollingNumberProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> {
  readonly value: number
  /** Turns the number into text; defaults to locale-grouped integers. Only digits roll; other glyphs swap. */
  readonly format?: (value: number) => string
}

/**
 * A number whose changed digits roll vertically: the old digit slides up and out while the new one rises in.
 * Counters, costs, tab counts. Keeps tabular widths so nothing around it shifts. Screen readers get the plain text.
 */
export function RollingNumber({ value, format = defaultFormat, className, ...props }: RollingNumberProps) {
  const text = format(value)
  const [direction, setDirection] = React.useState<1 | -1>(1)
  const [last, setLast] = React.useState(value)
  if (last !== value) {
    setDirection(value >= last ? 1 : -1)
    setLast(value)
  }
  // Keyed from the right, so the ones digit keeps its slot while the number grows or shrinks.
  return (
    <span className={cn('dshx:inline-flex dshx:tabular-nums', className)} {...props}>
      <span className="dshx:sr-only">{text}</span>
      <span aria-hidden className="dshx:inline-flex">
        {Array.from(text).map((char, index) => (
          <RollingChar key={text.length - index} char={char} direction={direction} />
        ))}
      </span>
    </span>
  )
}

/**
 * One rolling glyph. It remembers the glyph it showed, so a parent re-render in the middle of a roll (a ticking clock
 * nearby) neither cuts the roll short nor drops the outgoing digit. It clips with `clip-path` rather than
 * `overflow: hidden`, which would move an inline-block's baseline to its bottom edge and lift the digits off the line.
 */
function RollingChar({ char, direction }: { readonly char: string; readonly direction: 1 | -1 }) {
  const ref = React.useRef<HTMLSpanElement>(null)
  const prevRef = React.useRef<HTMLSpanElement>(null)
  const [shown, setShown] = React.useState(char)
  const [outgoing, setOutgoing] = React.useState<string | null>(null)
  if (shown !== char) {
    setOutgoing(shown)
    setShown(char)
  }
  React.useLayoutEffect(() => {
    if (ref.current == null || prevRef.current == null) return
    const offset = direction === 1 ? '100%' : '-100%'
    const back = direction === 1 ? '-100%' : '100%'
    const incoming = animate(ref.current, { transform: [`translateY(${offset})`, 'translateY(0%)'], opacity: [0, 1] }, motionSafe(springs.snappy))
    const leaving = animate(prevRef.current, { transform: ['translateY(0%)', `translateY(${back})`], opacity: [1, 0] }, motionSafe(springs.snappy))
    let current = true
    void leaving.finished.then(() => {
      if (current) setOutgoing(null)
    })
    return () => {
      current = false
      incoming.complete()
      leaving.complete()
    }
    // Only a new glyph starts a roll; clearing the outgoing glyph must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown])
  return (
    <span className="dshx:relative dshx:inline-block dshx:[clip-path:inset(0)]">
      <span ref={ref} className="dshx:inline-block">
        {shown}
      </span>
      {outgoing === null ? null : (
        <span ref={prevRef} className="dshx:absolute dshx:inset-0 dshx:inline-block">
          {outgoing}
        </span>
      )}
    </span>
  )
}

const defaultFormat = (value: number) => Math.round(value).toLocaleString()

export interface ShimmerTextProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** Sweep while true; stops on the plain colour when false. */
  readonly active?: boolean
  /** Seconds per sweep. */
  readonly duration?: number
}

/** The highlight window's width, as a fraction of the label's. */
const SHIMMER_BAND = 0.4
const SHIMMER_MASK = 'linear-gradient(90deg, transparent, #000 50%, transparent)'

/** The window crossing the label, and the bright copy moving the other way so its glyphs stay over the label's. */
const shimmerSweep = {
  band: [{ transform: 'translateX(-100%)' }, { transform: `translateX(${100 / SHIMMER_BAND}%)` }],
  copy: [{ transform: `translateX(${SHIMMER_BAND * 100}%)` }, { transform: 'translateX(-100%)' }],
} as const satisfies Record<string, readonly Keyframe[]>

/**
 * Text with a highlight band sweeping through it: the in-progress step label ("Searching for …"), a live status.
 * Falls back to plain muted text under reduced motion.
 *
 * The sweep animates only `transform`, which the compositor runs off the main thread. Sweeping the label's own
 * `background-position` instead repainted the page and wrote its inline style on every frame for as long as an Agent
 * worked, also in threads kept mounted behind a tab, and every style observer on the page woke with it. A highlighted
 * copy of the label, hidden from assistive technology, shows through a masked window moving across it.
 */
export function ShimmerText({ active = true, duration = 1.6, className, style, children, ...props }: ShimmerTextProps) {
  const bandRef = React.useRef<HTMLSpanElement>(null)
  const copyRef = React.useRef<HTMLSpanElement>(null)
  const reduced = usePrefersReducedMotion()
  const on = active && !reduced
  React.useEffect(() => {
    const band = bandRef.current
    const copy = copyRef.current
    if (!on || band == null || copy == null || typeof band.animate !== 'function') return
    const timing: KeyframeAnimationOptions = { duration: duration * 1000, easing: 'linear', iterations: Infinity }
    const sweeps = [band.animate([...shimmerSweep.band], timing), copy.animate([...shimmerSweep.copy], timing)]
    // One start time keeps the window and its counter-moving copy in step.
    const start = band.ownerDocument.timeline?.currentTime ?? null
    if (start !== null) for (const sweep of sweeps) sweep.startTime = start
    return () => {
      for (const sweep of sweeps) sweep.cancel()
    }
  }, [on, duration])
  if (!on) {
    return (
      <span className={cn('dshx:text-muted-foreground', className)} style={style} {...props}>
        {children}
      </span>
    )
  }
  return (
    <span className={cn('dshx:relative dshx:text-muted-foreground', className)} style={style} {...props}>
      {children}
      <span aria-hidden="true" style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', userSelect: 'none' }}>
        <span
          ref={bandRef}
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            width: `${SHIMMER_BAND * 100}%`,
            overflow: 'hidden',
            maskImage: SHIMMER_MASK,
            WebkitMaskImage: SHIMMER_MASK,
            transform: 'translateX(-100%)',
            willChange: 'transform',
          }}
        >
          <span
            ref={copyRef}
            className="dshx:text-foreground"
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: `${100 / SHIMMER_BAND}%`,
              whiteSpace: 'inherit',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              willChange: 'transform',
            }}
          >
            {children}
          </span>
        </span>
      </span>
    </span>
  )
}
