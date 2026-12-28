import { useEffect, useRef, useState } from 'react'
import { HighlightedText, HighlightToolbar } from '@/components/annotations'
import { api, type Annotation, type Color, type Passage } from '@/lib/api'

type Selected = { text: string; start: number; end: number; x: number; y: number }

/** Character offsets of the current selection inside one passage element (rendered text = stored text). */
function readSelection(root: HTMLElement): Selected | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0)
  const startNode = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
  const passage = startNode?.closest<HTMLElement>('[data-passage]')
  if (!passage || !root.contains(passage)) return null
  const text = passage.textContent ?? ''
  const offset = (node: Node, at: number) => {
    const r = document.createRange()
    r.selectNodeContents(passage)
    r.setEnd(node, at)
    return r.toString().length
  }
  let start = offset(range.startContainer, range.startOffset)
  // ponytail: a selection running into the next passage stops at this passage's end.
  let end = passage.contains(range.endContainer) ? offset(range.endContainer, range.endOffset) : text.length
  while (start < end && /\s/.test(text[start] ?? '')) start++
  while (end > start && /\s/.test(text[end - 1] ?? '')) end--
  if (end - start < 2) return null
  const rect = range.getBoundingClientRect()
  return { text, start, end, x: rect.left + rect.width / 2, y: rect.top }
}

export function HighlightableText({
  bookId,
  page,
  passages,
  annotations,
  onChanged,
  onOpen,
}: {
  bookId: number
  page: number
  passages: Passage[]
  annotations: Annotation[]
  onChanged: () => void
  onOpen: (a: Annotation) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState<Selected | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const clear = () => {
      if (window.getSelection()?.isCollapsed) setSelected(null)
    }
    const hide = () => setSelected(null)
    document.addEventListener('selectionchange', clear)
    window.addEventListener('scroll', hide, { passive: true })
    return () => {
      document.removeEventListener('selectionchange', clear)
      window.removeEventListener('scroll', hide)
    }
  }, [])

  const update = () => root.current && setSelected(readSelection(root.current))

  const save = async (color: Color, withNote: boolean) => {
    if (!selected) return
    try {
      const created = await api.addAnnotation({
        bookId,
        page,
        quote: selected.text.slice(selected.start, selected.end),
        prefix: selected.text.slice(Math.max(0, selected.start - 40), selected.start),
        color,
      })
      window.getSelection()?.removeAllRanges()
      setSelected(null)
      setError(null)
      onChanged()
      if (withNote) onOpen(created)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div
      ref={root}
      onMouseUp={update}
      onKeyUp={(e) => (e.key === 'Escape' ? setSelected(null) : update())}
      className="max-w-[68ch] space-y-5"
    >
      {passages.map((p) => (
        <p key={p.id} data-passage={p.id} className="font-serif text-[1.075rem] leading-relaxed whitespace-pre-line text-pretty">
          <HighlightedText text={p.text} notes={annotations} onOpen={onOpen} />
        </p>
      ))}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {selected ? <HighlightToolbar x={selected.x} y={selected.y} onPick={(color, withNote) => void save(color, withNote)} /> : null}
    </div>
  )
}
