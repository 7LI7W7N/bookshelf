export type Medium = 'paper' | 'pdf' | 'kindle'

export type Book = {
  id: number
  title: string
  author: string | null
  pages: number
  category: string | null
  scanned: boolean
  progress: { page: number; medium: Medium; at: string } | null
}

export type JobResult = { path: string; status: 'added' | 'skipped' | 'removed'; bookId: number | null; message: string }

export type Job = {
  id: number
  kind: 'add' | 'scan' | 'remove'
  label: string
  state: 'queued' | 'running' | 'done' | 'error'
  detail: string
  results: JobResult[]
}

export type Ignored = { path: string; title: string; reason: string; at: string; exists: boolean }

export type Passage = {
  id: number
  bookId: number
  title: string
  page: number
  label: string | null
  text: string
  ocr: boolean
}

export type Color = 'yellow' | 'green' | 'blue' | 'pink'

export type Annotation = {
  id: number
  bookId: number | null
  title: string
  category: string | null
  page: number | null
  quote: string | null
  prefix: string
  note: string | null
  color: Color
  created: string
  updated: string | null
}

export type Review = { annotation: Annotation; cloze: { before: string; answer: string; after: string } | null } | null

/** Word boxes in PDF points: [x0, y0, x1, y1, text, line id]. */
export type PageWords = {
  w: number
  h: number
  words: [number, number, number, number, string, string][]
  highlights: { id: number; color: Color; note: boolean; words: number[]; rects: [number, number, number, number][] }[]
}

export type PageData = {
  book: { id: number; title: string; author: string | null; pages: number; category: string | null }
  page: number
  label: string | null
  passages: Passage[]
  figures: { id: number; caption: string }[]
  annotations: Annotation[]
}

export type Figure = {
  id: number
  bookId: number
  title: string
  page: number
  caption: string
  width: number
  height: number
}

export type Reading = {
  id: number
  title: string
  author: string | null
  pages: number
  page: number
  medium: Medium
  days: number
  excerpt: string
}

export type Today = { reading: Reading[]; daysThisWeek: number }

export type Verification = { status: 'verified' | 'partial' | 'not_found'; hits: Passage[] }

export type Media = { kind: 'figure'; id: number } | { kind: 'page'; bookId: number; page: number }

export type ChatMessage = { role: 'user' | 'assistant'; text: string; media: Media[] }

export type ChatSession = { id: string; title: string; updated: string; messages: number }

export type ChatEvent =
  | { t: 'text'; d: string }
  | { t: 'break' }
  | { t: 'tool'; name: string; media: Media | null }
  | { t: 'done'; status: string; error: string | null }

export type Candidate = { page: number; label: string | null; text: string }

export class ApiError extends Error {
  candidates: Candidate[]
  constructor(message: string, candidates: Candidate[] = []) {
    super(message)
    this.candidates = candidates
  }
}

/** FastAPI errors: `{detail: "text"}` or `{detail: {message, candidates}}`. */
async function toError(res: Response) {
  const body: unknown = await res.json().catch(() => null)
  const detail = body && typeof body === 'object' && 'detail' in body ? body.detail : null
  if (detail && typeof detail === 'object' && 'message' in detail) {
    const candidates = 'candidates' in detail && Array.isArray(detail.candidates) ? (detail.candidates as Candidate[]) : []
    return new ApiError(String(detail.message), candidates)
  }
  return new ApiError(typeof detail === 'string' ? detail : res.statusText)
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, init)
  if (!res.ok) throw await toError(res)
  return res.json() as Promise<T>
}

const post = <T>(path: string, body: unknown) =>
  request<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

const qs = (params: Record<string, string | number | undefined>) =>
  new URLSearchParams(
    Object.entries(params).flatMap(([k, v]) => (v === undefined || v === '' ? [] : [[k, String(v)]])),
  ).toString()

