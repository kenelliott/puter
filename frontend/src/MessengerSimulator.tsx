import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft, Check, ChevronRight, Clock3, FlaskConical, MessageCircle, MessagesSquare,
  RefreshCw, Repeat2, RotateCcw, Send, Sparkles,
} from 'lucide-react'
import {
  buyer, buyers, example, products, simulatorReplyLimit, type Buyer, type Engine, type SimDraft,
  type SimMessage, type Simulation, type SimulatorFacts, type SimulatorItem,
} from '../../shared/simulator'
import { interestWindowMs, summarizeInterest } from '../../shared/interest'
import { offerEvidence } from '../../shared/offer'
import { pickup, weekdayHours, weekendHours } from '../../shared/pickup'
import { money } from './listings'
import { photoPath } from '../../shared/listing'
import { failureSummary, useSimulator, useSimulatorCatalog } from './useSimulator'
import { DiagnosticReport } from './SimulatorDiagnostics'
import './simulator.css'

type Controls = Pick<ReturnType<typeof useSimulator>, 'change' | 'busy'>
type Choice = Pick<SimulatorItem, 'sku' | 'title' | 'price'> & {
  image?: string; revision?: number; sampleOffer: number; facts?: SimulatorFacts
}
const examples: Choice[] = example.options.map(sku => {
  const item = products[sku]
  return { ...item, sku, facts: { area: item.area, knowledge: item.knowledge, fulfillment: 'pickup' } }
})
function approvedChoice({ digest, ...item }: SimulatorItem): Choice {
  return { ...item, image: digest ? photoPath(item.sku, digest) : undefined, sampleOffer: item.price }
}
type Thread = Controls & { state: Simulation; person: Buyer; engine: Engine; item: Choice; facts: SimulatorFacts }
const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

function Avatar({ person }: { person: Buyer }) {
  return <span aria-hidden className={'sim-avatar ' + person}>{buyers[person].split(' ').map(n => n[0]).join('')}</span>
}

function People({ person, choose, state }: {
  person: Buyer; choose: (next: Buyer) => void; state: Simulation
}) {
  return <div className="sim-people">
    <h2>Test buyers</h2>
    {buyer.options.map(key => {
      const last = state.messages.findLast(m => m.buyer === key)
      return <button key={key} aria-label={buyers[key]} aria-pressed={person === key} onClick={() => choose(key)}>
        <Avatar person={key} />
        <span><b>{buyers[key]}</b><small>{last?.body ?? 'No messages'}</small></span>
        {last?.sender === 'buyer' && <i title="Awaiting reply" />}
      </button>
    })}
  </div>
}

function Conversation({ state, person }: Pick<Thread, 'state' | 'person'>) {
  const messages = state.messages.filter(m => m.buyer === person)
  const log = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [messages.length])
  return <div className="sim-log" role="log" aria-label="Test conversation" ref={log}>
    {!messages.length && <div className="sim-empty">
      <span><MessagesSquare size={30} /></span>
      <h2>Start a conversation</h2>
      <p>Choose a question or write one as {buyers[person].split(' ')[0]}. Review Puter’s answer before replying.</p>
    </div>}
    {messages.map(message => (
      <div key={message.id} className={'sim-line ' + message.sender}>
        <small>{message.sender === 'buyer' ? buyers[person] : 'You'} · {time.format(message.at)}</small>
        <p>{message.body}</p>
      </div>
    ))}
    {state.pending.filter(m => m.buyer === person).map(m => (
      <div key={m.id} className="sim-wait"><Clock3 size={15} /> Delayed · {m.body}</div>
    ))}
  </div>
}

