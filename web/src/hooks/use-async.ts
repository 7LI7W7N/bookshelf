import { useEffect, useState } from 'react'

type State<T> = { data?: T; error?: Error; loading: boolean }

/** Runs `load` whenever `key` changes; ignores results of superseded runs. `reload` re-runs the current key. */
export function useAsync<T>(load: () => Promise<T>, key: string) {
  const [state, setState] = useState<State<T>>({ loading: true })
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let live = true
    setState((s) => ({ data: s.data, loading: true }))
    load().then(
      (data) => live && setState({ data, loading: false }),
      (error: Error) => live && setState({ error, loading: false }),
    )
    return () => {
      live = false
    }
    // `load` is a fresh closure every render; `key` names what it loads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick])

  return { ...state, reload: () => setTick((t) => t + 1) }
}
