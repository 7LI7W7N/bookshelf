import { useReducedMotion } from 'motion/react'
import { BookOpen, MessageCircle, Shuffle } from 'lucide-react'
import { useState } from 'react'
import BlurText from '@/components/BlurText'
import CountUp from '@/components/CountUp'
import Grainient from '@/components/Grainient'
import { Cover, ErrorNote, PageRef, Progress, Prose } from '@/components/library'
import SpotlightCard from '@/components/SpotlightCard'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useAsync } from '@/hooks/use-async'
import { api, type Passage } from '@/lib/api'
import { askLibrary } from '@/lib/ask'
import { href, navigate } from '@/lib/route'

/** First sentence or two, as the hook; the rest of the passage stays one click away. Headings are skipped. */
function hook(text: string) {
  const body = text
    .split(/\n{2,}/)
    .filter((para) => /[a-z]/.test(para))
    .join(' ')
  const all = (body || text).replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+["”’)]*/g) ?? [text]
  // Passages often begin mid-sentence (page breaks); start at the first full sentence when there is one.
  const sentences = /^\s*[a-z]/.test(all[0] ?? '') && all.length > 1 ? all.slice(1) : all
  let out = ''
  for (const s of sentences) {
    if (out && out.length + s.length > 240) break
    out += s
  }
  return out.trim() || text.slice(0, 240)
}

function PassageOfTheMoment() {
  const [seed, setSeed] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const { data, error, loading } = useAsync<Passage>(() => api.random(), `random-${seed}`)
  const reduceMotion = useReducedMotion()

  return (
    <section aria-labelledby="passage-heading" className="relative isolate overflow-hidden rounded-3xl">
      <div className="absolute inset-0 -z-10 opacity-45" aria-hidden>
        <Grainient color1="#2b1838" color2="#5b3a8c" color3="#b0805a" timeSpeed={reduceMotion ? 0 : 0.12} grainAmount={0.08} />
      </div>
      <SpotlightCard className="border-white/10 bg-black/35 backdrop-blur-sm" spotlightColor="rgba(255, 220, 180, 0.12)">
        <h2 id="passage-heading" className="mb-4 text-xs font-medium tracking-widest text-white/60 uppercase">
          A passage for you
        </h2>
        {error ? <ErrorNote error={error} /> : null}
        {loading || !data ? (
          <div className="space-y-3" aria-busy>
            <Skeleton className="h-7 w-11/12" />
            <Skeleton className="h-7 w-9/12" />
            <Skeleton className="mt-6 h-4 w-40" />
          </div>
        ) : (
          <>
            <BlurText
              key={data.id}
              text={hook(data.text)}
              animateBy="words"
              delay={reduceMotion ? 0 : 35}
              className="font-serif text-2xl leading-snug text-balance text-white md:text-3xl"
            />
            <p className="mt-5 text-sm text-white/70">
              <a href={href({ view: 'reader', bookId: data.bookId, page: data.page })} className="underline-offset-4 hover:underline">
                {data.title}
              </a>{' '}
              · <PageRef p={data} />
            </p>
            {expanded ? <Prose text={data.text} className="mt-6 text-white/85" /> : null}
            <div className="mt-6 flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
                {expanded ? 'Hide passage' : 'Read the passage'}
              </Button>
              <Button variant="ghost" onClick={() => navigate({ view: 'reader', bookId: data.bookId, page: data.page })}>
                <BookOpen /> Open the page
              </Button>
              <Button
                variant="ghost"
                onClick={() =>
                  askLibrary(`Help me understand this passage from ${data.title}, p. ${data.page}:\n\n"${data.text.slice(0, 1200)}"`)
                }
              >
                <MessageCircle /> Talk about it
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setExpanded(false)
                  setSeed((s) => s + 1)
                }}
              >
                <Shuffle /> Another
              </Button>
            </div>
          </>
        )}
      </SpotlightCard>
    </section>
  )
}

