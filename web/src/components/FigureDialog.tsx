import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { figureUrl } from '@/lib/api'
import { navigate } from '@/lib/route'

export type FigureRef = { id: number; caption?: string; title?: string; bookId?: number; page?: number }

export function FigureDialog({ figure, onClose }: { figure: FigureRef | null; onClose: () => void }) {
  const target = figure?.bookId && figure.page ? { bookId: figure.bookId, page: figure.page } : null
  return (
    <Dialog open={figure !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        {figure ? (
          <>
            <DialogTitle>{figure.caption || `Figure ${figure.id}`}</DialogTitle>
            <DialogDescription>
              {figure.title ? `${figure.title}${figure.page ? `, p. ${figure.page}` : ''}` : 'Figure from your library'}
            </DialogDescription>
            <img src={figureUrl(figure.id)} alt={figure.caption || 'Figure'} className="w-full rounded-lg bg-white" />
            {target ? (
              <Button
                variant="secondary"
                className="justify-self-start"
                onClick={() => {
                  onClose()
                  navigate({ view: 'reader', ...target })
                }}
              >
                Open the page
              </Button>
            ) : null}
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
