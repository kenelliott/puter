import { useEffect, useState } from 'react'
import type { Phase, Workflow } from '../../shared/listing'

export const statuses = ['active', 'pending', 'sold', 'removed', 'draft'] as const
export type Status = (typeof statuses)[number]
export type Channel = 'Facebook' | 'eBay'
type Message = { id: string; sentAt: string; sender: 'buyer' | 'seller'; body: string; unread: boolean }
type Thread = { id: string; channel: Channel; buyer: string; messages: Message[] }
export type Listing = {
  phase: Phase | null
  sku: string
  title: string
  description: string
  photo: string | null
  condition: string | null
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

// Keep late responses from replacing the newly selected listing or a refreshed result.
export function useResource<T>(path: string, poll?: (value: T) => boolean) {
  const [attempt, retry] = useState(0)
  const [loaded, setLoaded] = useState<{ path: string; attempt: number; result: T | 'error' }>()
  useEffect(() => {
    const controller = new AbortController()
    fetch(path, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('Unable to load')
        return response.json()
      })
      .then((data) => {
        if (!controller.signal.aborted) setLoaded({ path, attempt, result: data })
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ path, attempt, result: 'error' })
      })
    return () => controller.abort()
  }, [path, attempt])
  const result = loaded?.path === path && loaded.attempt === attempt ? loaded.result : undefined
  useEffect(() => {
    if (!result || result === 'error' || !poll?.(result)) return
    const timer = window.setTimeout(() => retry((n) => n + 1), 1800)
    return () => window.clearTimeout(timer)
  }, [result, poll])
  return { result, refresh: () => retry((n) => n + 1) }
}
