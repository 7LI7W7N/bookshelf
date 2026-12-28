import { Highlighter, Images, Library as LibraryIcon, MessageCircle, Search as SearchIcon, Sun } from 'lucide-react'
import { lazy, Suspense } from 'react'
import Dock from '@/components/Dock'
import { navigate, useRoute, type Route } from '@/lib/route'

// One chunk per view: chat (markdown, prompt bar), figures (gsap) and today (WebGL) stay off the first load.
const Today = lazy(() => import('@/views/Today').then((m) => ({ default: m.Today })))
const Library = lazy(() => import('@/views/Library').then((m) => ({ default: m.Library })))
const Reader = lazy(() => import('@/views/Reader').then((m) => ({ default: m.Reader })))
const Search = lazy(() => import('@/views/Search').then((m) => ({ default: m.Search })))
const Figures = lazy(() => import('@/views/Figures').then((m) => ({ default: m.Figures })))
const Chat = lazy(() => import('@/views/Chat').then((m) => ({ default: m.Chat })))
const Notes = lazy(() => import('@/views/Notes').then((m) => ({ default: m.Notes })))

const NAV = [
  { view: 'today', label: 'Today', icon: Sun },
  { view: 'library', label: 'Library', icon: LibraryIcon },
  { view: 'search', label: 'Search', icon: SearchIcon },
  { view: 'figures', label: 'Figures', icon: Images },
  { view: 'notes', label: 'Notes', icon: Highlighter },
  { view: 'chat', label: 'Chat', icon: MessageCircle },
] as const

export default function App() {
  const route = useRoute()
  const section: Route['view'] = route.view === 'reader' ? 'library' : route.view

  return (
    <div className="min-h-dvh pb-32">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-40 focus:rounded focus:bg-card focus:px-3 focus:py-2">
        Skip to content
      </a>
      <main id="main" className="mx-auto max-w-5xl px-4 pt-10 sm:px-6">
        <Suspense fallback={null}>
          {route.view === 'today' ? <Today /> : null}
          {route.view === 'library' ? <Library /> : null}
          {route.view === 'reader' ? <Reader key={route.bookId} bookId={route.bookId} page={route.page} /> : null}
          {route.view === 'search' ? <Search initial={route.q} /> : null}
          {route.view === 'figures' ? <Figures /> : null}
          {route.view === 'chat' ? <Chat /> : null}
          {route.view === 'notes' ? <Notes key={route.book ?? 0} book={route.book} /> : null}
        </Suspense>
      </main>
      <div className="fixed inset-x-0 bottom-0 z-20 pb-[env(safe-area-inset-bottom)]">
        <Dock
          items={NAV.map(({ view, label, icon: Icon }) => ({
            label,
            icon: <Icon className="size-5 text-neutral-200" aria-hidden />,
            onClick: () => navigate({ view }),
            active: section === view,
            className: section === view ? 'border-primary/60' : undefined,
          }))}
          className="bg-[#120f17]/85 backdrop-blur-md"
          panelHeight={64}
          baseItemSize={46}
          magnification={62}
          dockHeight={96}
        />
      </div>
    </div>
  )
}
