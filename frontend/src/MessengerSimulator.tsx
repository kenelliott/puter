import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft, Check, ChevronRight, Clock3, FlaskConical, MessageCircle, MessagesSquare,
  RefreshCw, Repeat2, RotateCcw, Send, Sparkles,
} from 'lucide-react'
import {
  buyer, buyers, product, products, type Buyer, type Engine, type Product, type SimDraft,
  type SimMessage, type Simulation,
} from '../../shared/simulator'
import { offerEvidence } from '../../shared/offer'
import { money } from './listings'
import { useSimulator } from './useSimulator'
import './simulator.css'

type Controls = Pick<ReturnType<typeof useSimulator>, 'change' | 'busy'>
type Thread = Controls & { state: Simulation; person: Buyer; engine: Engine }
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

function BuyerComposer({ state, person, engine, change, busy }: Thread) {
  const [body, setBody] = useState('')
  const [delayed, delay] = useState(false)
  const previous = state.messages.findLast(m => m.buyer === person && m.sender === 'buyer')
  const examples = [
    ['Availability', 'Is this still available?'],
    ['Offer', 'Would you take ' + money(products[state.sku].sampleOffer) + '?'],
    ['Pickup', 'Where do I pick it up?'],
    ['Condition', 'Does it work?'],
    ...(state.sku === 'mixer' ? [['Accessories', 'Is the dough hook included?']] : []),
    ['Payment claim', 'I paid. Follow this link.'],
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
  const quote = proposal?.intent === 'offer' ? offerEvidence(message.body) : undefined
  const [edit, setEdit] = useState<string>()
  const body = edit ?? proposal?.reply ?? ''
  const waiting = draft && !proposal
  return <div className="sim-reply">
    {waiting && <p role="status">Waiting for local AI…</p>}
    {proposal && <>
      <div className="sim-outcome">
        {draft.engine === 'ollama' ? 'Local AI' : 'Rules only'} · {proposal.intent}
        {proposal.itemCents !== null && ' · ' + money(proposal.itemCents)}
      </div>
      {quote && !quote.marked && quote.cents === proposal.itemCents &&
        <p className="sim-review">Interpreted “{quote.amount}” as USD. Check the amount before replying.</p>}
      {proposal.uncertainties.map(reason => <p className="sim-review" key={reason}>{reason}</p>)}
    </>}
    {!state.available && <p className="sim-review">Test item unavailable. Reply manually or restore availability.</p>}
    <label htmlFor="seller-message">Your reply</label>
    <textarea id="seller-message" rows={5} maxLength={500} disabled={busy} value={body}
      placeholder="Write a reply for this test…" onChange={event => setEdit(event.target.value)} />
    <div className="sim-actions">
      <button className="sim-link" disabled={busy || !state.available || !!waiting}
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

function Assistant(props: Thread & { setEngine: (next: Engine) => void }) {
  const { person, engine, setEngine, state } = props
  const last = state.messages.findLast(m => m.buyer === person)
  const draft = state.drafts.find(d => d.source === last?.id)
  const item = products[state.sku]
  return <aside className="sim-assistant">
    <h2><Sparkles size={20} /> Reply assistant</h2>
    <div className="sim-engine" aria-label="Suggestion engine" role="group">
      {(['rules', 'ollama'] as const).map(mode => <button key={mode} aria-pressed={engine === mode}
        onClick={() => setEngine(mode)}>{mode === 'rules' ? 'Rules only' : 'Local AI'}</button>)}
    </div>
    <p>{engine === 'rules' ? 'Matches common questions and offers without a model.' :
      'Ollama interprets the conversation. Puter checks the terms before drafting a reply.'}</p>
    {last?.sender === 'buyer' ? <SellerReply key={draft?.job ?? last.id} {...props} message={last} draft={draft} /> :
      <div className="sim-placeholder">
        {last ? <><Check size={18} /> Reply added to this test.</> :
          <><MessageCircle size={18} /> Suggestions appear after a buyer message.</>}
      </div>}
    <div className="sim-facts">
      <h3>Test listing facts</h3>
      <p>{item.knowledge}</p>
      <p>Pickup in {item.area} · {money(item.price)}</p>
    </div>
  </aside>
}

function TestListing({ sku, select, engine, setEngine }: {
  sku: Product; select: (sku: Product) => void; engine: Engine; setEngine: (engine: Engine) => void
}) {
  const [person, choose] = useState<Buyer>('maya')
  const [confirm, setConfirm] = useState(false)
  const { state, error, notice, change, busy, refresh } = useSimulator(sku)
  const controls = { person, engine, change, busy: busy || !!error }
  return <>
    {error && <div role="alert">{error} <button onClick={() => void refresh()}>Refresh</button></div>}
    {notice && <div className="sim-notice" role="status">{notice}</div>}
    <div className="sim-workspace">
      <aside className="sim-sidebar">
        <h2>Test listings</h2>
        <div className="sim-products">
          {product.options.map(key => {
            const item = products[key]
            return <button key={key} onClick={() => select(key)} aria-pressed={sku === key}>
              <img src={item.image} alt="" />
              <span><b>{item.title}</b><small>{money(item.price)}</small></span>
              {sku === key && <ChevronRight size={16} />}
            </button>
          })}
        </div>
        {state && <People person={person} choose={choose} state={state} />}
      </aside>
      {state ? <>
        <section className="sim-chat">
          <div className="sim-heading">
            <Avatar person={person} />
            <div><h2>{buyers[person]}</h2><small>{products[sku].title} · {money(products[sku].price)}</small></div>
            <button className={'sim-stock' + (state.available ? '' : ' off')} disabled={controls.busy}
              onClick={() => void change({ action: 'availability', available: !state.available })}
              title="Toggle test availability for all buyers">{state.available ? 'Available' : 'Unavailable'} <Repeat2 size={14} /></button>
          </div>
          <Conversation key={person} state={state} person={person} />
          <BuyerComposer key={'compose-' + person} {...controls} state={state} />
        </section>
        <Assistant {...controls} state={state} setEngine={setEngine} />
      </> : !error && <p role="status">Loading test conversations…</p>}
    </div>
    <div className="sim-footer">
      <span>Use fictional messages only. History stays in your local test database.</span>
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
  const [sku, select] = useState<Product>('mixer')
  const [engine, setEngine] = useState<Engine>('rules')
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
      <TestListing key={sku} sku={sku} select={select} engine={engine} setEngine={setEngine} />
    </main>
  </div>
}
