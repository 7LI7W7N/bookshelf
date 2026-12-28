import { useState, type FormEvent } from 'react'
import { FigureDialog, type FigureRef } from '@/components/FigureDialog'
import { ErrorNote } from '@/components/library'
import Masonry from '@/components/Masonry'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { useAsync } from '@/hooks/use-async'
import { api, figureUrl } from '@/lib/api'

const PAGE = 40

export function Figures() {
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const [open, setOpen] = useState<FigureRef | null>(null)
  const { data, error, loading } = useAsync(() => api.figures(query, limit), `${query}|${limit}`)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setQuery(draft.trim())
    setLimit(PAGE)
  }

  const items = (data ?? []).map((f) => ({
    id: String(f.id),
    img: figureUrl(f.id),
    url: figureUrl(f.id),
    height: f.height,
    aspect: f.height / f.width,
    label: `${f.caption || 'Figure'} — ${f.title}, p. ${f.page}`,
  }))

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold">Charts & diagrams</h1>
          <p className="mt-1 text-muted-foreground">Figures saved from your books, searchable by caption and the words inside them.</p>
        </div>
        <form onSubmit={submit} role="search" className="flex gap-2">
          <Input
            type="search"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="e.g. trend, chord, supply"
            aria-label="Search figures"
            className="w-64"
          />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
      </header>

      {error ? <ErrorNote error={error} /> : null}
      {!data && loading ? (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((k) => (
            <Skeleton key={k} className="h-48 rounded-[10px]" />
          ))}
        </div>
      ) : null}
      {data && data.length === 0 ? <p className="text-muted-foreground">No figures match “{query}”.</p> : null}

      {data && data.length > 0 ? (
        <Masonry
          key={query}
          items={items}
          stagger={0.03}
          hoverScale={0.97}
          blurToFocus
          onSelect={(item) => {
            const f = data.find((x) => String(x.id) === item.id)
            if (f) setOpen(f)
          }}
        />
      ) : null}

      {data && data.length === limit ? (
        <div className="flex justify-center">
          <Button variant="outline" disabled={loading} onClick={() => setLimit((l) => l + PAGE)}>
            Show more
          </Button>
        </div>
      ) : null}

      <FigureDialog figure={open} onClose={() => setOpen(null)} />
    </div>
  )
}