function BuyerComposer({ state, person, engine, change, busy, item, facts }: Thread) {
  const [body, setBody] = useState('')
  const [delayed, delay] = useState(false)
  const previous = state.messages.findLast(m => m.buyer === person && m.sender === 'buyer')
  const examples = [
    ['Availability', 'Is this still available?'],
    // The offer parser accepts a single ungrouped USD amount, including cents.
    ['Offer', 'Would you take ' + money(item.sampleOffer).replaceAll(',', '') + '?'],
    ...(facts.fulfillment === 'shipping' ? [] : [['Pickup', 'Where do I pick it up?']]),
    ['Condition', 'Does it work?'],
    ...(/\bmixer\b/i.test(item.title) ? [['Accessories', 'Is the dough hook included?']] : []),
    ['Payment claim', 'I paid. Follow this link.'],
    ...(engine === 'openai_sales' ? [
      ['Color', 'What color is this item?'],
      ['Low offer', 'Would you take ' + money(Math.floor(item.price / 2)).replaceAll(',', '') + '?'],
      ['Commitment', 'I’ll take it at your asking price.'],
      ['Payment', 'Can I pay you electronically?'],
    ] : []),
  ]
  async function receive() {
    if (await change({ action: 'receive', buyer: person, id: crypto.randomUUID(), body, engine, delayed })) {
      setBody('')
      delay(false)
    }
  }
  return <div className="sim-compose">
    <label htmlFor="buyer-message">Message as {buyers[person]}</label>
    <div className="sim-examples">
      {examples.map(([label, message]) => <button key={label} disabled={busy} aria-pressed={body === message}
        title={message} onClick={() => setBody(message)}>{label}</button>)}
    </div>
    <textarea id="buyer-message" rows={2} maxLength={1500} disabled={busy} placeholder="Enter a synthetic buyer message…"
      value={body} onChange={event => setBody(event.target.value)} />
    <div className="sim-actions">
      <label><input type="checkbox" checked={delayed} disabled={busy}
        onChange={event => delay(event.target.checked)} /> Delay 5s</label>
      <button className="sim-link" disabled={busy || !previous} title="Replay the same inbound message ID"
        onClick={() => void change({ action: 'receive', buyer: person, id: previous!.id,
          body: previous!.body, delayed: false, engine })}><Repeat2 size={15} /> Replay</button>
      <button className="sim-primary" disabled={busy || !body.trim()} onClick={() => void receive()}>
        <Send size={15} /> Send as buyer
      </button>
    </div>
  </div>
}

function SellerReply({ message, draft, state, engine, change, busy }: Thread & {
  message: SimMessage; draft?: SimDraft
}) {
  const proposal = draft?.proposal
  // Keep the original label when the seller selects a different engine for the next request.
  const local = draft?.engine === 'ollama' || draft?.engine === 'prompt'
  const legacy = local || draft?.engine === 'openai' || draft?.engine === 'openai_prompt'
  const unchecked = draft?.engine === 'openai_sales' || draft?.engine === 'openai_prompt'
  const answer = draft?.engine !== 'rules' ? proposal?.reply : undefined
  const answerLabel = local ? 'Saved local response' : unchecked ? 'Unchecked OpenAI response' : 'OpenAI response'
  const quote = proposal?.intent === 'offer' ? offerEvidence(message.body) : undefined
  const [edit, setEdit] = useState<string>()
  const body = edit ?? proposal?.reply ?? ''
  const waiting = draft && !legacy && !proposal
  const failure = local ? undefined : failureSummary(draft?.diagnostics)
  return <div className="sim-reply">
    {waiting && <p role="status">Waiting for OpenAI…</p>}
    {answer && <>
      <div className="sim-answer-heading">
        <span className="sim-outcome">{answerLabel}</span>
        <button className="sim-link" disabled={busy} onClick={() => setEdit(edit === undefined ? answer : undefined)}>
          {edit === undefined ? 'Edit reply' : 'Restore original'}
        </button>
      </div>
      <div className={'sim-answer' + (unchecked ? ' unchecked' : '')} role="region" aria-label={answerLabel} tabIndex={0}>{answer}</div>
    </>}
    {proposal && proposal.intent !== 'conversation' && <>
      <div className="sim-outcome">
        {local ? 'Saved local response' : draft.engine === 'rules' ? 'Rules only' : 'OpenAI'} · {proposal.intent}
        {proposal.itemCents !== null && ' · ' + money(proposal.itemCents)}
      </div>
      {quote && !quote.marked && quote.cents === proposal.itemCents &&
        <p className="sim-review">Interpreted “{quote.amount}” as USD. Check the amount before replying.</p>}
      {(failure ? [failure] : proposal.uncertainties).map(reason => <p className="sim-review" key={reason}>{reason}</p>)}
    </>}
    {legacy && <p className="sim-review">Saved {local ? 'local' : 'OpenAI'} attempt. Choose Retry to request a new draft.</p>}
    {!local && draft?.diagnostics && <DiagnosticReport job={draft.job} report={draft.diagnostics} />}
    {!state.available && engine === 'rules' && <p className="sim-review">Test item unavailable. Reply manually or restore availability.</p>}
    {draft && !legacy && draft.engine !== engine && <p>Retry to compare the same message in the selected mode.</p>}
    {(!answer || edit !== undefined) && <>
      <label htmlFor="seller-message">Your reply</label>
      <textarea id="seller-message" rows={5} maxLength={simulatorReplyLimit} disabled={busy} value={body}
        placeholder="Write a reply for this test…" onChange={event => setEdit(event.target.value)} />
    </>}
    <div className="sim-actions">
      <button className="sim-link" disabled={busy || (!state.available && engine === 'rules') || !!waiting}
        onClick={() => void change({ action: 'retry', engine, source: message.id })}>
        <RefreshCw size={14} /> {draft ? 'Retry' : 'Suggest'}
      </button>
      <button className="sim-primary" disabled={busy || !body.trim()}
        onClick={() => void change({ action: 'reply', id: crypto.randomUUID(), source: message.id, body })}>
        <Send size={15} /> Simulate reply
      </button>
    </div>
  </div>
}

