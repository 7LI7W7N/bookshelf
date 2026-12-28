import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { HighlightToolbar, paperClass } from '@/components/annotations'
import { useAsync } from '@/hooks/use-async'
import { api, pageImageUrl, type Annotation, type Color, type PageWords } from '@/lib/api'
import { cn } from '@/lib/utils'

type Box = [number, number, number, number]

/** One box per line over the words a..b (same grouping the server uses for saved highlights). */
function lineBoxes(words: PageWords['words'], a: number, b: number): Box[] {
  const boxes: Box[] = []
  let line: string | null = null
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
    const w = words[i]
    if (!w) continue
    const last = boxes[boxes.length - 1]
    if (last && w[5] === line) boxes[boxes.length - 1] = [Math.min(last[0], w[0]), Math.min(last[1], w[1]), Math.max(last[2], w[2]), Math.max(last[3], w[3])]
    else boxes.push([w[0], w[1], w[2], w[3]])
    line = w[5]
  }
  return boxes
}

/** Page coordinates (points) as percentages of the image, so the layer scales with it. */
const place = (p: PageWords, [x0, y0, x1, y1]: Box) => ({
  left: `${(x0 / p.w) * 100}%`,
  top: `${(y0 / p.h) * 100}%`,
  width: `${((x1 - x0) / p.w) * 100}%`,
  height: `${((y1 - y0) / p.h) * 100}%`,
})

/**
 * The real page image with highlights painted on it. Select by dragging across words (mouse), double-clicking a
 * word, or tapping the first and last word (touch). Clicking a highlighted word opens its note.
 */
export function OriginalPage({
  bookId,
  page,
  title,
  annotations,
  onChanged,
  onOpen,
  fit = false,
}: {
  bookId: number
  page: number
  title: string
  annotations: Annotation[]
  onChanged: () => void
  onOpen: (a: Annotation) => void
  /** Full screen: the whole page fits the viewport (below a 3rem bar, between 3.5rem side buttons), sharper image. */
  fit?: boolean
}) {
  // Refetch the drawn highlights whenever the page's annotations change.
  const version = annotations.map((a) => `${a.id}:${a.color}:${a.note ? 1 : 0}`).join(',')
  const { data } = useAsync(() => api.pageWords(bookId, page), `${bookId}/${page}/${version}`)
  const [sel, setSel] = useState<{ a: number; b: number; done: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const layer = useRef<HTMLDivElement>(null)
  const drag = useRef<{ from: number; moved: boolean } | null>(null)
  const tapAnchor = useRef<number | null>(null)

  const highlightOf = new Map<number, number>() // word index -> highlight id
  for (const h of data?.highlights ?? []) for (const i of h.words) highlightOf.set(i, h.id)
  const openWord = (i: number) => {
    const found = annotations.find((a) => a.id === highlightOf.get(i))
    if (found) onOpen(found)
    return Boolean(found)
  }

  useEffect(() => {
    const away = (e: globalThis.PointerEvent) => {
      const t = e.target as Element
      if (!layer.current?.contains(t) && !t.closest('[role="toolbar"]')) {
        setSel(null)
        tapAnchor.current = null
      }
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setSel(null)
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [])

  const wordAt = (e: { clientX: number; clientY: number }) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-word]')
    return el && layer.current?.contains(el) ? Number(el.dataset.word) : null
  }

  const down = (e: PointerEvent) => {
    if (e.button !== 0) return
    const i = wordAt(e)
    if (i === null) {
      setSel(null)
      tapAnchor.current = null
      return
    }
    if (e.pointerType === 'mouse') {
      e.preventDefault() // no native image drag or text selection
      drag.current = { from: i, moved: false }
      setSel({ a: i, b: i, done: false })
    } else if (tapAnchor.current === null) {
      if (!openWord(i)) {
        tapAnchor.current = i
        setSel({ a: i, b: i, done: false })
      }
    } else {
      setSel({ a: tapAnchor.current, b: i, done: true })
      tapAnchor.current = null
    }
  }

  const move = (e: PointerEvent) => {
    if (!drag.current) return
    const i = wordAt(e)
    if (i !== null && i !== sel?.b) {
      drag.current.moved = true
      setSel({ a: drag.current.from, b: i, done: false })
    }
  }

  const up = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    if (d.moved) setSel((s) => (s ? { ...s, done: true } : s))
    else {
      setSel(null)
      openWord(d.from)
    }
  }

  const save = async (color: Color, withNote: boolean) => {
    if (!sel) return
    try {
      const created = await api.annotateWords({ bookId, page, start: Math.min(sel.a, sel.b), end: Math.max(sel.a, sel.b), color })
      setSel(null)
      setError(null)
      onChanged()
      if (withNote) onOpen(created)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const first = sel && data ? lineBoxes(data.words, sel.a, sel.b)[0] : undefined

  return (
    <div className="space-y-2">
      <div
        className={cn('relative', fit ? 'h-[calc(100dvh-4rem)]' : 'w-full max-w-2xl')}
        // Once the page size is known, the box takes the page's shape at the largest size that fits both ways.
        style={
          fit && data
            ? { height: `min(calc(100dvh - 4rem), calc((100vw - 7rem) * ${data.h / data.w}))`, aspectRatio: `${data.w} / ${data.h}` }
            : undefined
        }
      >
        <img
          src={pageImageUrl(bookId, page, fit ? 200 : undefined)}
          alt={`Page ${page} of ${title}`}
          draggable={false}
          className={cn('block rounded-lg bg-white', fit ? 'h-full w-auto' : 'w-full')}
        />
        {data ? (
          <div
            ref={layer}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onDoubleClick={(e) => {
              const i = wordAt(e)
              if (i !== null) setSel({ a: i, b: i, done: true })
            }}
            className="absolute inset-0 touch-manipulation select-none"
          >
            {data.highlights.flatMap((h) =>
              h.rects.map((r, k) => (
                <div
                  // A highlight's line boxes never change order; id + line is stable.
                  // eslint-disable-next-line react/no-array-index-key
                  key={`${h.id}-${k}`}
                  style={place(data, r)}
                  className={cn(
                    'pointer-events-none absolute rounded-[2px] mix-blend-multiply',
                    paperClass[h.color],
                    h.note && 'border-b-2 border-dotted border-black/50',
                  )}
                />
              )),
            )}
            {sel
              ? lineBoxes(data.words, sel.a, sel.b).map((r) => (
                  <div key={`s${r[0]}-${r[1]}`} style={place(data, r)} className="pointer-events-none absolute rounded-[2px] bg-blue-500/30" />
                ))
              : null}
            {data.words.map((w, i) => (
              <span
                // Word order on a page is fixed, so the index is the word's identity.
                // eslint-disable-next-line react/no-array-index-key
                key={i}
                data-word={i}
                style={place(data, [w[0], w[1], w[2], w[3]])}
                className={cn('absolute', highlightOf.has(i) ? 'cursor-pointer' : 'cursor-text')}
              />
            ))}
            {sel?.done && first ? (
              <HighlightToolbar
                absolute
                x={`${((first[0] + first[2]) / 2 / data.w) * 100}%`}
                y={`${(first[1] / data.h) * 100}%`}
                onPick={(color, withNote) => void save(color, withNote)}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
