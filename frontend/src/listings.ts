import { useEffect, useState } from 'react'

export const statuses = ['active', 'pending', 'sold', 'removed', 'draft'] as const
export type Status = (typeof statuses)[number]
export type Channel = 'Facebook' | 'eBay'
type Message = { id: string; sentAt: string; sender: 'buyer' | 'seller'; body: string; unread: boolean }
type Thread = { id: string; channel: Channel; buyer: string; messages: Message[] }
export type Listing = {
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
  revision: number
  minimumCents: number | null
  facebookUrl: string | null
  ebayUrl: string | null
  threads: Thread[]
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
export function useResource<T>(path: string) {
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
  return { result, refresh: () => retry((n) => n + 1) }
}
