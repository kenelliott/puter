import { useEffect, useState } from 'react'
import { Copy, Pencil, RefreshCw } from 'lucide-react'
import type { z } from 'zod'
import { conversationRuntime } from '../../shared/conversation'
import { result, type Decision, type Selection } from '../../shared/edge'
import { price } from '../adapters/facebook/manual'
import { call, ok } from './client'
import { useTask } from './useTask'

type Props = { item: Selection; fail: (error: unknown) => void; preparing: boolean }

export function Reply({ item, fail, preparing }: Props) {
  const [buyer, setBuyer] = useState('')
  const [thread, setThread] = useState('')
  const [message, setMessage] = useState('')
  const [confirmed, confirm] = useState(false)
  const [answer, show] = useState<{ id: string; proposal: Decision; history: z.infer<typeof result>['history'] }>()
  const [edit, setEdit] = useState<string>()
  const [manual, takeOver] = useState(false)
  const [timeout, expired] = useState(false)
  const { busy, run, cancel, copy, notice } = useTask(fail)
  const context = { ...item, thread, buyer, confirmed: true as const }
  const valid = [thread, buyer].every(key => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(key))

  function reset() {
    cancel()
    show(undefined)
    setEdit(undefined)
    expired(false)
  }
  function changeThread() {
    reset()
    setMessage('')
    confirm(false)
    takeOver(false)
  }
  function suggest() {
    reset()
    const id = crypto.randomUUID()
    void run(async active => {
      await call({ ...context, action: 'suggest', provider: 'openai', message, id }, ok)
      // Allow time for the queue and the draft request. Check once more at the deadline.
      const deadline = Date.now() + conversationRuntime.jobTimeoutMs
      while (active()) {
        const { proposal, history } = await call({ ...context, action: 'result', id }, result)
        if (!active()) return
        if (proposal) {
          show({ id, proposal, history })
          return
        }
        const remaining = deadline - Date.now()
        if (remaining <= 0) break
        await new Promise(resolve => setTimeout(resolve, Math.min(1000, remaining)))
      }
      if (active()) expired(true)
    })
  }
  // Another window may have taken over the thread or pasted a newer message.
  useEffect(() => {
    if (!answer) return
    let active = true
    const timer = window.setInterval(() => {
      void call({ ...context, action: 'result', id: answer.id }, result).then(current => {
        if (active && current.proposal?.source !== answer.proposal.source) fail(409)
      }, error => { if (active) fail(error) })
    }, 6000)
    return () => { active = false; clearInterval(timer) }
  }, [answer, fail])
  const proposal = answer?.proposal
  return <details className="reply" open={!preparing}>
    <summary>Buyer reply</summary>
    <small>Reuse each buyer’s ID across threads. Remove contact details before pasting. Puter saves the message in Messages. OpenAI receives the asking price, private minimum, approved item facts, this message and up to four earlier buyer messages from this thread. It also receives a seven-day interest summary without other buyers’ messages or IDs. Check the draft for pricing mistakes and private details before copying.</small>
    <label>Buyer ID<input maxLength={64} value={buyer} onChange={e => { changeThread(); setBuyer(e.target.value) }} /></label>
    <label>Thread ID<input maxLength={64} value={thread} onChange={e => { changeThread(); setThread(e.target.value) }} /></label>
    {manual ? <p role="status">You took over this thread. Reply manually in Facebook.</p> : <>
      <label>Buyer message<textarea rows={3} maxLength={1500} value={message} onChange={e => { reset(); setMessage(e.target.value) }} /></label>
      <label className="check"><input type="checkbox" disabled={!valid} checked={confirmed}
        onChange={e => { reset(); confirm(e.target.checked) }} /> I checked the item, buyer and thread</label>
      <div className="bar">
        <button className="primary" disabled={busy || !confirmed || !message.trim()} onClick={suggest}>
          {busy ? 'Drafting…' : answer || timeout ? <><RefreshCw /> Retry</> : 'Suggest reply'}
        </button>
        <button disabled={!confirmed} onClick={() => {
          reset()
          void run(async active => {
            await call({ ...context, action: 'takeover' }, ok)
            if (active()) takeOver(true)
          })
        }}>Take over</button>
      </div>
      {timeout && <p role="alert">OpenAI request timed out. Retry or take over.</p>}
      {answer && proposal && <>
        {!!answer.history.length && <details>
          <summary>Earlier buyer messages</summary>
          {answer.history.map(entry => <p key={entry.id}>{entry.body}</p>)}
        </details>}
        <div className="meta">{proposal.intent} · {proposal.action}
          {proposal.itemCents && ' · $' + price(proposal.itemCents) + ' USD'}{proposal.fulfillment && ' · pickup'}
        </div>
        <small>Source {proposal.source}</small>
        {proposal.uncertainties.map(term => <p key={term} role="alert">{term}</p>)}
        {proposal.reply && <>
          {edit === undefined ? <p className="draft">{proposal.reply}</p> :
            <label>Edited reply<textarea rows={4} value={edit} onChange={e => { cancel(); setEdit(e.target.value) }} /></label>}
          <div className="bar">
            <button disabled={busy || !(edit ?? proposal.reply).trim()} onClick={() => void run(async active => {
              const current = await call({ ...context, action: 'result', id: answer.id }, result)
              if (current.proposal?.reply !== proposal.reply || current.proposal?.source !== proposal.source) throw 409
              if (active()) await copy(edit ?? proposal.reply!)
            })}><Copy /> Copy reply</button>
            {edit === undefined && <button onClick={() => setEdit(proposal.reply!)}><Pencil /> Edit</button>}
          </div>
        </>}
      </>}
      {notice && <p role="status">{notice}</p>}
    </>}
  </details>
}
