import { useState } from 'react'
import { Alert, Button, IconButton, Skeleton, ThemeProvider, createTheme } from '@mui/material'
import {
  ArrowDownWideNarrow,
  CalendarDays,
  ChevronDown,
  CircleDollarSign,
  Grid2X2,
  LayoutGrid,
  List,
  MessageCircle,
  MessagesSquare,
  Package,
  Plus,
  RefreshCw,
  Search,
  Store,
  X,
} from 'lucide-react'
import { date, money, phaseNames, statuses, useResource, type Listing } from './listings'
import { MessengerSimulator } from './MessengerSimulator'
import { EdgeAccess } from './EdgeAccess'
import { ListingDialog, NewDraft } from './ListingDialog'
import { sampleListings, sampleProduct } from '../../shared/sampleListings'
import '@fontsource-variable/inter'
import './App.css'

const theme = createTheme({
  typography: {
    fontFamily: '"Inter Variable", sans-serif',
    button: { textTransform: 'none', fontWeight: 600 },
  },
  shape: { borderRadius: 10 },
  palette: { primary: { main: '#315ee8' }, text: { primary: '#162137' } },
})
const pages = { Listings: LayoutGrid, Messages: MessagesSquare, Sales: CircleDollarSign }
type Page = keyof typeof pages
const tabs = ['all', ...statuses]
const sorts = ['Newest first', 'Oldest first', 'Price: high to low', 'Price: low to high']

function displayPrice(item: Listing) {
  return item.status === 'sold' ? item.agreedCents : item.askingCents
}

function Platforms({ item }: { item: Listing }) {
  return (
    <span className="platforms">
      {item.channels.map((name) =>
        name === 'Facebook' ? (
          <span
            className="facebook"
            key={name}
            aria-label="Facebook Marketplace"
            title="Facebook Marketplace"
          >
            f
          </span>
        ) : (
          <span className="ebay" key={name} aria-label="eBay" title="eBay">
            <i>e</i>
            <i>b</i>
            <i>a</i>
            <i>y</i>
          </span>
        ),
      )}
    </span>
  )
}

function Card({ item, open }: { item: Listing; open: () => void }) {
  const count = item.threads.reduce((sum, thread) => sum + thread._count.messages, 0)
  return (
    <button className="product" onClick={open} aria-label={'Open ' + item.title}>
      <span className="cover">
        {item.photo ? <img src={item.photo} alt="" /> : <Package size={42} />}
        <span className={'status ' + item.status}>
          {item.phase && item.status === 'draft' ? phaseNames[item.phase] : item.status}
        </span>
      </span>
      <span className="summary">
        <span className="product-title">{item.title}</span>
        <span className="price-line">
          <strong>{money(displayPrice(item))}</strong>
          <Platforms item={item} />
        </span>
        <span className="meta">
          <CalendarDays size={15} />
          <time title={date(item.createdAt, true) + ' CT'}>{date(item.createdAt)}</time>
          <MessageCircle size={16} />
          {count}
        </span>
      </span>
    </button>
  )
}

type Inventory = { listings: Listing[]; openai?: boolean; comps?: boolean }

function App() {
  if (window.location.pathname === '/simulator/messenger') return <MessengerSimulator />
  const sample = sampleListings.find((item) => item.url === window.location.pathname + window.location.search)
  if (!sample) return <Dashboard />
  return (
    <main className="sample-listing">
      <title>{sample.source} · Puter</title>
      <img src={'/products/' + sampleProduct.image} alt={sampleProduct.alt} />
      <div>
        <small>{sample.source} · Simulated pricing research</small>
        <h1>{sampleProduct.brand} {sampleProduct.model} {sampleProduct.category}</h1>
        <strong>{sample.kind} {money(sample.price)}</strong>
        <p>{sample.condition} condition · Shipping {money(sample.shipping)}</p>
        <small>{sample.kind === 'Sold' ? 'Sold on' : 'Listed on'} <time>{sample.date}</time></small>
      </div>
    </main>
  )
}

