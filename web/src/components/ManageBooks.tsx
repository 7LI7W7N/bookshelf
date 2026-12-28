import { CheckCircle2, CircleAlert, FolderSearch, LoaderCircle, Plus, Upload } from 'lucide-react'
import { useState, type DragEvent, type FormEvent } from 'react'
import { ErrorNote } from '@/components/library'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useAsync } from '@/hooks/use-async'
import { useJobs } from '@/hooks/use-jobs'
import { api, type Job } from '@/lib/api'
import { href } from '@/lib/route'
import { cn } from '@/lib/utils'

const isBook = (f: File) => /\.(pdf|epub|mobi)$/i.test(f.name)

export function JobList({ jobs }: { jobs: Job[] }) {
  if (jobs.length === 0) return null
  return (
    <ul className="space-y-2" aria-label="Recent library changes">
      {jobs.slice(0, 6).map((job) => (
        <li key={job.id} className="rounded-lg border border-border p-3 text-sm">
          <div className="flex items-center gap-2">
            {job.state === 'done' ? (
              <CheckCircle2 className="size-4 shrink-0 text-emerald-400" aria-hidden />
            ) : job.state === 'error' ? (
              <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
            ) : (
              <LoaderCircle className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate font-medium">
              {job.kind === 'remove' ? 'Remove ' : job.kind === 'scan' ? '' : 'Add '}
              {job.label}
            </span>
            <span className="text-xs text-muted-foreground">{job.state === 'queued' ? 'waiting' : job.state === 'running' ? 'working' : job.state}</span>
          </div>
          {job.detail ? (
            <p className={cn('mt-1 truncate text-xs', job.state === 'error' ? 'text-destructive' : 'text-muted-foreground')}>{job.detail}</p>
          ) : null}
          {job.state === 'done' && job.kind !== 'remove' ? (
            job.results.length === 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">No new books found.</p>
            ) : (
              <ul className="mt-2 space-y-1 text-xs">
                {job.results.map((r) => (
                  <li key={r.path} className="flex gap-2">
                    {r.status === 'added' && r.bookId ? (
                      <a href={href({ view: 'reader', bookId: r.bookId, page: 1 })} className="text-emerald-400 underline-offset-4 hover:underline">
                        Added {r.path.split(/[\\/]/).pop()}
                      </a>
                    ) : (
                      <span className="text-amber-400">Skipped {r.path.split(/[\\/]/).pop()}</span>
                    )}
                    <span className="text-muted-foreground">· {r.message}</span>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </li>
      ))}
    </ul>
  )
}

function Removed({ refreshKey, onRestore }: { refreshKey: number; onRestore: (job: Job) => void }) {
  const { data } = useAsync(api.ignored, `ignored-${refreshKey}`)
  const [error, setError] = useState<Error | null>(null)
  if (!data || data.length === 0) return null
  return (
    <section aria-labelledby="removed-heading" className="space-y-2">
      <h3 id="removed-heading" className="text-sm font-medium">
        Not in the library
      </h3>
      <p className="text-xs text-muted-foreground">Files in your books folder that scans skip: books you removed, duplicates, and unreadable files.</p>
      {error ? <ErrorNote error={error} /> : null}
      <ul className="max-h-48 space-y-1 overflow-y-auto text-xs">
        {data.map((r) => (
          <li key={r.path} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-foreground">{r.title}</span>
              <span className="block truncate text-muted-foreground">{r.exists ? r.reason : 'file no longer on disk'}</span>
            </span>
            {r.reason === 'removed' && r.exists ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => api.restore(r.path).then(onRestore, (e: Error) => setError(e))}
              >
                Add back
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function AddBooks({ onChanged }: { onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [title, setTitle] = useState('')
  const [author, setAuthor] = useState('')
  const [category, setCategory] = useState('')
  const books = useAsync(api.books, 'books')
  const categories = [...new Set((books.data ?? []).flatMap((b) => (b.category ? [b.category] : [])))].sort()
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [refresh, setRefresh] = useState(0)
  const { jobs, active, track } = useJobs(() => {
    onChanged()
    setRefresh((n) => n + 1)
  })

  const pick = (list: FileList | null) => {
    const picked = [...(list ?? [])]
    const books = picked.filter(isBook)
    setError(books.length < picked.length ? new Error('Only PDF, EPUB and MOBI files can be added; others were left out.') : null)
    setFiles(books)
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    pick(e.dataTransfer.files)
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (files.length === 0) return
    try {
      track(await api.upload(files, { title: files.length === 1 ? title : '', author: files.length === 1 ? author : '', category }))
      setFiles([])
      setTitle('')
      setAuthor('')
      setCategory('')
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)))
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus /> Add books
        {active ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-label="Working" /> : null}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
          <DialogTitle>Add books</DialogTitle>
          <DialogDescription>
            Upload PDF, EPUB or MOBI books you own. They are copied into your books folder, read (scanned pages are OCR'd), and indexed for
            search and chat. Large scanned books take a few minutes; you can close this window meanwhile.
          </DialogDescription>

          <form onSubmit={submit} className="space-y-3">
            <label
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={cn(
                'flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground transition-colors focus-within:ring-2 focus-within:ring-ring',
                dragging && 'border-primary bg-muted',
              )}
            >
              <Upload className="size-5" aria-hidden />
              {files.length ? (
                <span className="text-foreground">{files.map((f) => f.name).join(', ')}</span>
              ) : (
                <span>Drop PDF, EPUB or MOBI files here, or click to choose</span>
              )}
              <input type="file" accept=".pdf,.epub,.mobi" multiple className="sr-only" onChange={(e) => pick(e.target.files)} />
            </label>
            {files.length === 1 ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" aria-label="Title" />
                <Input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Author (optional)" aria-label="Author" />
              </div>
            ) : null}
            {files.length ? (
              <>
                <Input
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  list="upload-categories"
                  placeholder="Category (blank = picked automatically)"
                  aria-label="Category"
                />
                <datalist id="upload-categories">
                  {categories.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </>
            ) : null}
            {error ? <ErrorNote error={error} /> : null}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={files.length === 0}>
                Add {files.length > 1 ? `${files.length} books` : 'book'}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => api.scan().then(track, (e: Error) => setError(e))}
                title="Index books you saved straight into your books folder"
              >
                <FolderSearch /> Scan books folder
              </Button>
            </div>
          </form>

          <JobList jobs={jobs} />
          <Removed refreshKey={refresh} onRestore={track} />
        </DialogContent>
      </Dialog>
    </>
  )
}