/** One saved highlight a day, spaced-repetition style: recall the hidden word (or why you saved it), then check. */
function Review() {
  const [round, setRound] = useState(0)
  const { data, error } = useAsync(api.review, `review-${round}`)
  const [revealed, setRevealed] = useState(false)
  const [next, setNext] = useState<string | null>(null)
  if (error) return <ErrorNote error={error} />
  if (!data) return null // nothing due (or nothing highlighted yet): no empty card on the home screen
  const { annotation: a, cloze } = data

  const answer = async (remembered: boolean) => {
    const { days } = await api.answerReview(a.id, remembered)
    setNext(`Back in ${days} ${days === 1 ? 'day' : 'days'}.`)
    setRevealed(false)
    setRound((r) => r + 1)
  }

  return (
    <section aria-labelledby="review-heading" className="space-y-4 rounded-3xl border border-border bg-card p-6">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="review-heading" className="text-xs font-medium tracking-widest text-muted-foreground uppercase">
          From your highlights
        </h2>
        {next ? (
          <p role="status" className="text-xs text-muted-foreground">
            {next}
          </p>
        ) : null}
      </div>
      <blockquote className="font-serif text-xl leading-snug text-balance">
        {cloze && !revealed ? (
          <>
            {cloze.before}
            <span className="mx-1 inline-block min-w-16 border-b-2 border-dashed border-primary align-baseline" aria-label="hidden word">
              &nbsp;
            </span>
            {cloze.after}
          </>
        ) : (
          a.quote
        )}
      </blockquote>
      <p className="text-sm text-muted-foreground">
        {a.bookId ? (
          <a href={href({ view: 'reader', bookId: a.bookId, page: a.page ?? 1 })} className="underline-offset-4 hover:underline">
            {a.title}, p. {a.page}
          </a>
        ) : (
          a.title
        )}
      </p>
      {revealed ? (
        <>
          {cloze ? (
            <p className="text-sm">
              The missing word: <strong>{cloze.answer}</strong>
            </p>
          ) : null}
          {a.note ? <p className="text-sm whitespace-pre-line text-muted-foreground">Your note: {a.note}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void answer(true)}>I remembered</Button>
            <Button variant="outline" onClick={() => void answer(false)}>
              I forgot
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground">
            {cloze ? 'Which word is missing?' : a.note ? 'Why did you save this?' : 'What was this passage about?'}
          </p>
          <Button variant="secondary" onClick={() => setRevealed(true)}>
            Show answer
          </Button>
        </div>
      )}
    </section>
  )
}

export function Today() {
  const { data, error, loading } = useAsync(api.today, 'today')
  const hour = new Date().getHours()

  return (
    <div className="space-y-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold text-balance">
            {hour < 5 ? 'Late reading' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}
          </h1>
          <p className="mt-1 text-muted-foreground">
            {new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
          </p>
        </div>
        {data ? (
          <p className="text-sm text-muted-foreground">
            <CountUp to={data.daysThisWeek} duration={0.8} className="text-2xl font-semibold text-foreground tabular-nums" /> of
            the last 7 days with reading
          </p>
        ) : null}
      </header>

      <PassageOfTheMoment />

      <Review />

      <section aria-labelledby="resume-heading" className="space-y-4">
        <h2 id="resume-heading" className="text-lg font-semibold">
          Pick up where you left off
        </h2>
        {error ? <ErrorNote error={error} /> : null}
        {loading && !data ? <Skeleton className="h-40 w-full rounded-3xl" /> : null}
        {data && data.reading.length === 0 ? (
          <p className="text-muted-foreground">
            Nothing in progress yet. Open a book from the{' '}
            <a href={href({ view: 'library' })} className="text-foreground underline underline-offset-4">
              library
            </a>{' '}
            and log the page you are on.
          </p>
        ) : null}
        <div className="grid gap-4 md:grid-cols-2">
          {data?.reading.map((r) => (
            <SpotlightCard key={r.id} className="flex gap-5 border-border bg-card p-5" spotlightColor="rgba(255, 255, 255, 0.08)">
              <Cover bookId={r.id} title={r.title} className="w-20 shrink-0 self-start" />
              <div className="min-w-0 flex-1 space-y-3">
                <div>
                  <h3 className="font-medium text-balance">{r.title}</h3>
                  <p className="text-xs text-muted-foreground">
                    p. {r.page} of {r.pages} on {r.medium} ·{' '}
                    {r.days === 0 ? 'today' : r.days === 1 ? 'yesterday' : `${r.days} days ago`}
                  </p>
                </div>
                <Progress page={r.page} pages={r.pages} />
                {r.excerpt ? (
                  <p className="line-clamp-3 font-serif text-sm text-muted-foreground italic">“{r.excerpt}…”</p>
                ) : null}
                <Button size="sm" onClick={() => navigate({ view: 'reader', bookId: r.id, page: r.page })}>
                  Continue reading
                </Button>
              </div>
            </SpotlightCard>
          ))}
        </div>
      </section>
    </div>
  )
}
