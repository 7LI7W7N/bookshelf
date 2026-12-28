import { NotebookPen, Trash2 } from 'lucide-react'
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { ErrorNote } from '@/components/library'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { api, type Annotation, type Color } from '@/lib/api'
import { href } from '@/lib/route'
import { cn } from '@/lib/utils'

// `mark` tints text on the dark Text view; `paper` multiplies onto the white page image like a real highlighter.
export const COLORS: { value: Color; label: string; mark: string; paper: string; swatch: string }[] = [
  { value: 'yellow', label: 'Yellow', mark: 'bg-yellow-300/35', paper: 'bg-yellow-300/70', swatch: 'bg-yellow-300' },
  { value: 'green', label: 'Green', mark: 'bg-emerald-400/30', paper: 'bg-emerald-300/60', swatch: 'bg-emerald-400' },
  { value: 'blue', label: 'Blue', mark: 'bg-sky-400/30', paper: 'bg-sky-300/60', swatch: 'bg-sky-400' },
  { value: 'pink', label: 'Pink', mark: 'bg-pink-400/30', paper: 'bg-pink-300/60', swatch: 'bg-pink-400' },
]
const markClass = Object.fromEntries(COLORS.map((c) => [c.value, c.mark])) as Record<Color, string>
export const paperClass = Object.fromEntries(COLORS.map((c) => [c.value, c.paper])) as Record<Color, string>
const swatchClass = Object.fromEntries(COLORS.map((c) => [c.value, c.swatch])) as Record<Color, string>

/** Floating color picker above a selection: viewport pixels (fixed), or a position inside a relative container
 * such as the page image (absolute, CSS lengths) so it scrolls with the page. */
export function HighlightToolbar({
  x,
  y,
  absolute = false,
  onPick,
}: {
  x: number | string
  y: number | string
  absolute?: boolean
  onPick: (color: Color, withNote: boolean) => void
}) {
  return (
    <div
      role="toolbar"
      aria-label="Highlight selection"
      style={{ left: x, top: typeof y === 'number' ? Math.max(8, y - 48) : `calc(${y} - 48px)` }}
      className={cn(
        absolute ? 'absolute' : 'fixed',
        'z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-popover px-2 py-1.5 shadow-lg',
      )}
      onMouseDown={(e) => e.preventDefault()} // keep the selection while clicking
      onPointerDown={(e) => e.stopPropagation()}
    >
      {COLORS.map((c) => (
        <button
          key={c.value}
          type="button"
          aria-label={`Highlight ${c.label.toLowerCase()}`}
          onClick={() => onPick(c.value, false)}
          className={cn('size-6 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring', c.swatch)}
        />
      ))}
      <button
        type="button"
        onClick={() => onPick('yellow', true)}
        className="ml-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs hover:bg-muted"
      >
        <NotebookPen className="size-3.5" aria-hidden /> Note
      </button>
    </div>
  )
}

export function ColorPicker({ value, onChange, label = 'Highlight color' }: { value: Color; onChange: (c: Color) => void; label?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-1.5">
      {COLORS.map((c) => (
        <button
          key={c.value}
          type="button"
          role="radio"
          aria-checked={value === c.value}
          aria-label={c.label}
          onClick={() => onChange(c.value)}
          className={cn(
            'size-6 rounded-full outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring',
            c.swatch,
            value === c.value && 'ring-2 ring-foreground',
          )}
        />
      ))}
    </div>
  )
}

export function ColorDot({ color }: { color: Color }) {
  return <span aria-hidden className={cn('inline-block size-2.5 shrink-0 rounded-full', swatchClass[color])} />
}

