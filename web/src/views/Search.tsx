import { MessageCircle } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import AnimatedList from '@/components/AnimatedList'
import { ErrorNote, PageRef } from '@/components/library'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useAsync } from '@/hooks/use-async'
import { api, type Passage } from '@/lib/api'
import { askLibrary } from '@/lib/ask'
import { navigate } from '@/lib/route'
import { cn } from '@/lib/utils'

type Mode = 'meaning' | 'exact'

export function Search({ initial }: { initial?: string }) {
  const [draft, setDraft] = useState(initial ?? '')
  const [query, setQuery] = useState(initial ?? '')
  const [mode, setMode] = useState<Mode>('meaning')
  const [scope, setScope] = useState('') // '' = all books, 'c:<category>', or 'b:<book id>'
  const books = useAsync(api.books, 'books')
  const byCategory = Object.entries(
    Object.groupBy(books.data ?? [], (b) => b.category ?? 'Uncategorized'),
  ).sort(([a], [b]) => a.localeCompare(b))
  const results = useAsync(
    () =>
      query
        ? api.search(query, mode, scope.startsWith('b:') ? { book: Number(scope.slice(2)) } : scope ? { category: scope.slice(2) } : {})
        : Promise.resolve([]),
    `${mode}|${scope}|${query}`,
  )

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setQuery(draft.trim())
    navigate({ view: 'search', q: draft.trim() || undefined })
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-3xl font-semibold">Search your books</h1>
        <p className="text-muted-foreground">
          <strong className="font-medium text-foreground">Meaning</strong> finds ideas in other words.{' '}
          <strong className="font-medium text-foreground">Exact quote</strong> checks whether a sentence is really in your
          library, and where.
        </p>
      </header>

      <form onSubmit={submit} className="flex flex-wrap items-center gap-3" role="search">
        <Input
          type="search"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={mode === 'meaning' ? 'e.g. why habits stick' : 'paste a sentence'}
          aria-label="Search text"
          className="min-w-64 flex-1"
        />
        <ToggleGroup
          value={[mode]}
          onValueChange={(v: string[]) => v[0] && setMode(v[0] as Mode)}
          aria-label="Search mode"
          variant="outline"
        >
          <ToggleGroupItem value="meaning">Meaning</ToggleGroupItem>
          <ToggleGroupItem value="exact">Exact quote</ToggleGroupItem>
        </ToggleGroup>
        <select
          value={scope}
          onChange={(e) => setScope(e.target.value)}
          aria-label="Search in"
          className="h-8 max-w-60 rounded-lg border border-input bg-transparent px-2 text-sm"
        >
          <option value="">All books</option>
          <optgroup label="Whole category">
            {byCategory.map(([category]) => (
              <option key={category} value={`c:${category}`}>
                {category}
              </option>
            ))}
          </optgroup>
          {byCategory.map(([category, list]) => (
            <optgroup key={category} label={category}>
              {list?.map((b) => (
                <option key={b.id} value={`b:${b.id}`}>
                  {b.title}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <Button type="submit">Search</Button>
      </form>

      {results.error ? <ErrorNote error={results.error} /> : null}
      {results.loading && query ? (
        <div className="space-y-3" aria-busy>
          {['a', 'b', 'c'].map((k) => (
            <Skeleton key={k} className="h-28 w-full rounded-xl" />
          ))}
        </div>
      ) : query && results.data ? (
        results.data.length === 0 ? (
          <p className="text-muted-foreground">
            {mode === 'exact'
              ? 'Not found word for word in your library. Try Meaning, or check the wording.'
              : 'Nothing close. Try other words.'}
          </p>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground tabular-nums" role="status">
                {results.data.length} {results.data.length === 1 ? 'passage' : 'passages'}. Use ↑ ↓ and Enter to open.
              </p>
              <Button variant="ghost" size="sm" onClick={() => askLibrary(`What does my library say about: ${query}`)}>
                <MessageCircle /> Ask about this
              </Button>
            </div>
            <AnimatedList<Passage>
              items={results.data}
              getKey={(p) => p.id}
              label="Search results"
              className="h-[62dvh]"
              onItemSelect={(p) => navigate({ view: 'reader', bookId: p.bookId, page: p.page })}
              renderItem={(p, selected) => (
                <div className={cn('rounded-xl border border-border bg-card p-4 transition-colors', selected && 'bg-muted')}>
                  <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-medium">{p.title}</span>
                    <PageRef p={p} />
                  </div>
                  <p className="line-clamp-4 font-serif text-sm leading-relaxed text-muted-foreground">{p.text}</p>
                </div>
              )}
            />
          </div>
        )
      ) : null}
    </div>
  )
}