export const api = {
  books: () => request<Book[]>('/books'),
  today: () => request<Today>('/today'),
  page: (bookId: number, page: number) => request<PageData>(`/books/${bookId}/pages/${page}`),
  search: (q: string, mode: 'meaning' | 'exact', scope: { book?: number; category?: string }) =>
    request<Passage[]>(`/search?${qs({ q, mode, ...scope })}`),
  random: (book?: number) => request<Passage>(`/random?${qs({ book })}`),
  figures: (q: string, limit: number, book?: number) => request<Figure[]>(`/figures?${qs({ q, limit, book })}`),
  logProgress: (body: { bookId: number; page?: number; phrase?: string; medium: Medium }) =>
    post<{ message: string; page: number }>('/progress', body),
  verify: (text: string) => post<Verification>('/verify', { text }),
  chatHistory: () => request<ChatMessage[]>('/chat/history'),
  chatNew: () => post<{ ok: true }>('/chat/new', {}),
  chatSessions: () => request<{ current: string | null; sessions: ChatSession[] }>('/chat/sessions'),
  openChat: (id: string) => post<{ ok: true }>(`/chat/sessions/${id}/open`, {}),
  deleteChat: (id: string) => request<{ ok: true }>(`/chat/sessions/${id}`, { method: 'DELETE' }),
  chatAbort: () => post<{ ok: true }>('/chat/abort', {}),
  jobs: () => request<Job[]>('/jobs'),
  upload: (files: File[], meta: { title: string; author: string; category: string }) => {
    const form = new FormData()
    for (const f of files) form.append('files', f)
    form.append('title', meta.title)
    form.append('author', meta.author)
    form.append('category', meta.category)
    return request<Job>('/books/upload', { method: 'POST', body: form })
  },
  scan: () => post<Job>('/books/scan', {}),
  removeBook: (bookId: number) => request<Job>(`/books/${bookId}`, { method: 'DELETE' }),
  ignored: () => request<Ignored[]>('/books/ignored'),
  restore: (path: string) => post<Job>('/books/restore', { path }),
  updateBook: (bookId: number, body: { title: string; author: string | null; category: string | null }) =>
    request<{ ok: true }>(`/books/${bookId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  setCover: (bookId: number, choice: { image: File } | { page: number }) => {
    const form = new FormData()
    if ('image' in choice) form.append('image', choice.image)
    else form.append('page', String(choice.page))
    return request<{ ok: true }>(`/books/${bookId}/cover`, { method: 'POST', body: form })
  },
  resetCover: (bookId: number) => request<{ ok: true }>(`/books/${bookId}/cover`, { method: 'DELETE' }),
  fetchCover: (bookId: number) => post<{ source: string }>(`/books/${bookId}/cover/fetch`, {}),
  annotations: (filter: { book?: number; page?: number; q?: string; category?: string; color?: Color }) =>
    request<Annotation[]>(`/annotations?${qs(filter)}`),
  addAnnotation: (body: { bookId: number; page: number | null; quote?: string; prefix?: string; note?: string; color: Color }) =>
    post<Annotation>('/annotations', body),
  capture: (body: { bookId: number; phrase: string; note?: string; color: Color }) => post<Annotation>('/annotations/capture', body),
  pageWords: (bookId: number, page: number) => request<PageWords>(`/books/${bookId}/pages/${page}/words`),
  annotateWords: (body: { bookId: number; page: number; start: number; end: number; color: Color }) =>
    post<Annotation>('/annotations/words', body),
  updateAnnotation: (id: number, body: { note?: string; color?: Color }) =>
    request<Annotation>(`/annotations/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteAnnotation: (id: number) => request<{ ok: true }>(`/annotations/${id}`, { method: 'DELETE' }),
  review: () => request<Review>('/review'),
  answerReview: (id: number, remembered: boolean) => post<{ days: number }>(`/review/${id}`, { remembered }),
}

export const coverUrl = (bookId: number) => `/api/books/${bookId}/cover.jpg`
export const pageImageUrl = (bookId: number, page: number, dpi?: number) =>
  `/api/books/${bookId}/pages/${page}.png${dpi ? `?dpi=${dpi}` : ''}`
export const figureUrl = (id: number) => `/api/figures/${id}.jpg`
export const exportUrl = (book?: number) => `/api/annotations/export.md${book ? `?book=${book}` : ''}`

/** POST a chat message and yield server-sent events until the reply finishes. */
export async function* chat(message: string, signal?: AbortSignal): AsyncGenerator<ChatEvent> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
    signal,
  })
  if (!res.ok) throw await toError(res)
  if (!res.body) throw new ApiError('No response body.')
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return
    buffer += value
    const frames = buffer.split('\n\n')
    buffer = frames.pop() ?? ''
    for (const frame of frames) {
      if (frame.startsWith('data: ')) yield JSON.parse(frame.slice(6)) as ChatEvent
    }
  }
}
