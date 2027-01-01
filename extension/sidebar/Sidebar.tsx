import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Pause, Play, RefreshCw, Search } from 'lucide-react'
import { catalog, image, pairingCode, type Card, type Catalog, type Selection } from '../../shared/edge'
import logo from '../../frontend/public/puter.svg?url'
import { price } from '../adapters/facebook/manual'
import { call, ok, reason, type Failure } from './client'
import { Listing } from './Listing'
import { Reply } from './Reply'

type Session = { catalog: Catalog; tab: number; checkedAt: number }
type FailureHandler = (error: unknown) => void

function Connect({ retry, fail, status }: { retry: () => void; fail: FailureHandler; status: Failure }) {
  const [code, setCode] = useState('')
  const [busy, working] = useState(false)
  return <section>
    <h2>Connect to Puter</h2>
    <p>Open <a href="http://127.0.0.1:5173/" target="_blank" rel="noreferrer">Puter</a> and choose Edge sidebar. Use this extension ID to create a one-time code.</p>
    <code>{chrome.runtime.id}</code>
    <form onSubmit={e => {
      e.preventDefault()
      working(true)
      void call({ action: 'pair', code }, ok).then(retry, error => {
        setCode('')
        working(false)
        fail(error)
      })
    }}>
      <label>Pairing code<input type="password" autoComplete="off" value={code} onChange={e => setCode(e.target.value.trim())} /></label>
      <button className="primary" disabled={busy || !pairingCode.safeParse(code).success}>Pair sidebar</button>
    </form>
    {status === 'Unavailable' && <p role="alert">Check the local development stack and retry.</p>}
    {status === 'Selection changed' && <p role="alert">Recheck the item and thread before continuing.</p>}
    <button onClick={retry}><RefreshCw /> Reconnect</button>
  </section>
}

function Cover({ item, fail }: { item: Selection; fail: FailureHandler }) {
  const [src, set] = useState('')
  useEffect(() => {
    let active = true
    void call({ ...item, action: 'cover' }, image).then(
      data => { if (active) set('data:image/jpeg;base64,' + data.jpeg) },
      error => { if (active) fail(error) },
    )
    return () => { active = false }
  }, [item.version, fail])
  return src ? <img className="cover" src={src} alt="" /> : <span className="cover" />
}

function select(item: Card, scope: string): Selection {
  const { sku, revision, version } = item
  return { sku, revision, version, scope }
}

function Summary({ card, scope, fail }: { card: Card; scope: string; fail: FailureHandler }) {
  return <>
    {!card.paused && <Cover item={select(card, scope)} fail={fail} />}
    <span className="info">
      <strong>{card.title}</strong>
      <small>{card.sku} · Rev {card.revision}</small>
      <span className="meta">${price(card.askingCents)} · {card.paused ? 'Paused' : card.state}</span>
    </span>
  </>
}

function Queue({ items, scope, choose, fail }: Catalog & { choose: (item: Card) => void; fail: FailureHandler }) {
  const [query, search] = useState('')
  const filtered = items.filter(i => (i.title + ' ' + i.sku).toLowerCase().includes(query.toLowerCase().trim()))
  return <>
    <h2>Facebook listings</h2>
    <label className="search"><Search /><input type="search" aria-label="Find item" placeholder="Search title or SKU"
      value={query} onChange={e => search(e.target.value)} /></label>
    {!items.length ? <p>Choose Facebook and enable the Edge sidebar when approving a listing in Puter.</p> :
      !filtered.length && <p>No matching items.</p>}
    {filtered.map(card => <button key={card.version} className="row"
      aria-label={card.title + ' ' + card.sku + ' · Rev ' + card.revision + ' · $' + price(card.askingCents) + ' · ' + (card.paused ? 'Paused' : card.state)}
      onClick={() => choose(card)}>
      <Summary card={card} scope={scope} fail={fail} />
    </button>)}
  </>
}