/** Where each highlight sits in `text`: its quote, preferring the occurrence preceded by its saved prefix. */
function ranges(text: string, notes: Annotation[]) {
  const found: { start: number; end: number; note: Annotation }[] = []
  for (const note of notes) {
    if (!note.quote) continue
    let best = -1
    for (let i = text.indexOf(note.quote); i >= 0; i = text.indexOf(note.quote, i + 1)) {
      if (best < 0) best = i
      if (note.prefix && text.slice(0, i).endsWith(note.prefix)) {
        best = i
        break
      }
    }
    if (best >= 0) found.push({ start: best, end: best + note.quote.length, note })
  }
  found.sort((a, b) => a.start - b.start)
  // ponytail: overlapping highlights keep the first; splitting overlaps into layered marks is not worth it yet.
  return found.filter((r, i) => i === 0 || r.start >= (found[i - 1]?.end ?? 0))
}

/** Passage text with its highlights marked; marks open the note editor. Text is rendered unchanged so selection
 * offsets map straight back to the stored passage. */
export function HighlightedText({ text, notes, onOpen }: { text: string; notes: Annotation[]; onOpen: (a: Annotation) => void }) {
  const out: ReactNode[] = []
  let at = 0
  for (const r of ranges(text, notes)) {
    if (r.start > at) out.push(text.slice(at, r.start))
    const open = () => onOpen(r.note)
    out.push(
      <mark
        key={r.note.id}
        role="button"
        tabIndex={0}
        title={r.note.note ?? 'Highlight: click to add a note'}
        onClick={open}
        onKeyDown={(e: KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open())}
        className={cn(
          'cursor-pointer rounded-sm text-inherit outline-none focus-visible:ring-2 focus-visible:ring-ring',
          markClass[r.note.color],
          r.note.note && 'underline decoration-dotted decoration-foreground/50 underline-offset-4',
        )}
      >
        {text.slice(r.start, r.end)}
      </mark>,
    )
    at = r.end
  }
  out.push(text.slice(at))
  return <>{out}</>
}

export function AnnotationEditor({
  annotation,
  onClose,
  onChanged,
}: {
  annotation: Annotation | null
  onClose: () => void
  onChanged: () => void
}) {
  return (
    <Dialog open={annotation !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
        {annotation ? <EditorBody key={annotation.id} annotation={annotation} onClose={onClose} onChanged={onChanged} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function EditorBody({ annotation, onClose, onChanged }: { annotation: Annotation; onClose: () => void; onChanged: () => void }) {
  const [note, setNote] = useState(annotation.note ?? '')
  const [color, setColor] = useState(annotation.color)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error | null>(null)

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
      onChanged()
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <DialogTitle>{annotation.quote ? 'Highlight' : 'Note'}</DialogTitle>
      <DialogDescription>
        {annotation.bookId ? (
          <a
            href={href({ view: 'reader', bookId: annotation.bookId, page: annotation.page ?? 1 })}
            onClick={onClose}
            className="underline-offset-4 hover:underline"
          >
            {annotation.title}
            {annotation.page ? `, p. ${annotation.page}` : ', whole book'}
          </a>
        ) : (
          annotation.title
        )}
      </DialogDescription>
      {annotation.quote ? (
        <blockquote className="border-l-2 border-border pl-3 font-serif whitespace-pre-line text-muted-foreground">{annotation.quote}</blockquote>
      ) : null}
      <label className="space-y-1 text-xs text-muted-foreground">
        <span>Your note</span>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={5}
          className="w-full rounded-lg border border-input bg-transparent p-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          placeholder={annotation.quote ? 'Why does this matter to you?' : ''}
        />
      </label>
      {annotation.quote ? <ColorPicker value={color} onChange={setColor} /> : null}
      {error ? <ErrorNote error={error} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy} onClick={() => void run(() => api.updateAnnotation(annotation.id, { note, color }))}>
          Save
        </Button>
        {confirming ? (
          <>
            <span className="text-xs text-muted-foreground">Delete this {annotation.quote ? 'highlight' : 'note'}?</span>
            <Button variant="destructive" disabled={busy} onClick={() => void run(() => api.deleteAnnotation(annotation.id))}>
              Delete
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </>
        ) : (
          <Button variant="ghost" onClick={() => setConfirming(true)}>
            <Trash2 /> Delete
          </Button>
        )}
      </div>
    </>
  )
}
