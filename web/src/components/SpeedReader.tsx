import { Pause, Play, RotateCcw, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const WPM_KEY = 'bookshelf.wpm'
const IDLE_MS = 2000

/** Index of the letter the eye fixates on (Spritz ORP): 1st letter for 1, 2nd for 2-5, 3rd for 6-9, 4th for
 * 10-13, 5th for 14+ letters, counted after any leading quote or bracket. */
function pivotIndex(word: string) {
  const lead = word.match(/^\W*/)?.[0].length ?? 0
  const n = word.replace(/\W/g, '').length
  const orp = n <= 1 ? 0 : n <= 5 ? 1 : n <= 9 ? 2 : n <= 13 ? 3 : 4
  return Math.min(lead + orp, word.length - 1)
}

/** Longer words and punctuation get more time, like the pauses of normal reading. */
function delay(word: string, wpm: number) {
  const pause = /[.!?]["'”’)\]]*$/.test(word) ? 2.2 : /[,;:—–]["'”’)\]]*$/.test(word) ? 1.5 : 1
  return (60_000 / wpm) * pause * (word.length > 8 ? 1.3 : 1)
}

/** One word at a time at a fixed focal point (RSVP). Stops at the page end and calls `onEnd`; the parent turns the
 * page and passes the next page's text, so reading continues while `playing` stays true. The parent owns the word
 * position, so switching into or out of full screen keeps the place. `immersive` fills its container: big word,
 * and the bars (`caption`, `chrome`, controls) fade out while playing until the mouse moves. */
export function SpeedReader({
  text,
  index: i,
  onIndexChange: setI,
  playing,
  onPlayingChange,
  onEnd,
  immersive = false,
  caption,
  chrome,
}: {
  text: string
  index: number
  onIndexChange: (index: number) => void
  playing: boolean
  onPlayingChange: (playing: boolean) => void
  onEnd: () => void
  immersive?: boolean
  caption?: string
  chrome?: ReactNode
}) {
  const words = text.split(/\s+/).filter(Boolean)
  const [wpm, setWpm] = useState(() => Number(localStorage.getItem(WPM_KEY)) || 300)
  const [idle, setIdle] = useState(false)
  const lastMove = useRef(0)

  useEffect(() => {
    if (!playing) return
    if (i >= words.length) {
      onEnd()
      return
    }
    const id = setTimeout(() => setI(i + 1), delay(words[i] ?? '', wpm))
    return () => clearTimeout(id)
    // Re-arm per word; `words`, `onEnd` and `setI` are rebuilt each render but only change with `text`/the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, i, wpm, text])

  const changeWpm = (v: number) => {
    const next = Math.min(900, Math.max(100, v))
    setWpm(next)
    localStorage.setItem(WPM_KEY, String(next))
  }

  // Space plays and pauses, ↑ ↓ change the speed; not while typing (and Space not on a focused button, which
  // already clicks it).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !(e.target instanceof Element)) return
      if (e.target.closest('input, textarea, select, [role="dialog"]')) return
      if (e.key === ' ' && !e.target.closest('button')) onPlayingChange(!playing)
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') changeWpm(wpm + (e.key === 'ArrowUp' ? 25 : -25))
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Immersive: the bars fade out after the mouse rests for IDLE_MS while playing.
  useEffect(() => {
    if (!immersive || !playing) return
    lastMove.current = Date.now()
    const id = setInterval(() => setIdle(Date.now() - lastMove.current > IDLE_MS), 300)
    return () => clearInterval(id)
  }, [immersive, playing])
  const wake = () => {
    lastMove.current = Date.now()
    if (idle) setIdle(false)
  }
  const hidden = immersive && playing && idle

  if (words.length === 0) {
    return <p className="text-muted-foreground">No text on this page. It may be blank or a picture.</p>
  }

  const word = words[Math.min(i, words.length - 1)] ?? ''
  const p = pivotIndex(word)
  const minutesLeft = Math.ceil((words.length - i) / wpm)
  const done = Math.min(i, words.length) / words.length
  const fade = cn('motion-safe:transition-opacity motion-safe:duration-500', hidden && 'pointer-events-none opacity-0')

  // Equal side columns keep the pivot letter at the same spot for every word, so the eyes never move.
  const display = (
    <div className={cn('relative w-full', immersive ? 'py-14' : 'py-8')}>
      <span aria-hidden className={cn('absolute top-0 left-1/2 w-px bg-red-400/50', immersive ? 'h-8' : 'h-4')} />
      <span aria-hidden className={cn('absolute bottom-0 left-1/2 w-px bg-red-400/50', immersive ? 'h-8' : 'h-4')} />
      <p
        className={cn(
          'grid grid-cols-[1fr_auto_1fr] font-serif leading-tight select-none',
          immersive ? 'text-[clamp(3rem,8vw,7.5rem)]' : 'text-4xl sm:text-5xl',
        )}
      >
        <span className="text-right whitespace-pre">{word.slice(0, p)}</span>
        <span className="text-red-400">{word[p]}</span>
        <span className="text-left whitespace-pre">{word.slice(p + 1)}</span>
      </p>
    </div>
  )

  const controls = (
    <div className="flex flex-wrap items-center gap-3">
      <Button onClick={() => onPlayingChange(!playing)} aria-keyshortcuts="Space">
        {playing ? <Pause /> : <Play />} {playing ? 'Pause' : 'Play'}
      </Button>
      <Button variant="outline" size="sm" onClick={() => setI(Math.max(0, i - 10))} disabled={i === 0}>
        <Undo2 /> Back 10 words
      </Button>
      <Button variant="ghost" size="sm" onClick={() => setI(0)} disabled={i === 0}>
        <RotateCcw /> Restart page
      </Button>
      <label className="ml-auto flex items-center gap-3 text-sm">
        <span className="w-20 text-right tabular-nums">{wpm} wpm</span>
        <input
          type="range"
          min={100}
          max={900}
          step={25}
          value={wpm}
          onChange={(e) => changeWpm(Number(e.target.value))}
          aria-label="Words per minute"
          aria-keyshortcuts="ArrowUp ArrowDown"
          className="w-36 accent-primary"
        />
      </label>
    </div>
  )

  const hint = (
    <p className="text-xs text-muted-foreground">
      Word {Math.min(i + 1, words.length)} of {words.length} on this page · about {minutesLeft} min left ·{' '}
      <kbd className="rounded border border-border px-1">Space</kbd> play/pause ·{' '}
      <kbd className="rounded border border-border px-1">↑</kbd> <kbd className="rounded border border-border px-1">↓</kbd> speed ·{' '}
      <kbd className="rounded border border-border px-1">←</kbd> <kbd className="rounded border border-border px-1">→</kbd> turn
      pages. Understanding drops above about 400 wpm for dense books; take breaks.
    </p>
  )

  if (immersive) {
    return (
      <section
        aria-label="Speed reading"
        onMouseMove={wake}
        onPointerDown={wake}
        className={cn('flex h-full w-full flex-col', hidden && 'cursor-none')}
      >
        <header className={cn('flex h-12 shrink-0 items-center gap-3 px-4 text-sm', fade)}>
          <span className="truncate font-medium">{caption}</span>
          <span className="flex-1" />
          {chrome}
        </header>
        {/* A click on the word plays or pauses, the way a video does. */}
        <button
          type="button"
          onClick={() => onPlayingChange(!playing)}
          aria-label={playing ? 'Pause' : 'Play'}
          className="flex min-h-0 flex-1 cursor-[inherit] items-center justify-center px-6 outline-none"
        >
          {display}
        </button>
        <footer className={cn('mx-auto w-full max-w-4xl shrink-0 space-y-3 px-6 pb-6', fade)}>
          {controls}
          {hint}
        </footer>
        <div className="h-0.5 shrink-0 bg-white/10" aria-hidden>
          <div className="h-full origin-left bg-red-400/60" style={{ transform: `scaleX(${done})` }} />
        </div>
      </section>
    )
  }

  return (
    <section aria-label="Speed reading" className="space-y-5 rounded-2xl border border-border bg-card p-5">
      {display}
      <div className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className="h-full origin-left bg-primary/60" style={{ transform: `scaleX(${done})` }} />
      </div>
      {controls}
      {hint}
    </section>
  )
}