export function Sidebar() {
  const [session, setSession] = useState<Session>()
  const [failure, setFailure] = useState<Failure>()
  const [selections, setSelections] = useState<Map<number, Selection>>(new Map())
  const [prepared, setPrepared] = useState('')
  const epoch = useRef(0)
  const fail = useCallback((error: unknown) => {
    ++epoch.current
    setSession(undefined)
    setPrepared('')
    setSelections(new Map())
    setFailure(reason(error))
  }, [])
  const refresh = useCallback(async (reset = false) => {
    const ticket = ++epoch.current
    if (reset) {
      setSession(undefined)
      setFailure(undefined)
      setPrepared('')
    }
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      if (tab?.id === undefined) throw new Error()
      const data = await call({ action: 'catalog' }, catalog)
      if (ticket !== epoch.current) return
      setSession({ catalog: data, tab: tab.id, checkedAt: performance.now() })
      setFailure(undefined)
    } catch (error) {
      if (ticket === epoch.current) fail(error)
    }
  }, [fail])

  useEffect(() => {
    const change = () => { void refresh(true) }
    const clear = (id: number) => setSelections(prev => {
      const next = new Map(prev)
      next.delete(id)
      return next
    })
    const navigate = (id: number, info: { status?: string }) => {
      if (info.status === 'loading') {
        clear(id)
        if (session?.tab === id) change()
      }
    }
    chrome.tabs.onActivated.addListener(change)
    chrome.tabs.onUpdated.addListener(navigate)
    chrome.tabs.onRemoved.addListener(clear)
    return () => {
      chrome.tabs.onActivated.removeListener(change)
      chrome.tabs.onUpdated.removeListener(navigate)
      chrome.tabs.onRemoved.removeListener(clear)
    }
  }, [refresh, session?.tab])
  useEffect(() => {
    void refresh()
    return () => { ++epoch.current }
  }, [refresh])
  // Wait for each read to finish so a slow or stopped API cannot keep stale controls alive.
  useEffect(() => {
    if (!session) return
    const timer = window.setTimeout(() => void refresh(), 4000)
    return () => clearTimeout(timer)
  }, [session, refresh])

  const data = session?.catalog
  const selected = session && selections.get(session.tab)
  const current = data?.items.find(card => selected?.scope === data.scope && card.sku === selected.sku &&
    card.revision === selected.revision && card.version === selected.version)
  const status = failure ?? (!data ? 'Checking…' : data.paused ? 'Paused' : 'Connected')
  function choose(card?: Card, ready = false) {
    const { tab, catalog: { scope } } = session!
    setSelections(prev => {
      const next = new Map(prev)
      if (card) next.set(tab, select(card, scope))
      else next.delete(tab)
      return next
    })
    setPrepared(ready && card ? card.version : '')
    // Start rotates the version. Replace the card before mounting any more cover requests.
    if (ready && card) {
      setSession({ tab, checkedAt: performance.now(), catalog: { ...session!.catalog,
        items: session!.catalog.items.map(item => item.sku === card.sku ? card : item) } })
      void refresh()
    }
  }
  return <main>
    <header><img src={logo} alt="" /><h1>Puter</h1><span className="badge" data-state={status}>{status}</span></header>
    {failure && <Connect status={failure} retry={() => void refresh(true)} fail={fail} />}
    {data && <div className="bar">
      <button onClick={() => void refresh(true)}><RefreshCw /> Refresh</button>
      <button onClick={() => void call({ action: 'pause', paused: !data.paused, scope: data.scope }, ok)
        .then(() => refresh(true), fail)}>{data.paused ? <><Play /> Resume all</> : <><Pause /> Pause all</>}</button>
    </div>}
    {data?.paused && <p>All sidebar assistance is paused.</p>}
    {session && data && !data.paused && (!current || !selected ? <>
      {selected && <p role="alert">Selection changed. Check the revision and choose again.</p>}
      <Queue {...data} choose={choose} fail={fail} />
    </> : <div key={session.tab + current.version}>
      <div className="bar">
        <button onClick={() => choose()}><ArrowLeft /> All items</button>
        <button onClick={() => void call({ ...selected, action: 'pauseItem', paused: !current.paused }, ok)
          .then(() => { choose(); void refresh(true) }, fail)}>{current.paused ? 'Resume item' : 'Pause item'}</button>
      </div>
      <section className="row"><Summary card={current} scope={data.scope} fail={fail} /></section>
      {!current.paused && <>
        {current.state !== 'Confirmed' && <Listing item={selected} tab={session.tab} checkedAt={session.checkedAt} state={current.state} ready={current.version === prepared}
          prepared={card => choose(card, true)} done={() => { choose(); void refresh(true) }} fail={fail} />}
        <Reply item={selected} fail={fail} preparing={current.version === prepared} />
      </>}
    </div>)}
    <footer>Manual Facebook workflow · Keep Facebook notifications on.</footer>
  </main>
}
