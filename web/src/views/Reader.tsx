import { ArrowLeft, ChevronLeft, ChevronRight, Maximize2, MessageCircle, Minimize2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { AnnotationEditor } from '@/components/annotations'
import { BookDetails } from '@/components/BookDetails'
import { FigureDialog, type FigureRef } from '@/components/FigureDialog'
import { HighlightableText } from '@/components/HighlightableText'
import { ErrorNote, PageRef } from '@/components/library'
import { OriginalPage } from '@/components/OriginalPage'
import { PageNotes } from '@/components/PageNotes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { SpeedReader } from '@/components/SpeedReader'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useAsync } from '@/hooks/use-async'
import { ApiError, api, figureUrl, pageImageUrl, type Annotation, type Candidate, type Medium } from '@/lib/api'
import { askLibrary } from '@/lib/ask'
import { href, navigate } from '@/lib/route'

const MEDIUMS: Medium[] = ['paper', 'pdf', 'kindle']

type Mode = 'original' | 'text' | 'speed'

function LogProgress({ bookId, page }: { bookId: number; page: number }) {
  const [medium, setMedium] = useState<Medium>('paper')
  const [phrase, setPhrase] = useState('')
  const [status, setStatus] = useState<{ ok: boolean; text: string; candidates?: Candidate[] } | null>(null)
  const [busy, setBusy] = useState(false)

  const log = async (body: { page?: number; phrase?: string }) => {
    setBusy(true)
    try {
      const logged = await api.logProgress({ bookId, medium, ...body })
      setStatus({ ok: true, text: logged.message })
      setPhrase('')
      if (logged.page !== page) navigate({ view: 'reader', bookId, page: logged.page })
    } catch (e) {
      setStatus({
        ok: false,
        text: e instanceof ApiError ? e.message : 'Could not log progress.',
        candidates: e instanceof ApiError ? e.candidates : [],
      })
    } finally {
      setBusy(false)
    }
  }

  const submitPhrase = (e: FormEvent) => {
    e.preventDefault()
    if (phrase.trim().length >= 3) void log({ phrase: phrase.trim() })
  }

  return (
    <section aria-labelledby="log-heading" className="space-y-3 rounded-2xl border border-border bg-card p-4">
      <h2 id="log-heading" className="text-sm font-medium">
        Where are you?
      </h2>
      <ToggleGroup
        value={[medium]}
        onValueChange={(v: string[]) => v[0] && setMedium(v[0] as Medium)}
        aria-label="Reading on"
        size="sm"
        variant="outline"
      >
        {MEDIUMS.map((m) => (
          <ToggleGroupItem key={m} value={m} className="capitalize">
            {m}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Button size="sm" disabled={busy} onClick={() => void log({ page })}>
        I'm on this page
      </Button>
      <form onSubmit={submitPhrase} className="space-y-2">
        <label htmlFor="phrase" className="block text-xs text-muted-foreground">
          Reading another edition? Type a few words from your page.
        </label>
        <div className="flex gap-2">
          <Input id="phrase" value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder="a few words…" />
          <Button type="submit" size="sm" variant="secondary" disabled={busy || phrase.trim().length < 3}>
            Find
          </Button>
        </div>
      </form>
      {status ? (
        <div role="status" className={status.ok ? 'text-xs text-muted-foreground' : 'space-y-2 text-xs text-destructive'}>
          <p>{status.text}</p>
          {status.candidates?.map((c) => (
            <button
              key={c.page}
              type="button"
              disabled={busy}
              onClick={() => void log({ page: c.page })}
              className="block w-full rounded-lg border border-border p-2 text-left text-foreground hover:bg-muted"
            >
              <span className="font-medium tabular-nums">
                p. {c.page}
                {c.label && c.label !== String(c.page) ? ` (printed ${c.label})` : ''}
              </span>
              <span className="mt-1 line-clamp-2 block font-serif text-muted-foreground">{c.text}</span>
            </button>
          ))}
        </div>
      ) : null}
    </section>
  )
}

export function Reader({ bookId, page }: { bookId: number; page: number }) {
  const { data, error, loading, reload } = useAsync(() => api.page(bookId, page), `${bookId}/${page}`)
  const [mode, setMode] = useState<Mode>('original') // the real page first; Text for search/OCR
  const [speedPlaying, setSpeedPlaying] = useState(false)
  const [speedPos, setSpeedPos] = useState({ at: '', word: 0 }) // the word reached, for the page it belongs to
  const [figure, setFigure] = useState<FigureRef | null>(null)
  const [editing, setEditing] = useState<Annotation | null>(null)
  const [jump, setJump] = useState('')
  const [full, setFull] = useState(false)
  const pages = data?.book.pages ?? page
  const go = (p: number) => navigate({ view: 'reader', bookId, page: Math.min(Math.max(1, p), pages) })

  // ← previous page, → next page, F full screen, Esc leaves it; not while typing or when a control used the key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [role="dialog"]')) return
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault()
        go(page + (e.key === 'ArrowRight' ? 1 : -1))
      } else if (e.key === 'f' || e.key === 'F') {
        setFull((f) => !f)
      } else if (e.key === 'Escape' && full && !document.querySelector('[role="dialog"], [aria-label="Highlight selection"]')) {
        setFull(false) // in native full screen the browser handles Esc and the fullscreenchange listener below runs
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Full screen: the browser's full screen when available (falls back to an in-page overlay, e.g. iPhone Safari).
  // The whole document goes full screen, not just the page, so note and figure dialogs still show on top.
  useEffect(() => {
    if (!full) return
    document.documentElement.requestFullscreen?.().catch(() => undefined)
    const overflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
    const onChange = () => !document.fullscreenElement && setFull(false)
    document.addEventListener('fullscreenchange', onChange)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      document.documentElement.style.overflow = overflow
      if (document.fullscreenElement) void document.exitFullscreen()
    }
  }, [full])

  // Next page's image starts loading now, so → shows it straight away.
  useEffect(() => {
    if (mode === 'original' && page < pages) new Image().src = pageImageUrl(bookId, page + 1, full ? 200 : undefined)
  }, [mode, bookId, page, pages, full])

  const onJump = (e: FormEvent) => {
    e.preventDefault()
    if (Number(jump) > 0) go(Number(jump))
    setJump('')
  }

  const text = data?.passages.map((p) => p.text).join('\n\n') ?? ''
  const ocr = data?.passages.some((p) => p.ocr) ?? false
  // useAsync keeps the previous page's data while the next loads; speed reading must not replay it.
  const ready = data?.page === page && data.book.id === bookId

  const pickMode = (v: string[]) => {
    if (!v[0]) return
    setMode(v[0] as Mode)
    setSpeedPlaying(false)
  }
  const modes = (
    <ToggleGroup value={[mode]} onValueChange={pickMode} aria-label="Show" size="sm" variant="outline">
      <ToggleGroupItem value="original">Original page</ToggleGroupItem>
      <ToggleGroupItem value="text">Text</ToggleGroupItem>
      <ToggleGroupItem value="speed">Speed read</ToggleGroupItem>
    </ToggleGroup>
  )
  const speedProps = {
    text,
    index: speedPos.at === `${bookId}/${page}` ? speedPos.word : 0,
    onIndexChange: (word: number) => setSpeedPos({ at: `${bookId}/${page}`, word }),
    playing: speedPlaying,
    onPlayingChange: setSpeedPlaying,
    onEnd: () => (page < pages ? go(page + 1) : setSpeedPlaying(false)),
  }
  const speed = ready ? <SpeedReader {...speedProps} /> : <Skeleton className="h-64 w-full rounded-2xl" />
  const exitFull = (
    <Button variant="ghost" size="sm" onClick={() => setFull(false)} aria-keyshortcuts="Escape">
      <Minimize2 /> Exit <kbd className="rounded border border-neutral-700 px-1 text-xs">Esc</kbd>
    </Button>
  )

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_18rem]">
      <article className="min-w-0 space-y-6">
        <header className="space-y-3">
          <a href={href({ view: 'library' })} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-4" /> Library
          </a>
          <h1 className="text-2xl font-semibold text-balance">{data?.book.title ?? ' '}</h1>
          <div className="flex flex-wrap items-center gap-3">
            <PageRef p={{ page, label: data?.label ?? null, ocr }} />
            <span className="text-xs text-muted-foreground tabular-nums">of {pages}</span>
            {modes}
            <Button variant="outline" size="sm" onClick={() => setFull(true)} aria-keyshortcuts="F">
              <Maximize2 /> Full screen
            </Button>
          </div>
        </header>

        {error ? <ErrorNote error={error} /> : null}
        {full ? null : mode === 'speed' ? (
          speed
        ) : mode === 'original' ? (
          <figure className="space-y-2">
            <OriginalPage
              key={page}
              bookId={bookId}
              page={page}
              title={data?.book.title ?? 'the book'}
              annotations={data?.annotations ?? []}
              onChanged={reload}
              onOpen={setEditing}
            />
            <figcaption className="text-xs text-muted-foreground">
              <kbd className="rounded border border-border px-1">←</kbd> <kbd className="rounded border border-border px-1">→</kbd>{' '}
              turn pages · drag across words (or tap the first and last word) to highlight · click a highlight for its note
            </figcaption>
          </figure>
        ) : loading && !data ? (
          <div className="space-y-3">
            {['w-full', 'w-11/12', 'w-full', 'w-10/12', 'w-9/12'].map((w) => (
              <Skeleton key={w} className={`h-5 ${w}`} />
            ))}
          </div>
        ) : text ? (
          <HighlightableText
            bookId={bookId}
            page={page}
            passages={data?.passages ?? []}
            annotations={data?.annotations ?? []}
            onChanged={reload}
            onOpen={setEditing}
          />
        ) : (
          <p className="text-muted-foreground">
            No text on this page. It may be blank or a picture —{' '}
            <button type="button" className="underline underline-offset-4" onClick={() => setMode('original')}>
              view the original
            </button>
            .
          </p>
        )}

        {data && data.figures.length > 0 ? (
          <section aria-label="Figures on this page" className="flex flex-wrap gap-3">
            {data.figures.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFigure({ ...f, title: data.book.title, bookId, page })}
                className="w-40 overflow-hidden rounded-lg border border-border bg-white text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <img src={figureUrl(f.id)} alt={f.caption || 'Figure'} loading="lazy" className="h-28 w-full object-contain" />
                <span className="line-clamp-2 bg-card p-2 text-xs text-muted-foreground">{f.caption || 'Figure'}</span>
              </button>
            ))}
          </section>
        ) : null}

        <nav aria-label="Pages" className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => go(page - 1)} disabled={page <= 1}>
            <ChevronLeft /> Previous
          </Button>
          <Button variant="outline" onClick={() => go(page + 1)} disabled={page >= pages}>
            Next <ChevronRight />
          </Button>
          <form onSubmit={onJump} className="flex items-center gap-2">
            <Input
              value={jump}
              onChange={(e) => setJump(e.target.value.replace(/\D/g, ''))}
              inputMode="numeric"
              placeholder="Go to page"
              aria-label="Go to page"
              className="w-28"
            />
          </form>
          {text ? (
            <Button
              variant="ghost"
              onClick={() => askLibrary(`Explain page ${page} of ${data?.book.title}. Read it with read_page first.`)}
            >
              <MessageCircle /> Explain this page
            </Button>
          ) : null}
        </nav>
      </article>

      <aside className="space-y-4 lg:sticky lg:top-8 lg:max-h-[calc(100dvh-4rem)] lg:self-start lg:overflow-y-auto lg:pb-24">
        <LogProgress bookId={bookId} page={page} />
        <PageNotes bookId={bookId} page={page} annotations={data?.annotations ?? []} onChanged={reload} onOpen={setEditing} />
        {data ? (
          <BookDetails key={`${data.book.title}|${data.book.author}`} book={data.book} page={page} onSaved={reload} />
        ) : null}
      </aside>

      {full ? (
        <div role="region" aria-label="Full screen reader" className="fixed inset-0 z-40 flex flex-col bg-neutral-950 text-neutral-200">
          {mode === 'speed' ? (
            ready ? (
              <SpeedReader
                {...speedProps}
                immersive
                caption={`${data.book.title} · p. ${page} of ${pages}`}
                chrome={
                  <>
                    {modes}
                    {exitFull}
                  </>
                }
              />
            ) : null
          ) : (
          <>
          <div className="flex h-12 shrink-0 items-center gap-3 px-4 text-sm">
            <span className="truncate font-medium">{data?.book.title}</span>
            <span className="shrink-0 text-neutral-500 tabular-nums">
              p. {page} of {pages}
            </span>
            <span className="flex-1" />
            {modes}
            {exitFull}
          </div>
          <div className="relative flex min-h-0 flex-1 justify-center overflow-y-auto px-14 pb-4">
            {mode === 'original' ? (
              <OriginalPage
                key={page}
                bookId={bookId}
                page={page}
                title={data?.book.title ?? 'the book'}
                annotations={data?.annotations ?? []}
                onChanged={reload}
                onOpen={setEditing}
                fit
              />
            ) : (
              <div className="w-full max-w-[72ch] py-6 text-lg">
                {text ? (
                  <HighlightableText
                    bookId={bookId}
                    page={page}
                    passages={data?.passages ?? []}
                    annotations={data?.annotations ?? []}
                    onChanged={reload}
                    onOpen={setEditing}
                  />
                ) : (
                  <p className="text-neutral-500">No text on this page.</p>
                )}
              </div>
            )}
          </div>
          {/* Fixed so they stay put while long Text pages scroll. */}
          <Button
            variant="ghost"
            size="icon-lg"
            onClick={() => go(page - 1)}
            disabled={page <= 1}
            aria-label="Previous page"
            className="fixed top-1/2 left-2 -translate-y-1/2 text-neutral-400"
          >
            <ChevronLeft className="size-6" />
          </Button>
          <Button
            variant="ghost"
            size="icon-lg"
            onClick={() => go(page + 1)}
            disabled={page >= pages}
            aria-label="Next page"
            className="fixed top-1/2 right-2 -translate-y-1/2 text-neutral-400"
          >
            <ChevronRight className="size-6" />
          </Button>
          </>
          )}
        </div>
      ) : null}

      <FigureDialog figure={figure} onClose={() => setFigure(null)} />
      <AnnotationEditor annotation={editing} onClose={() => setEditing(null)} onChanged={reload} />
    </div>
  )
}
