import { useState } from 'react'
import { Cover, ErrorNote, Progress } from '@/components/library'
import { AddBooks } from '@/components/ManageBooks'
import SpotlightCard from '@/components/SpotlightCard'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { useAsync } from '@/hooks/use-async'
import { api, type Book } from '@/lib/api'
import { href } from '@/lib/route'
import { cn } from '@/lib/utils'

const GRID = 'grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4'

/** Every card is the same size: fixed cover box (whole cover, never cropped), two-line title, one-line author. */
function BookCard({ book }: { book: Book }) {
  return (
    <a
      href={href({ view: 'reader', bookId: book.id, page: book.progress?.page ?? 1 })}
      className="block h-full rounded-3xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <SpotlightCard className="flex h-full flex-col gap-3 border-border bg-card p-4" spotlightColor="rgba(255, 255, 255, 0.1)">
        <Cover bookId={book.id} title={book.title} className="w-full" />
        <div className="min-h-[3.75rem] space-y-1">
          <h3 className="line-clamp-2 text-sm font-medium text-balance">{book.title}</h3>
          <p className="line-clamp-1 text-xs text-muted-foreground">{book.author ?? ' '}</p>
        </div>
        <div className="mt-auto flex h-6 items-center gap-2">
          {book.progress ? (
            <div className="flex-1">
              <Progress page={book.progress.page} pages={book.pages} />
            </div>
          ) : (
            <p className="flex-1 text-xs text-muted-foreground tabular-nums">{book.pages} pages</p>
          )}
          {book.scanned ? <Badge variant="outline">Scanned</Badge> : null}
        </div>
      </SpotlightCard>
    </a>
  )
}

export function Library() {
  const { data, error, reload } = useAsync(api.books, 'books')
  const [filter, setFilter] = useState('')
  const [category, setCategory] = useState<string | null>(null)
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  const books = (data ?? []).filter((b) => words.every((w) => `${b.title} ${b.author ?? ''}`.toLowerCase().includes(w)))
  const counts = Object.entries(Object.groupBy(data ?? [], (b) => b.category ?? 'Uncategorized'))
    .map(([name, list]) => [name, list?.length ?? 0] as const)
    .sort(([a], [b]) => a.localeCompare(b))
  const groups = Object.entries(Object.groupBy(books, (b) => b.category ?? 'Uncategorized'))
    .filter(([name]) => category === null || name === category)
    .sort(([a], [b]) => a.localeCompare(b))
  // Inside a category: started books first (most recent first), then alphabetical as the API returns them.
  const order = (list: Book[]) => [
    ...list.filter((b) => b.progress).sort((a, b) => (b.progress?.at ?? '').localeCompare(a.progress?.at ?? '')),
    ...list.filter((b) => !b.progress),
  ]

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold">Library</h1>
          <p className="mt-1 text-muted-foreground tabular-nums">
            {data ? `${data.length} books in ${counts.length} categories` : ' '}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter by title or author"
            aria-label="Filter books"
            className="w-64"
          />
          <AddBooks onChanged={reload} />
        </div>
      </header>

      {data ? (
        <div role="group" aria-label="Category" className="flex flex-wrap gap-2">
          {[['All', data.length] as const, ...counts].map(([name, n]) => {
            const value = name === 'All' ? null : name
            return (
              <button
                key={name}
                type="button"
                aria-pressed={category === value}
                onClick={() => setCategory(value)}
                className={cn(
                  'rounded-full border border-border px-3 py-1 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  category === value ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {name} <span className="tabular-nums opacity-60">{n}</span>
              </button>
            )
          })}
        </div>
      ) : null}

      {error ? <ErrorNote error={error} /> : null}
      {!data ? (
        <ul className={GRID}>
          {Array.from({ length: 8 }, (_, i) => (
            <li key={i}>
              <Skeleton className="aspect-[2/3] w-full rounded-3xl" />
            </li>
          ))}
        </ul>
      ) : null}

      {groups.map(([name, list]) => (
        <section key={name} aria-labelledby={`cat-${name}`} className="space-y-3">
          <h2 id={`cat-${name}`} className="text-lg font-semibold">
            {name} <span className="text-sm font-normal text-muted-foreground tabular-nums">{list?.length}</span>
          </h2>
          <ul className={GRID}>
            {order(list ?? []).map((b) => (
              <li key={b.id}>
                <BookCard book={b} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {data && groups.length === 0 ? <p className="text-muted-foreground">No book matches “{filter}”.</p> : null}
    </div>
  )
}