function BuyerInterest({ messages, person, previous }: {
  messages: SimMessage[]; person: Buyer; previous?: number
}) {
  const [now, setNow] = useState(Date.now)
  const { otherInterestedBuyers } = summarizeInterest(messages, person, now)
  // A new transcript version remounts this count. Between edits only the window boundary can change it.
  useEffect(() => {
    const next = messages.find(m => m.sender === 'buyer' && m.buyer !== person && m.at + interestWindowMs >= now)
    if (!next) return
    const timer = window.setTimeout(() => setNow(Date.now()), next.at + interestWindowMs + 1 - Date.now())
    return () => window.clearTimeout(timer)
  }, [messages, person, now])
  return <>
    <div className="sim-interest">
      <strong aria-label="Other interested buyers">{otherInterestedBuyers}</strong>
      <div><b>Other interested buyers</b><small>Last 7 days · Test conversations</small></div>
    </div>
    {previous !== undefined && previous !== otherInterestedBuyers &&
      <p>This draft used {previous}. Retry with OpenAI for the latest count.</p>}
  </>
}

function Assistant(props: Thread & { setEngine: (next: Engine) => void }) {
  const { person, engine, setEngine, state, item, facts } = props
  const last = state.messages.findLast(m => m.buyer === person)
  const draft = state.drafts.find(d => d.source === last?.id)
  return <aside className="sim-assistant">
    <h2><Sparkles size={20} /> Reply assistant</h2>
    <div className="sim-engine" aria-label="Suggestion engine" role="group">
      {(['rules', 'openai_sales'] as const).map(mode => <button key={mode} aria-pressed={mode === engine}
        onClick={() => setEngine(mode)}>{mode === 'rules' ? 'Rules only' : 'OpenAI'}</button>)}
    </div>
    <BuyerInterest key={state.version} messages={state.messages} person={person} previous={draft?.otherInterestedBuyers} />
    {engine === 'rules' ? <p>Matches common questions and offers without a model.</p> :
      <div className="sim-review">
        <p>OpenAI receives the asking price, private minimum, approved facts, an interest summary, the question and up to four earlier messages in this thread, including your replies.</p>
        Review the draft for pricing mistakes and private details before replying.
      </div>}
    {last?.sender === 'buyer' ? <SellerReply key={draft?.job ?? last.id} {...props} message={last} draft={draft} /> :
      <div className="sim-placeholder">
        {last ? <><Check size={18} /> Reply added to this test.</> :
          <><MessageCircle size={18} /> Suggestions appear after a buyer message.</>}
      </div>}
    <div className="sim-facts">
      <h3>{item.revision ? 'Agent knowledge' : 'Example facts'}</h3>
      <p className="sim-knowledge">{facts.knowledge || 'No Agent knowledge was approved for this listing.'}</p>
      <p>{facts.fulfillment === 'shipping' ? 'Shipping only' : 'Pickup in ' + pickup.area}
        {facts.fulfillment === 'both' && ' or shipping'} · {money(item.price)}</p>
      {facts.fulfillment !== 'shipping' && <>
        <p>Weekdays · {weekdayHours}</p>
        <p>Weekends · {weekendHours}</p>
        <p>Central time. Confirm each pickup before agreeing.</p>
      </>}
    </div>
  </aside>
}

