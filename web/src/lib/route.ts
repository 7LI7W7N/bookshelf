import { useSyncExternalStore } from 'react'

export type Route =
  | { view: 'today' }
  | { view: 'library' }
  | { view: 'search'; q?: string }
  | { view: 'figures' }
  | { view: 'chat' }
  | { view: 'notes'; book?: number }
  | { view: 'reader'; bookId: number; page: number }

function parse(hash: string): Route {
  const [view, a, b] = hash.replace(/^#\/?/, '').split('/')
  if (view === 'reader' && Number(a) > 0) return { view, bookId: Number(a), page: Math.max(1, Number(b) || 1) }
  if (view === 'search') return { view, q: a ? safeDecode(a) : undefined }
  if (view === 'library' || view === 'figures' || view === 'chat') return { view }
  if (view === 'notes') return { view, book: Number(a) > 0 ? Number(a) : undefined }
  return { view: 'today' }
}

/** A hand-typed or truncated hash like `#/search/%E0%A4` must not crash the app. */
function safeDecode(s: string) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

export function href(route: Route): string {
  if (route.view === 'reader') return `#/reader/${route.bookId}/${route.page}`
  if (route.view === 'search' && route.q) return `#/search/${encodeURIComponent(route.q)}`
  if (route.view === 'notes' && route.book) return `#/notes/${route.book}`
  return `#/${route.view}`
}

export function navigate(route: Route) {
  window.location.hash = href(route)
}

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash)
  return parse(hash)
}
