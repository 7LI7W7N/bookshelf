import { Badge } from '@/components/ui/badge'
import { coverUrl, type Passage } from '@/lib/api'
import { cn } from '@/lib/utils'

/** Whole cover, never cropped: a fixed book-shaped box keeps cards uniform and the image fits inside it, sitting on
 * the bottom edge. Absolute positioning makes max-h/max-w resolve against the box, so tall covers cannot grow it. */
export function Cover({ bookId, title, className }: { bookId: number; title: string; className?: string }) {
  return (
    <div className={cn('relative aspect-[2/3]', className)}>
      <img
        src={coverUrl(bookId)}
        alt={`Cover of ${title}`}
        loading="lazy"
        decoding="async"
        className="absolute inset-x-0 bottom-0 mx-auto max-h-full max-w-full rounded-md bg-muted shadow-md shadow-black/30"
      />
    </div>
  )
}

export function Progress({ page, pages }: { page: number; pages: number }) {
  const pct = Math.min(100, Math.round((page / pages) * 100))
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
      <div
        className="h-1 flex-1 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={pages}
        aria-valuenow={page}
        aria-label="Reading progress"
      >
        <div className="h-full origin-left rounded-full bg-primary" style={{ transform: `scaleX(${pct / 100})` }} />
      </div>
      <span>{pct}%</span>
    </div>
  )
}

export function PageRef({ p }: { p: Pick<Passage, 'page' | 'label' | 'ocr'> }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
      p. {p.page}
      {p.label && p.label !== String(p.page) ? <span>(printed {p.label})</span> : null}
      {p.ocr ? (
        <Badge variant="outline" title="Scanned page: words may be misread. Check the original page.">
          OCR
        </Badge>
      ) : null}
    </span>
  )
}

/** Book text keeps its paragraph and verse line breaks. */
export function Prose({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn('space-y-4 font-serif text-[1.075rem] leading-relaxed text-pretty', className)}>
      {text.split(/\n{2,}/).map((para, i) => (
        // Paragraph order is the identity here; text can repeat.
        // eslint-disable-next-line react/no-array-index-key
        <p key={i} className="whitespace-pre-line">
          {para}
        </p>
      ))}
    </div>
  )
}

export function ErrorNote({ error }: { error: Error }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {error.message}
    </p>
  )
}
