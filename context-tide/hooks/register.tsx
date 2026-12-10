import type { EngineInterface, Register, SessionContextUsage, SessionPromptCache, ThemeSetArgs } from 'claude-code'

import { makeColors } from './make-colors.js'

// Context Tide: the backdrop is a tide that rises as the context window fills,
// and a ring in the top-right corner drains as the prompt cache runs out.

const { theme, problems } = makeColors({
  label: 'Context Tide',
  only: 'dark',
  roles: { accent: '#4fb6c9', danger: '#e0675a', success: '#5fb98a', warning: '#d9a441', pro: '#9b86d6' },
  dark: {
    gray: {
      anchors: {
        'surface-0': '#0d1419',
        'surface-1': '#131c23',
        'surface-2': '#18232b',
        'surface-3': '#1d2932',
        'text-primary': '#e6eef2',
        'text-secondary': '#b7c6ce',
        'text-muted': '#8fa1ab',
      },
    },
  },
})

const LOOK: ThemeSetArgs = {
  colors: theme,
  overrideColorScheme: 'dark',
  backdrop: { scene: 'tide', glass: { blur: 14, opacity: 0.55 } },
}

// What the scene shows. Module state: a reload re-reads it at session.start.
let context: SessionContextUsage | undefined
let cache: SessionPromptCache | undefined
let lastKey = ''

const TTL_MS = { '5m': 300_000, '1h': 3_600_000 } as const

function tideColor(percent: number): string {
  if (percent >= 80) return '#e0675a'
  if (percent >= 60) return '#d9a441'
  return '#3fb1b8'
}

function cacheColor(fraction: number, leftMs: number): string {
  if (leftMs < 60_000) return '#e0675a'
  if (fraction < 0.35) return '#d9a441'
  return '#5fb98a'
}

