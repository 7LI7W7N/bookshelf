import { Download } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { AnnotationEditor, ColorDot, ColorPicker, COLORS } from '@/components/annotations'
import { ErrorNote } from '@/components/library'
import SpotlightCard from '@/components/SpotlightCard'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { useAsync } from '@/hooks/use-async'
import { ApiError, api, exportUrl, type Annotation, type Book, type Candidate, type Color } from '@/lib/api'
import { href, navigate } from '@/lib/route'
import { cn } from '@/lib/utils'

function BookSelect({ books, value, onChange, label, all }: {
  books: Book[]
  value: number | undefined
  onChange: (id: number | undefined) => void
  label: string
  all?: string
}) {
  const groups = Object.entries(Object.groupBy(books, (b) => b.category ?? 'Uncategorized')).sort(([a], [b]) => a.localeCompare(b))
  return (
    <select
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : undefined)}
      aria-label={label}
      className="h-8 max-w-64 rounded-lg border border-input bg-transparent px-2 text-sm"
    >
      <option value="">{all ?? 'Choose a book'}</option>
      {groups.map(([category, list]) => (
        <optgroup key={category} label={category}>
          {list?.map((b) => (
            <option key={b.id} value={b.id}>
              {b.title}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
}

/** Highlights typed from a paper book (or any book): the words are found in the PDF so the page is exact. */
function Capture({ books, onSaved }: { books: Book[]; onSaved: () => void }) {
  const [book, setBook] = useState<number | undefined>()
  const [phrase, setPhrase] = useState('')
  const [note, setNote] = useState('')
  const [color, setColor] = useState<Color>('yellow')
  const [status, setStatus] = useState<{ ok: boolean; text: string; candidates?: Candidate[] } | null>(null)
  const [busy, setBusy] = useState(false)

  const done = (text: string) => {
    setPhrase('')
    setNote('')
    setStatus({ ok: true, text })
    onSaved()
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!book || (!phrase.trim() && !note.trim())) return
    setBusy(true)
    try {
      if (phrase.trim()) {
        const a = await api.capture({ bookId: book, phrase: phrase.trim(), note: note.trim() || undefined, color })
        done(`Highlighted on p. ${a.page}.`)
      } else {
        await api.addAnnotation({ bookId: book, page: null, note: note.trim(), color })
        done('Note saved for the whole book.')
      }
    } catch (err) {
      setStatus({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
        candidates: err instanceof ApiError ? err.candidates : [],
      })
    } finally {
      setBusy(false)
    }
  }

  const saveOn = async (page: number) => {
    if (!book) return
    setBusy(true)
    try {
      await api.addAnnotation({ bookId: book, page, quote: phrase.trim(), note: note.trim() || undefined, color })
      done(`Saved on p. ${page}.`)
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SpotlightCard className="space-y-3 border-border bg-card p-5" spotlightColor="rgba(255, 220, 180, 0.08)">
      <h2 className="font-medium">Add from a paper book</h2>
      <p className="text-sm text-muted-foreground">
        Type the words you underlined; they are found in your copy of the book so the page is exact. Leave them empty to write a
        note about the whole book.
      </p>
      <form onSubmit={submit} className="space-y-3">
        <BookSelect books={books} value={book} onChange={setBook} label="Book" />
        <textarea
          value={phrase}
          onChange={(e) => setPhrase(e.target.value)}
          rows={2}
          placeholder="The words from the page…"
          aria-label="Words from the book"
          className="w-full rounded-lg border border-input bg-transparent p-2 font-serif text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          placeholder="Your note (optional)"
          aria-label="Your note"
          className="w-full rounded-lg border border-input bg-transparent p-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <ColorPicker value={color} onChange={setColor} />
          <Button type="submit" disabled={busy || !book || (!phrase.trim() && !note.trim())}>
            Save
          </Button>
        </div>
      </form>
      {status ? (
        <div role="status" className={cn('space-y-2 text-sm', status.ok ? 'text-muted-foreground' : 'text-destructive')}>
          <p>{status.text}</p>
          {status.candidates?.map((c) => (
            <button
              key={c.page}
              type="button"
              disabled={busy}
              onClick={() => void saveOn(c.page)}
              className="block w-full rounded-lg border border-border p-2 text-left text-xs text-foreground hover:bg-muted"
            >
              <span className="font-medium tabular-nums">p. {c.page}</span>
              <span className="mt-1 line-clamp-2 block font-serif text-muted-foreground">{c.text}</span>
            </button>
          ))}
        </div>
      ) : null}
    </SpotlightCard>
  )
}

function NoteCard({ a, onOpen }: { a: Annotation; onOpen: () => void }) {
  return (
    <li className="flex gap-3 rounded-xl border border-border bg-card p-4">
      <span className="mt-1.5">
        <ColorDot color={a.color} />
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        {a.quote ? <blockquote className="font-serif leading-relaxed whitespace-pre-line">{a.quote}</blockquote> : null}
        {a.note ? <p className={cn('text-sm whitespace-pre-line', a.quote && 'text-muted-foreground')}>{a.note}</p> : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {a.bookId ? (
            <a href={href({ view: 'reader', bookId: a.bookId, page: a.page ?? 1 })} className="underline-offset-4 hover:underline">
              {a.title}
              {a.page ? `, p. ${a.page}` : ', whole book'}
            </a>
          ) : (
            <span>{a.title}</span>
          )}
          <span className="tabular-nums">{a.created.slice(0, 10)}</span>
          <button type="button" onClick={onOpen} className="underline-offset-4 hover:text-foreground hover:underline">
            Edit
          </button>
        </div>
      </div>
    </li>
  )
}

export function Notes({ book }: { book?: number }) {
  const books = useAsync(api.books, 'books')
  const [draft, setDraft] = useState('')
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const [color, setColor] = useState<Color | undefined>()
  const [editing, setEditing] = useState<Annotation | null>(null)
  const filter = { book, q: q || undefined, category: category || undefined, color }
  const notes = useAsync(() => api.annotations(filter), JSON.stringify(filter))
  const categories = [...new Set((books.data ?? []).flatMap((b) => (b.category ? [b.category] : [])))].sort()
  // Searching keeps best-first order; otherwise group by book, newest book activity first.
  const grouped = q ? null : Object.entries(Object.groupBy(notes.data ?? [], (a) => a.title))

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold">Highlights & notes</h1>
          <p className="mt-1 text-muted-foreground tabular-nums">{notes.data ? `${notes.data.length} saved` : ' '}</p>
        </div>
        <Button variant="outline" render={<a href={exportUrl(book)} download />}>
          <Download /> Export Markdown
        </Button>
      </header>

      <Capture books={books.data ?? []} onSaved={notes.reload} />

      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault()
          setQ(draft.trim())
        }}
        className="flex flex-wrap items-center gap-2"
      >
        <Input
          type="search"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Search your notes by meaning or words"
          aria-label="Search notes"
          className="min-w-64 flex-1"
        />
        <BookSelect
          books={books.data ?? []}
          value={book}
          onChange={(id) => navigate({ view: 'notes', book: id })}
          label="Book"
          all="All books"
        />
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          aria-label="Category"
          className="h-8 rounded-lg border border-input bg-transparent px-2 text-sm"
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <div role="group" aria-label="Color" className="flex gap-1">
          {COLORS.map((c) => (
            <button
              key={c.value}
              type="button"
              aria-pressed={color === c.value}
              aria-label={`Only ${c.label.toLowerCase()}`}
              onClick={() => setColor(color === c.value ? undefined : c.value)}
              className={cn('size-6 rounded-full opacity-50', c.swatch, color === c.value && 'opacity-100 ring-2 ring-foreground')}
            />
          ))}
        </div>
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>

      {notes.error ? <ErrorNote error={notes.error} /> : null}
      {notes.error && !notes.data ? null : !notes.data ? (
        <div className="space-y-3">
          {['a', 'b', 'c'].map((k) => (
            <Skeleton key={k} className="h-24 w-full rounded-xl" />
          ))}
        </div>
      ) : notes.data.length === 0 ? (
        <p className="text-muted-foreground">
          {q || category || color || book
            ? 'Nothing matches these filters.'
            : 'No highlights yet. Open a book, switch to Text, and select a passage, or add one from a paper book above.'}
        </p>
      ) : grouped ? (
        grouped.map(([title, list]) => (
          <section key={title} aria-label={title} className="space-y-3">
            <h2 className="text-lg font-semibold">{title}</h2>
            <ul className="space-y-3">
              {list?.map((a) => <NoteCard key={a.id} a={a} onOpen={() => setEditing(a)} />)}
            </ul>
          </section>
        ))
      ) : (
        <ul className="space-y-3">
          {notes.data.map((a) => (
            <NoteCard key={a.id} a={a} onOpen={() => setEditing(a)} />
          ))}
        </ul>
      )}

      <AnnotationEditor annotation={editing} onClose={() => setEditing(null)} onChanged={notes.reload} />
    </div>
  )
}
