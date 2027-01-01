import { useEffect, useState } from 'react'
import { Copy, Download, ExternalLink } from 'lucide-react'
import type { z } from 'zod'
import { card, handoff, image, type Card, type Selection } from '../../shared/edge'
import { createItem, download, price } from '../adapters/facebook/manual'
import { call, ok } from './client'
import { useTask } from './useTask'

type Props = {
  item: Selection; state: Exclude<Card['state'], 'Confirmed'>; ready: boolean
  prepared: (card: Card) => void; done: () => void; fail: (error: unknown) => void
}
const modes = {
  Ready: ['start', 'Prepare Facebook listing'],
  'Draft prepared': ['resume', 'Resume existing draft'],
  'Needs review': ['reconcile', 'I reconciled the previous draft'],
} as const

export function Listing({ item, state, ready, prepared, done, fail }: Props) {
  const [post, setPost] = useState<z.infer<typeof handoff>>()
  const { busy, run, copy, notice } = useTask(fail)
  const [mode, button] = modes[state]
  const load = () => call({ ...item, action: 'post' }, handoff)
  useEffect(() => {
    if (ready) void run(async active => {
      const value = await load()
      if (active()) setPost(value)
    })
  }, [ready])
  function field(name: string, key: 'title' | 'askingCents' | 'description') {
    return <div className="field">
      <div className="bar"><strong>{name}</strong>
        <button disabled={busy} onClick={() => void run(async active => {
          const fresh = (await load())[key]
          if (active()) await copy(typeof fresh === 'string' ? fresh : price(fresh))
        })}><Copy /> Copy {name.toLowerCase()}</button>
      </div>
      <p>{key === 'askingCents' ? price(post!.askingCents) : post![key]}</p>
    </div>
  }
  return <section>
    <h2>Listing draft</h2>
    {!ready ? <>
      {state === 'Needs review' && <p role="alert">Review and correct or discard the old Facebook draft before using this revision.</p>}
      {state === 'Draft prepared' && <p>Check your saved Facebook drafts first. Resume the existing one to avoid a duplicate.</p>}
      <button disabled={busy} className="primary" onClick={() => void run(async active => {
        const updated = await call({ action: 'prepare', ...item, mode }, card)
        if (active()) prepared(updated)
      })}>{button}</button>
    </> : post && <>
      <small>Awaiting confirmation · Local pickup{post.area && ' · ' + post.area}</small>
      {mode === 'resume' && <p>Use the existing draft if you already started one.</p>}
      <a href={createItem} target="_blank" rel="noreferrer">Open Item for sale <ExternalLink /></a>
      {field('Title', 'title')}
      {field('Price', 'askingCents')}
      {field('Description', 'description')}
      <p>{post.category} · {post.condition}</p>
      <div className="photos">
        {Array.from({ length: post.count }, (_, index) =>
          <button key={index} disabled={busy} onClick={() => void run(async active => {
            const data = await call({ action: 'photo', ...item, index }, image)
            if (active()) download(item.sku, index, data.jpeg)
          })}><Download /> Photo {index + 1}{index === 0 && ' · Cover'}</button>)}
      </div>
      {notice && <p role="status">{notice}</p>}
      <p>Check category, condition, pickup, defects and photo order. Review any Meta AI edits. Choose <strong>Save draft</strong> and stop before publishing.</p>
      <details>
        <summary>Record reopened draft check</summary>
        <form onSubmit={e => {
          e.preventDefault()
          const form = new FormData(e.currentTarget)
          const trial = { minutes: Number(form.get('minutes')), corrections: String(form.get('corrections')), matches: form.has('matches') }
          void run(async active => {
            await call({ ...item, action: 'trial', trial }, ok)
            if (active()) done()
          })
        }}>
          <label>Minutes spent<input type="number" required min={1} max={1440} name="minutes" defaultValue={post.trial?.minutes} /></label>
          <label>Missing fields or corrections<textarea name="corrections" maxLength={500} defaultValue={post.trial?.corrections} /></label>
          <label className="check"><input type="checkbox" name="matches" defaultChecked={post.trial?.matches} /> Reopened draft matches the approved revision</label>
          <button disabled={busy}>Save check in Puter</button>
        </form>
      </details>
      <small>Only confirm a live listing URL in Puter after a separate decision to publish.</small>
    </>}
  </section>
}
