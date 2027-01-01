import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { subscribe } from './updates'
import type { Phase, Workflow } from '../../shared/listing'

export const statuses = ['active', 'pending', 'sold', 'removed', 'draft'] as const
export type Status = (typeof statuses)[number]
export type Channel = 'Facebook' | 'eBay'
type Message = { id: string; sentAt: string; sender: 'buyer' | 'seller'; body: string; unread: boolean }
type Thread = { id: string; channel: Channel; buyer: string; messages: Message[]; reviewReason?: string | null }
export type Listing = {
  phase: Phase | null
  sku: string
  title: string
  description: string
  photo: string | null
  condition: string | null
  facebookCategory?: string | null
  channels: Channel[]
  status: Status
  askingCents: number | null
  agreedCents: number | null
  createdAt: string
  eventAt: string | null
  notes: string | null
  threads: (Thread & { _count: { messages: number } })[]
}

export type Details = Omit<Listing, 'threads'> & {
  openai?: boolean
  workflow: Workflow | null
  photos: { digest: string }[]
  revision: number
  minimumCents: number | null
  facebookUrl: string | null
  ebayUrl: string | null
  threads: Thread[]
}

export function processing(phase: Phase | null) {
  return phase === 'analyzing' || phase === 'researching' || phase === 'generating'
}

export const phaseNames: Record<Phase, string> = {
  uploading: 'Resume upload', analyzing: 'Analyzing', researching: 'Researching',
  generating: 'Generating', 'needs-info': 'Needs information', ready: 'Ready for review',
  approved: 'Approved', failed: 'Needs retry', published: 'Published',
}

export function money(amount: number | null) {
  if (amount === null) return 'Unpriced'
  return (amount / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: amount % 100 ? 2 : 0,
  })
}

export function date(value: string, time = false) {
  return new Date(value).toLocaleString('en-US', {
    timeZone: 'America/Chicago',
    month: 'short',
    day: 'numeric',
    ...(time ? { hour: 'numeric', minute: '2-digit' } : { year: 'numeric' }),
  })
}

// A socket tells us what changed. HTTP remains the source of the current view.
export function useResource<T>(path: string, sku?: string, canUpdate?: (value: T) => boolean) {
  const [loaded, setLoaded] = useState<{ path: string; result: T | 'error' }>()
  const result = loaded?.path === path ? loaded.result : undefined
  const allowUpdate = useEffectEvent(() => !result || result === 'error' || !canUpdate || canUpdate(result))
  const reload = useRef<() => void>(() => {})

  useEffect(() => {
    let controller: AbortController | undefined
    let scheduled: number | undefined
    function load(manual = false) {
      window.clearTimeout(scheduled)
      scheduled = undefined
      if (!manual && !allowUpdate()) return
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      fetch(path, { signal })
        .then((response) => {
          if (!response.ok) throw new Error('Unable to load')
          return response.json()
        })
        .then((data) => {
          if (!signal.aborted && (manual || allowUpdate())) setLoaded({ path, result: data })
        })
        .catch(() => {
          if (!signal.aborted && (manual || allowUpdate())) setLoaded({ path, result: 'error' })
        })
    }
    reload.current = () => {
      if (sku) setLoaded(undefined)
      load(true)
    }
    // Wait briefly for LISTEN before the first fetch. HTTP still works if the
    // socket is unavailable, and each reconnect catches up on missed changes.
    scheduled = window.setTimeout(load, 300)
    const unsubscribe = subscribe((changed) => {
      if (!changed) load()
      else if ((!sku || sku === changed) && scheduled === undefined) {
        scheduled = window.setTimeout(load, 60)
      }
    })
    return () => {
      unsubscribe()
      window.clearTimeout(scheduled)
      controller?.abort()
    }
  }, [path, sku])

  return { result, refresh: () => reload.current() }
}