function Dashboard() {
  const { result, refresh } = useResource<Inventory>('/api/listings')
  const [page, navigate] = useState<Page>(window.location.search === '?view=messages' ? 'Messages' : 'Listings')
  const [status, setStatus] = useState('all')
  const [query, search] = useState('')
  const [platform, setPlatform] = useState('All platforms')
  const [sort, setSort] = useState(sorts[0])
  const [list, setList] = useState(false)
  const [selected, open] = useState('')
  // Keep the disclosure fixed for this dialog while inventory updates arrive.
  const [creating, setCreating] = useState<{ openai: boolean; comps: boolean }>()

  const listings = result && result !== 'error' ? result.listings : []
  const messages = listings
    .flatMap((item) => item.threads.map((thread) => ({ item, thread, last: thread.messages[0] })))
    .sort((a, b) => Number(!!b.thread.reviewReason) - Number(!!a.thread.reviewReason) ||
      b.last.sentAt.localeCompare(a.last.sentAt))
  const unread = messages.filter((m) => m.last.unread).length
  const sales = listings.filter((item) => item.status === 'sold' || item.status === 'pending')
  const matches = listings.filter(
    (item) =>
      (platform === 'All platforms' || item.channels.some((c) => c === platform)) &&
      [item.title, item.sku, item.description].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  const visible = matches.filter((item) => status === 'all' || item.status === status)
  if (sort === sorts[1]) visible.reverse()
  if (sort === sorts[2] || sort === sorts[3]) {
    const direction = sort === sorts[2] ? -1 : 1
    visible.sort((a, b) => direction * ((displayPrice(a) ?? 0) - (displayPrice(b) ?? 0)))
  }
  function reset() {
    search('')
    setPlatform('All platforms')
    setStatus('all')
    setSort(sorts[0])
  }

  return (
    <ThemeProvider theme={theme}>
      <header>
        <div className="wrap top">
          <div className="brand">
            <img src="/puter.svg" alt="" />
            Puter
          </div>
          <nav>
            {(Object.keys(pages) as Page[]).map((name) => {
              const Icon = pages[name]
              return (
                <button
                  key={name}
                  aria-current={page === name ? 'page' : undefined}
                  onClick={() => navigate(name)}
                >
                  <Icon size={18} />
                  {name}
                  {name === 'Messages' && unread > 0 && <span className="unread">{unread}</span>}
                </button>
              )
            })}
          </nav>
          <div className="profile">
            <EdgeAccess />
            <IconButton aria-label="Refresh listings" onClick={refresh}>
              <RefreshCw size={18} />
            </IconButton>
            <span className="avatar" title="Alex Morgan · Demo seller">
              AM
            </span>
          </div>
        </div>
      </header>
      <main className="wrap">
        <div className="heading">
          <h1>{page}</h1>
          {page === 'Messages' && (
            <Button href="/simulator/messenger" variant="outlined" startIcon={<MessagesSquare size={17} />}>
              Messenger simulator
            </Button>
          )}
          {page === 'Listings' && (
            <Button
              className="add"
              variant="contained"
              disabled={!result || result === 'error'}
              disableElevation
              startIcon={<Plus size={20} />}
              onClick={() => setCreating({
                openai: !!result && result !== 'error' && result.openai === true,
                comps: !!result && result !== 'error' && result.comps === true,
              })}
            >
              New listing
            </Button>
          )}
        </div>
        {result === 'error' ? (
          <Alert severity="error" action={<Button onClick={refresh}>Retry</Button>}>
            Unable to load inventory.
          </Alert>
        ) : !result ? (
          <div className="grid">
            {tabs.map((key) => (
              <Skeleton key={key} variant="rounded" height={300} />
            ))}
          </div>
        ) : page === 'Listings' ? (
          <>
            <div className="tabs">
              {tabs.map((key) => (
                <button key={key} aria-pressed={status === key} onClick={() => setStatus(key)}>
                  {key === 'all'
                    ? 'All listings'
                    : key === 'draft'
                      ? 'Drafts'
                      : key[0].toUpperCase() + key.slice(1)}
                  <span>
                    {key === 'all' ? matches.length : matches.filter((l) => l.status === key).length}
                  </span>
                </button>
              ))}
            </div>
            <div className="tools">
              <label className="control search">
                <Search size={19} />
                <input
                  type="search"
                  placeholder="Search listings..."
                  aria-label="Search listings"
                  value={query}
                  onChange={(event) => search(event.target.value)}
                />
                {query && (
                  <button aria-label="Clear search" onClick={() => search('')}>
                    <X size={16} />
                  </button>
                )}
              </label>
              <label className="control select">
                <Store size={17} />
                <select
                  aria-label="Platform"
                  value={platform}
                  onChange={(event) => setPlatform(event.target.value)}
                >
                  <option>All platforms</option>
                  <option>Facebook</option>
                  <option>eBay</option>
                </select>
                <ChevronDown size={15} />
              </label>
              <label className="control select">
                <ArrowDownWideNarrow size={17} />
                <select
                  aria-label="Sort listings"
                  value={sort}
                  onChange={(event) => setSort(event.target.value)}
                >
                  {sorts.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
                <ChevronDown size={15} />
              </label>
              <div className="toggle">
                <button aria-label="Grid view" aria-pressed={!list} onClick={() => setList(false)}>
                  <Grid2X2 size={18} />
                </button>
                <button aria-label="List view" aria-pressed={list} onClick={() => setList(true)}>
                  <List size={20} />
                </button>
              </div>
            </div>
            <div className={list ? 'grid list' : 'grid'}>
              {visible.map((item) => (
                <Card key={item.sku} item={item} open={() => open(item.sku)} />
              ))}
            </div>
            {!visible.length && (
              <div className="empty">
                No matching listings. <Button onClick={reset}>Clear filters</Button>
              </div>
            )}
          </>
        ) : page === 'Messages' ? (
          <div className="rows">
            {messages.map(({ item, thread, last }) => (
              <button key={thread.id} onClick={() => open(item.sku)}>
                {item.photo ? <img src={item.photo} alt="" /> : <Package size={32} />}
                <span>
                  <strong>
                    {thread.buyer} · {item.title}
                  </strong>
                  {thread.reviewReason && <b>{thread.reviewReason} · </b>}
                  <small>
                    {thread.channel} · {last.body}
                  </small>
                </span>
                {last.unread && <i className="dot" aria-label="Unread" />}
                <time>{date(last.sentAt, true)}</time>
              </button>
            ))}
            {!messages.length && <div className="empty">No buyer conversations yet.</div>}
          </div>
        ) : (
          <div className="rows">
            {sales.map((item) => (
              <button key={item.sku} onClick={() => open(item.sku)}>
                {item.photo ? <img src={item.photo} alt="" /> : <Package size={32} />}
                <span>
                  <strong>{item.title}</strong>
                  <small>
                    {item.notes} {item.eventAt && date(item.eventAt, true)}
                  </small>
                </span>
                <span className={'status ' + item.status}>{item.status}</span>
                <strong>{money(item.agreedCents)}</strong>
              </button>
            ))}
            {!sales.length && <div className="empty">No pending or completed sales.</div>}
          </div>
        )}
      </main>
      {selected && <ListingDialog sku={selected} close={() => open('')} saved={refresh} />}
      {creating && (
        <NewDraft
          openai={creating.openai}
          comps={creating.comps}
          close={() => setCreating(undefined)}
          saved={(another) => {
            if (!another) setCreating(undefined)
            reset()
            setStatus('draft')
            refresh()
          }}
        />
      )}
    </ThemeProvider>
  )
}
export default App
