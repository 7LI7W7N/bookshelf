import { navigate } from '@/lib/route'

const KEY = 'bookshelf.pendingChat'

/** Open the chat and send `message` there (used by "Ask about this" buttons in other views). */
export function askLibrary(message: string) {
  sessionStorage.setItem(KEY, message)
  navigate({ view: 'chat' })
}

export function takePendingChat(): string | null {
  const message = sessionStorage.getItem(KEY)
  sessionStorage.removeItem(KEY)
  return message
}
