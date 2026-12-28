import { useState, type FormEvent } from 'react'
import { ColorDot } from '@/components/annotations'
import { ErrorNote } from '@/components/library'
import { Button } from '@/components/ui/button'
import { api, type Annotation } from '@/lib/api'
import { href } from '@/lib/route'

export function PageNotes({
  bookId,
  page,
  annotations,
  onChanged,
  onOpen,
}: {
  bookId: number
  page: number
  annotations: Annotation[]
  onChanged: () => void
  onOpen: (a: Annotation) => void
}) {
  const [note, setNote] = useState('')
  const [wholeBook, setWholeBook] = useState(false)
  const [error, setError] = useState<Error | null>(null)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!note.trim()) return
    try {
      await api.addAnnotation({ bookId, page: wholeBook ? null : page, note: note.trim(), color: 'yellow' })
      setNote('')
      setError(null)
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)))
    }
  }

  return (
    <section aria-labelledby="page-notes-heading" className="space-y-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="page-notes-heading" className="text-sm font-medium">
          Notes on this page
        </h2>
        <a href={href({ view: 'notes', book: bookId })} className="text-xs text-muted-foreground underline-offset-4 hover:underline">
          All for this book
        </a>
      </div>
      {annotations.length ? (
        <ul className="space-y-1.5">
          {annotations.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => onOpen(a)}
                className="flex w-full items-start gap-2 rounded-lg p-1.5 text-left text-xs hover:bg-muted"
              >
                <span className="mt-1">
                  <ColorDot color={a.color} />
                </span>
                <span className="min-w-0">
                  {a.quote ? <span className="line-clamp-2 font-serif text-muted-foreground">“{a.quote}”</span> : null}
                  {a.note ? <span className="line-clamp-2 text-foreground">{a.note}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">Select words on the page to highlight them.</p>
      )}
      <form onSubmit={save} className="space-y-2">
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          placeholder="Write a note…"
          aria-label="New note"
          className="w-full rounded-lg border border-input bg-transparent p-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <input type="checkbox" checked={wholeBook} onChange={(e) => setWholeBook(e.target.checked)} />
            About the whole book
          </label>
          <Button type="submit" size="sm" variant="secondary" disabled={!note.trim()}>
            Save note
          </Button>
        </div>
      </form>
      {error ? <ErrorNote error={error} /> : null}
    </section>
  )
}
