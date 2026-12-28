import { SquarePen, Trash2 } from 'lucide-react'
import { useState } from 'react'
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
import type { ChatSession } from '@/lib/api'
import { cn } from '@/lib/utils'

function when(iso: string) {
  const d = new Date(iso)
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000)
  if (days < 1 && d.getDate() === new Date().getDate()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'short' })
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function ChatSessions({
  sessions,
  current,
  busy,
  onOpen,
  onNew,
  onDelete,
}: {
  sessions: ChatSession[]
  current: string | null
  busy: boolean
  onOpen: (id: string) => void
  onNew: () => void
  onDelete: (id: string) => void
}) {
  const [confirm, setConfirm] = useState<ChatSession | null>(null)

  return (
    <nav aria-label="Chats" className="space-y-2">
      <Button variant="outline" className="w-full justify-start" onClick={onNew} disabled={busy}>
        <SquarePen /> New chat
      </Button>
      {sessions.length === 0 ? (
        <p className="px-2 text-xs text-muted-foreground">Your conversations will be listed here.</p>
      ) : (
        <ul className="space-y-0.5">
          {sessions.map((s) => (
            <li key={s.id} className="group relative">
              <button
                type="button"
                disabled={busy}
                aria-current={s.id === current ? 'true' : undefined}
                onClick={() => onOpen(s.id)}
                className={cn(
                  'w-full rounded-lg py-2 pr-8 pl-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
                  s.id === current ? 'bg-muted' : 'hover:bg-muted/60',
                )}
              >
                <span className="line-clamp-2 text-sm">{s.title}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{when(s.updated)}</span>
              </button>
              <button
                type="button"
                aria-label={`Delete chat: ${s.title}`}
                disabled={busy}
                onClick={() => setConfirm(s)}
                className="absolute top-2 right-1 rounded p-1 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-destructive focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
              >
                <Trash2 className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this chat?</AlertDialogTitle>
            <AlertDialogDescription>“{confirm?.title}” will be deleted for good. Your highlights and notes are not affected.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (confirm) onDelete(confirm.id)
                setConfirm(null)
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </nav>
  )
}
