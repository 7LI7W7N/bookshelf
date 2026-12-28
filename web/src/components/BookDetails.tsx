import { LoaderCircle, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { ErrorNote } from '@/components/library'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAsync } from '@/hooks/use-async'
import { useJobs } from '@/hooks/use-jobs'
import { api, coverUrl } from '@/lib/api'
import { navigate } from '@/lib/route'

export function BookDetails({
  book,
  page,
  onSaved,
}: {
  book: { id: number; title: string; author: string | null; category: string | null }
  page: number
  onSaved: () => void
}) {
  const [coverVersion, setCoverVersion] = useState(0)
  const [coverBusy, setCoverBusy] = useState(false)
  const [title, setTitle] = useState(book.title)
  const [author, setAuthor] = useState(book.author ?? '')
  const [category, setCategory] = useState(book.category ?? '')
  const books = useAsync(api.books, 'books')
  const categories = [...new Set((books.data ?? []).flatMap((b) => (b.category ? [b.category] : [])))].sort()
  const [saved, setSaved] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [removing, setRemoving] = useState<number | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const { track } = useJobs((job) => {
    if (job.id !== removing) return
    if (job.state === 'done') navigate({ view: 'library' })
    else setError(new Error(job.detail || 'Could not remove the book.'))
    setRemoving(null)
  })
  const changed =
    title.trim() !== book.title || (author.trim() || null) !== book.author || (category.trim() || null) !== book.category

  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await api.updateBook(book.id, { title: title.trim(), author: author.trim() || null, category: category.trim() || null })
      setSaved(true)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)))
    }
  }

  const remove = async () => {
    setConfirm(false)
    try {
      const job = await api.removeBook(book.id)
      setRemoving(job.id)
      track(job)
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)))
    }
  }

  const changeCover = async (run: () => Promise<unknown>) => {
    setCoverBusy(true)
    setError(null)
    try {
      await run()
      setCoverVersion((v) => v + 1)
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)))
    } finally {
      setCoverBusy(false)
    }
  }

  return (
    <section aria-labelledby="details-heading" className="space-y-3 rounded-2xl border border-border bg-card p-4">
      <h2 id="details-heading" className="text-sm font-medium">
        Book details
      </h2>
      <div className="flex gap-3">
        <img
          src={`${coverUrl(book.id)}?v=${coverVersion}`}
          alt={`Cover of ${book.title}`}
          className="h-24 w-16 shrink-0 rounded bg-muted object-contain"
        />
        <div className="flex flex-col items-start gap-1">
          <Button
            size="xs"
            variant="outline"
            disabled={coverBusy}
            onClick={() => void changeCover(() => api.fetchCover(book.id))}
          >
            Find HD cover online
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={coverBusy}
            onClick={() => void changeCover(() => api.setCover(book.id, { page }))}
          >
            Use this page as cover
          </Button>
          <label className="inline-flex h-6 cursor-pointer items-center rounded-md border border-border px-2 text-xs hover:bg-muted focus-within:ring-2 focus-within:ring-ring">
            Upload cover image
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              disabled={coverBusy}
              onChange={(e) => {
                const image = e.target.files?.[0]
                e.target.value = ''
                if (image) void changeCover(() => api.setCover(book.id, { image }))
              }}
            />
          </label>
          <Button size="xs" variant="ghost" disabled={coverBusy} onClick={() => void changeCover(() => api.resetCover(book.id))}>
            Reset cover
          </Button>
        </div>
      </div>
      <form onSubmit={save} className="space-y-2">
        <label className="block space-y-1 text-xs text-muted-foreground">
          <span>Title</span>
          <Input
            value={title}
            onChange={(e) => {
              setTitle(e.target.value)
              setSaved(false)
            }}
            required
          />
        </label>
        <label className="block space-y-1 text-xs text-muted-foreground">
          <span>Author</span>
          <Input
            value={author}
            onChange={(e) => {
              setAuthor(e.target.value)
              setSaved(false)
            }}
          />
        </label>
        <label className="block space-y-1 text-xs text-muted-foreground">
          <span>Category</span>
          <Input
            value={category}
            list="book-categories"
            onChange={(e) => {
              setCategory(e.target.value)
              setSaved(false)
            }}
          />
          <datalist id="book-categories">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" variant="secondary" disabled={!changed || !title.trim()}>
            Save
          </Button>
          {saved && !changed ? (
            <span role="status" className="text-xs text-muted-foreground">
              Saved
            </span>
          ) : null}
        </div>
      </form>

      <Button variant="destructive" size="sm" onClick={() => setConfirm(true)} disabled={removing !== null}>
        {removing !== null ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Trash2 />}
        {removing !== null ? 'Removing…' : 'Remove from library'}
      </Button>
      {error ? <ErrorNote error={error} /> : null}

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove “{book.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Its text, saved figures and reading progress leave the library, and chat can no longer quote it. Your highlights
              and notes are kept and come back if you add the book back. The file stays in your books folder; add it back any
              time from Library → Add books.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void remove()}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
