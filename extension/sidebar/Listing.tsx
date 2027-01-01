import { useEffect, useState, type DragEvent } from 'react'
import { Copy, GripVertical, ExternalLink, ClipboardPaste } from 'lucide-react'
import type { z } from 'zod'
import { card, handoff, type Card, type Selection } from '../../shared/edge'
import { facebookCategory } from '../../shared/facebook-categories'
import { createItem, freshDrag } from '../adapters/facebook/manual'
import { fillTab, listingFields, requestFormAccess } from '../adapters/facebook/form'
import { transferPhotos } from '../adapters/facebook/photo-transfer'
import type { Photo } from '../adapters/facebook/photos'
import { Photos } from './Photos'
import { call, ok } from './client'
import { useTask } from './useTask'

type Props = {
  item: Selection; tab: number; checkedAt: number; state: Exclude<Card['state'], 'Confirmed'>; ready: boolean
  prepared: (card: Card) => void; done: () => void; fail: (error: unknown) => void
}
type Field = keyof ReturnType<typeof listingFields>

const modes = {
  Ready: ['start', 'Prepare Facebook listing'],
  'Draft prepared': ['resume', 'Resume existing draft'],
  'Needs review': ['reconcile', 'I reconciled the previous draft'],
} as const

export function Listing({ item, tab, checkedAt, state, ready, prepared, done, fail }: Props) {
  const [post, setPost] = useState<z.infer<typeof handoff>>()
  const [lastCopy, setLastCopy] = useState<Field>()
  const [feedback, setFeedback] = useState('')
  const [photoResult, setPhotoResult] = useState<{ message: string; attempted: boolean }>()
  // This confirmation belongs only to this tab and revision. Edge's host grant can outlive both.
  const [authorized, confirmAccess] = useState(false)
  const { busy, run, copy, notice, clipboardBlocked } = useTask(fail)
  const [mode, button] = modes[state]
  const load = () => call({ ...item, action: 'post' }, handoff)
  useEffect(() => {
    if (ready) void run(async active => {
      const value = await load()
      if (active()) setPost(value)
    })
  }, [ready])
  function transfer(photos?: Photo[]) {
    void run(async active => {
      if (photos) setPhotoResult({ message: 'Transferring photos…', attempted: false })
      else setFeedback('')
      const granted = await requestFormAccess(authorized)
      if (!active()) return
      if (!granted) {
        if (photos) setPhotoResult({ message: 'Page access unavailable. Use Download all photos.', attempted: false })
        else setFeedback('Page access unavailable. Use the Copy buttons and paste each field.')
        return
      }
      // The permission prompt may have stayed open while this revision was replaced or paused.
      const current = await load()
      if (!active()) return
      if (photos && current.count !== photos.length) throw 409
      try {
        if (photos) {
          const result = await transferPhotos(tab, photos, active, authorized)
          if (active()) setPhotoResult(result)
        } else {
          const result = await fillTab(tab, current, item.sku, active, authorized)
          if (active()) setFeedback(result)
        }
      } catch {
        if (!active()) return
        if (photos) setPhotoResult({ message: 'Check Marketplace for partial uploads before adding photos manually.', attempted: true })
        else setFeedback('Check the page for partial changes. Complete any missing fields manually.')
      }
    })
  }

  function field(name: Field, value: string) {
    const sellerOnly = name === 'SKU'
    function drag(event: DragEvent) {
      if (busy || !freshDrag(checkedAt)) {
        event.preventDefault()
        setFeedback('Wait for the listing to refresh before dragging.')
        return
      }
      setFeedback('')
      event.dataTransfer.clearData()
      event.dataTransfer.effectAllowed = 'copy'
      event.dataTransfer.setData('text/plain', value)
    }
    return <div className="field" key={name}>
      <div className="bar">
        {sellerOnly ? <strong>SKU · Seller only</strong> :
          <strong draggable={!busy} onDragStart={drag}>
            <GripVertical />{name === 'Category' && !facebookCategory.safeParse(post?.category).success ? 'Category suggestion' : name}
          </strong>}
        <button disabled={busy} onClick={() => void run(async active => {
          setLastCopy(name)
          const fresh = listingFields(await load(), item.sku)[name]
          if (active()) await copy(fresh)
        })}><Copy /> Copy {sellerOnly ? 'SKU' : name.toLowerCase()}</button>
      </div>
      <p draggable={!sellerOnly && !busy && !clipboardBlocked} onDragStart={sellerOnly ? undefined : drag}>{value}</p>
      {name === 'Category' && value !== post?.category && <small>Product type · {post?.category}</small>}
      {lastCopy === name && notice && <small role="status">{notice}</small>}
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
      <div className="transfer">
        <label className="check"><input type="checkbox" disabled={busy} checked={authorized}
          onChange={event => confirmAccess(event.target.checked)} />
          I have documented permission for the Marketplace transfers I choose on this account.
        </label>
        <button className="primary fill" disabled={busy || !authorized} onClick={() => transfer()}>
          <ClipboardPaste /> Transfer all text
        </button>
        <small>Fills empty title, price, description and seller-only SKU fields. Selects the approved category and condition only when each has an exact match.</small>
        {feedback && <p role="status">{feedback}</p>}
      </div>
      <Photos item={item} count={post.count} checkedAt={checkedAt} fail={fail}
        onTransfer={authorized && !busy && !photoResult?.attempted ? transfer : undefined}
        transferStatus={photoResult?.message} />
      <div className="field-list">
        <small>Use Copy to paste individual fields. Check both dropdowns in Marketplace.</small>
        {Object.entries(listingFields(post, item.sku)).map(([name, value]) => field(name as Field, value))}
      </div>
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
