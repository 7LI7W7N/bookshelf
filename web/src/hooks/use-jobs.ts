import { useEffect, useRef, useState } from 'react'
import { api, type Job } from '@/lib/api'

/** Library jobs (add, scan, remove). Polls while any job is queued or running and calls `onFinish` once per job
 * that ends while this component watches it. */
export function useJobs(onFinish?: (job: Job) => void) {
  const [jobs, setJobs] = useState<Job[]>([])
  const states = useRef(new Map<number, Job['state']>())
  const finish = useRef(onFinish)
  finish.current = onFinish
  const active = jobs.some((j) => j.state === 'queued' || j.state === 'running')

  useEffect(() => {
    let live = true
    const tick = async () => {
      const list = await api.jobs().catch(() => null)
      if (!live || !list) return
      for (const job of list) {
        const before = states.current.get(job.id)
        if (before && before !== job.state && (job.state === 'done' || job.state === 'error')) finish.current?.(job)
        states.current.set(job.id, job.state)
      }
      setJobs(list)
    }
    void tick()
    if (!active) return () => void (live = false)
    const timer = setInterval(tick, 1500)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [active])

  const track = (job: Job) => {
    states.current.set(job.id, job.state)
    setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)])
  }

  return { jobs, active, track }
}