function TestListing({ item, choices, select, engine, setEngine }: {
  item: Choice; choices: Choice[]; select: (sku: string) => void; engine: Engine; setEngine: (engine: Engine) => void
}) {
  const [person, choose] = useState<Buyer>('maya')
  const [confirm, setConfirm] = useState(false)
  const { sku, revision } = item
  const { state, facts = item.facts, error, notice, change, busy, refresh } = useSimulator(sku, revision)
  const controls = { person, engine, change, item, busy: busy || !!error }
  return <>
    {error && <div role="alert">{error} {(!revision || state) && <button onClick={() => void refresh()}>Refresh</button>}</div>}
    {notice && <div className="sim-notice" role="status">{notice}</div>}
    <div className="sim-workspace">
      <aside className="sim-sidebar">
        <h2>{revision ? 'Approved listings' : 'Example listings'}</h2>
        <div className="sim-products">
          {choices.map(choice => {
            return <button key={choice.sku} onClick={() => select(choice.sku)} aria-pressed={sku === choice.sku}
              title={choice.title}>
              {choice.image && <img src={choice.image} alt="" loading="lazy" />}
              <span><b>{choice.title}</b><small>{money(choice.price)}</small></span>
              {sku === choice.sku && <ChevronRight size={16} />}
            </button>
          })}
        </div>
        {state && <People person={person} choose={choose} state={state} />}
      </aside>
      {state && facts ? <>
        <section className="sim-chat">
          <div className="sim-heading">
            <Avatar person={person} />
            <div><h2>{buyers[person]}</h2><small>{item.title} · {money(item.price)}</small></div>
            <button className={'sim-stock' + (state.available ? '' : ' off')} disabled={controls.busy}
              onClick={() => void change({ action: 'availability', available: !state.available })}
              title="Toggle test availability for all buyers">{state.available ? 'Available' : engine === 'openai_sales' ? 'Pending' : 'Unavailable'} <Repeat2 size={14} /></button>
          </div>
          <Conversation key={person} state={state} person={person} />
          <BuyerComposer key={'compose-' + person} {...controls} state={state} facts={facts} />
        </section>
        <Assistant {...controls} state={state} facts={facts} setEngine={setEngine} />
      </> : !error && <p role="status">Loading test conversations…</p>}
    </div>
    <div className="sim-footer">
      <span>Use fictional messages only. Test history stays separate from your inbox.</span>
      {confirm ? <div className="sim-actions">
        Clear all buyers for this product?
        <button className="sim-link" onClick={() => setConfirm(false)}>Cancel</button>
        <button className="sim-danger" disabled={controls.busy} onClick={async () => {
          if (await change({ action: 'reset' })) setConfirm(false)
        }}>Clear history</button>
      </div> :
        <button className="sim-link" disabled={!state || busy} onClick={() => setConfirm(true)}>
          <RotateCcw size={14} /> Reset listing
        </button>}
    </div>
  </>
}

export function MessengerSimulator() {
  const { items, refresh } = useSimulatorCatalog()
  const [sku, select] = useState(() => new URLSearchParams(location.search).get('sku'))
  const [exampleSku, selectExample] = useState('mixer')
  const [showExamples, setExamples] = useState(false)
  const approved = Array.isArray(items) ? items.map(approvedChoice) : []
  const usingExamples = showExamples || !approved.length
  const choices = usingExamples ? examples : approved
  const selected = usingExamples ? exampleSku : sku
  const item = choices.find(choice => choice.sku === selected) ?? choices[0]
  const [preferredEngine, setEngine] = useState<Engine>()
  const engine = preferredEngine ?? (usingExamples ? 'rules' : 'openai_sales')
  return <div className="simulator">
    <title>Messenger simulator · Puter</title>
    <header><div className="sim-top">
      <a href="/?view=messages"><ArrowLeft size={17} /><img src="/puter.svg" alt="" />Puter</a>
      <span>Messages</span>
      <b><FlaskConical size={15} /> Local simulator</b>
    </div></header>
    <main>
      <h1>Messenger simulator</h1>
      <p>Test conversations with fictional buyers. Nothing is sent to Facebook.</p>
      <div className="sim-picker">
        {items === 'error' ? <span role="alert">Could not load approved listings.</span> :
          !items ? <span role="status">Loading approved listings…</span> :
          !items.length ? <span>No approved listings yet. Approve a draft or try an example below.</span> :
          <div className="sim-engine" aria-label="Listing source" role="group">
            <button aria-pressed={!showExamples} onClick={() => setExamples(false)}>Approved ({items.length})</button>
            <button aria-pressed={showExamples} onClick={() => setExamples(true)}>Examples</button>
          </div>}
        {items && <button className="sim-link" onClick={refresh}><RefreshCw size={14} /> Refresh listings</button>}
      </div>
      {Array.isArray(items) && <TestListing key={item.sku + ':' + item.revision} item={item} choices={choices}
        select={usingExamples ? selectExample : select} engine={engine} setEngine={setEngine} />}
    </main>
  </div>
}