function clockText(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

function kTokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M` : `${Math.round(n / 1000)}k`
}

// The cache's remaining time, from the last reading and the clock.
function cacheLeft(now: number): { leftMs: number; ttlMs: number } {
  const ttlMs = cache ? TTL_MS[cache.ttl] : TTL_MS['5m']
  const at = cache?.expiresAt
  return { leftMs: at === undefined ? 0 : Math.max(0, at - now), ttlMs }
}

// Two swells, each a whole number of wavelengths across 2400 units, so a
// slide of 1200 lands exactly where it began: the loop has no seam.
function swell(wavelength: number, amp: number, closed: boolean): string {
  const half = wavelength / 2
  let d = `M0 20 Q${half / 2} ${20 - amp} ${half} 20`
  for (let x = half * 2; x <= 2400; x += half) d += ` T${x} 20`
  return closed ? `${d} V40 H0 Z` : d
}
const WAVE_A_PATH = swell(400, 11, false)
const WAVE_B_PATH = swell(600, 7, true)

// The countdown as four reels of digits that CSS turns, so it ticks with no
// redraw. Each reel runs one cycle from its highest digit down to 0, started
// at the phase the remaining time puts it at.
const GLYPH = 36
const REELS = [
  { x: -45, unit: 600_000, count: 6 }, // tens of minutes
  { x: -27, unit: 60_000, count: 10 }, // minutes
  { x: 9, unit: 10_000, count: 6 }, // tens of seconds
  { x: 27, unit: 1_000, count: 10 }, // seconds
] as const

function countdown(leftMs: number): { markup: string; css: string } {
  let markup = '<g class="live">'
  let css = ''
  REELS.forEach((reel, i) => {
    const period = reel.unit * reel.count
    const digit = Math.floor(leftMs / reel.unit) % reel.count
    const phase = (period - (leftMs % period)) % period
    const top = -(reel.count - 1) * GLYPH
    css +=
      `.reel${i} { animation: turn${i} ${period / 1000}s steps(${reel.count}, end) ${(-phase / 1000).toFixed(3)}s infinite; }\n` +
      `@keyframes turn${i} { from { transform: translateY(${top}px); } to { transform: translateY(${GLYPH}px); } }\n`
    let glyphs = ''
    for (let d = 0; d < reel.count; d++) glyphs += `<text x="9" y="${d * GLYPH + 27}" text-anchor="middle">${d}</text>`
    markup +=
      `<svg x="${reel.x}" y="-22" width="18" height="${GLYPH}" overflow="hidden" class="clock">` +
      `<g class="reel${i}" transform="translate(0 ${-digit * GLYPH})">${glyphs}</g></svg>`
  })
  markup += '<text x="0" y="3" class="clock" text-anchor="middle">:</text></g>'
  return { markup, css }
}

// The ring's color over the time left: green, amber under a third, red in the
// last minute, switched by keyframes so no redraw is needed.
function ringTint(leftMs: number, ttlMs: number): string {
  const at = (msLeft: number) => Math.min(100, Math.max(0, ((leftMs - msLeft) / leftMs) * 100)).toFixed(2)
  const now = cacheColor(leftMs / ttlMs, leftMs)
  return (
    `@keyframes tint { 0% { stroke: ${now}; } ` +
    (leftMs / ttlMs >= 0.35 && leftMs > 60_000 ? `${at(ttlMs * 0.35)}% { stroke: #d9a441; } ` : '') +
    (leftMs > 60_000 ? `${at(60_000)}% { stroke: #e0675a; } ` : '') +
    `100% { stroke: #e0675a; } }`
  )
}

function scene(now: number): string {
  const percent = Math.min(100, Math.max(0, context?.percent ?? 0))
  const hasFill = context?.percent !== undefined
  const color = tideColor(percent)
  const level = 100 - percent // the waterline, in % from the top

  const window = context?.window ?? 0
  const used = context?.tokens
  const contextLabel = hasFill
    ? `context ${Math.round(percent)}%  ·  ${kTokens(used ?? 0)} / ${kTokens(window)}`
    : `context  ·  ${window > 0 ? kTokens(window) : ''} window, waiting for the first reply`
  const labelY = Math.max(level, 6)

  // The cache ring.
  const { leftMs, ttlMs } = cacheLeft(now)
  const isWarm = leftMs > 0
  const fraction = isWarm ? leftMs / ttlMs : 0
  const r = 62
  const C = 2 * Math.PI * r
  const offsetNow = (C * (1 - fraction)).toFixed(1)
  const ringColor = cacheColor(fraction, leftMs)
  const coldLabel = cache ? 'cold' : 'no cache'
  const ttlLabel = cache ? `cache · ${cache.ttl}` : 'cache'
  const drainSeconds = (leftMs / 1000).toFixed(1)
  const clock = isWarm ? countdown(leftMs) : { markup: '', css: '' }
  const tint = isWarm ? ringTint(leftMs, ttlMs) : ''

  // Phase the waves by the wall clock, so a redraw carries on where it was.
  const WAVE_A = 40_000
  const WAVE_B = 57_000
  const delayA = -((now % WAVE_A) / 1000)
  const delayB = -((now % WAVE_B) / 1000)

  // Grid lines at each quarter of the window.
  const grid = [25, 50, 75]
    .map(
      q =>
        `<line x1="0" x2="100%" y1="${100 - q}%" y2="${100 - q}%" class="grid"/>` +
        `<svg x="0" y="${100 - q}%" width="100%" height="1" overflow="visible"><text x="99%" y="-6" class="gridlabel" text-anchor="end">${q}%</text></svg>`,
    )
    .join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" preserveAspectRatio="none">
<style>
.grid { stroke: #8fa1ab; stroke-opacity: 0.10; stroke-width: 1; stroke-dasharray: 2 6; }
.gridlabel { fill: #8fa1ab; fill-opacity: 0.35; font: 11px ui-monospace, monospace; }
.label { fill: ${color}; fill-opacity: 0.85; font: 600 13px ui-monospace, monospace; letter-spacing: 0.5px; }
.wave { animation: drift ${WAVE_A / 1000}s linear ${delayA.toFixed(2)}s infinite; }
.wave2 { animation: drift ${WAVE_B / 1000}s linear ${delayB.toFixed(2)}s infinite reverse; }
@keyframes drift { from { transform: translateX(0px); } to { transform: translateX(-1200px); } }
.ring { animation: drain ${drainSeconds}s linear forwards${tint ? `, tint ${drainSeconds}s step-end forwards` : ''}; }
${tint}
${clock.css}
.live { animation: vanish ${drainSeconds}s step-end forwards; }
.cold { opacity: ${isWarm ? 0 : 1}; ${isWarm ? `animation: appear ${drainSeconds}s step-end forwards;` : ''} }
@keyframes vanish { from { opacity: 1; } to { opacity: 0; } }
@keyframes appear { from { opacity: 0; } to { opacity: 1; } }
@keyframes drain { from { stroke-dashoffset: ${offsetNow}; } to { stroke-dashoffset: ${C.toFixed(1)}; } }
.clock { fill: #e6eef2; fill-opacity: 0.9; font: 600 30px ui-monospace, monospace; }
.ttl { fill: #8fa1ab; fill-opacity: 0.8; font: 13px ui-monospace, monospace; letter-spacing: 1px; }
</style>
<defs>
<linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="${color}" stop-opacity="0.30"/>
<stop offset="1" stop-color="${color}" stop-opacity="0.08"/>
</linearGradient>
<radialGradient id="glow" cx="0.5" cy="0" r="1">
<stop offset="0" stop-color="#1a2a33"/>
<stop offset="1" stop-color="#0d1419"/>
</radialGradient>
</defs>
<rect width="100%" height="100%" fill="url(#glow)"/>
${grid}
${
  hasFill
    ? `<rect x="0" y="${level}%" width="100%" height="${percent}%" fill="url(#water)"/>
<svg x="0" y="${level}%" width="100%" height="1" overflow="visible"><g transform="translate(0 -20)">
<svg x="0" y="0" width="100%" height="40" viewBox="0 0 1200 40" preserveAspectRatio="none" overflow="visible">
<path class="wave2" d="${WAVE_B_PATH}" fill="${color}" fill-opacity="0.12"/>
<path class="wave" d="${WAVE_A_PATH}" fill="none" stroke="${color}" stroke-opacity="0.7" stroke-width="2"/>
</svg></g></svg>`
    : ''
}
<svg x="0" y="${labelY}%" width="100%" height="1" overflow="visible"><text x="24" y="-20" class="label">${contextLabel}</text></svg>
<svg x="0" y="0" width="100%" height="100%" viewBox="0 0 1000 1000" preserveAspectRatio="xMaxYMin meet">
<g transform="translate(900 120)">
<circle r="${r}" fill="#0d1419" fill-opacity="0.6" stroke="#8fa1ab" stroke-opacity="0.18" stroke-width="7"/>
${
  isWarm
    ? `<circle class="ring" r="${r}" fill="none" stroke="${ringColor}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${offsetNow}" transform="rotate(-90)"/>`
    : ''
}
${clock.markup}
<text y="8" class="clock cold" text-anchor="middle">${coldLabel}</text>
<text y="${r + 30}" class="ttl" text-anchor="middle">${ttlLabel}</text>
</g>
</svg>
</svg>`
}

// Redraw only when what the scene says has changed.
async function refresh($: EngineInterface, force = false): Promise<void> {
  const now = await $.clock.now()
  const { leftMs } = cacheLeft(now)
  const key = `${context?.percent}|${context?.tokens}|${context?.window}|${cache?.expiresAt}|${cache?.ttl}|${leftMs > 0}`
  if (force || key !== lastKey) {
    lastKey = key
    $.ui.invalidate('ui.render')
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const unpainted = problems.find(line => line.startsWith("Desktop won't paint"))
    if (unpainted !== undefined) $.ui.toast(unpainted)

    const set = await $.theme.set(LOOK)
    if (!set.isDrawn) $.ui.status(set.reason)

    const usage = await $.session.usage()
    context = usage.context
    cache = usage.promptCache
    await refresh($, true)

    // Tick the countdown once a second; it redraws only while the cache is warm.
    $.clock.every(1000, () => {
      void refresh($)
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    context = e.context
    cache = e.promptCache
    await refresh($)
    return next(e)
  })

  on('ui.render', { component: 'Backdrop' }, async ($, e, next) => {
    if (e.surface !== 'desktop' && e.surface !== 'mobile') return next(e)
    if (e.props.scene !== 'tide') return next(e)

    const { Svg } = $.ui.resolve(e)
    const now = await $.clock.now()
    const pct = context?.percent
    const { leftMs } = cacheLeft(now)
    const alt =
      `Context window ${pct === undefined ? 'not measured yet' : `${Math.round(pct)}% full`}; ` +
      `prompt cache ${leftMs > 0 ? `expires in ${clockText(leftMs)}` : 'cold'}`

    return <Svg source={scene(now)} alt={alt} isInteractive />
  })
}
