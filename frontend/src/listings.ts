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

export type Details = Omit<Listing, 'threads'> & { minimumCents: number | null; threads: Thread[] }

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
  const [result, setResult] = useState<T | 'error'>()
  useEffect(() => {
    const controller = new AbortController()
    setResult(undefined)
    fetch(path, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('Unable to load')
        return response.json()
      })
      .then((data) => {
        if (!controller.signal.aborted) setResult(data)
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult('error')
      })
    return () => controller.abort()
  }, [path, attempt])
  return { result, refresh: () => retry((n) => n + 1) }
}
