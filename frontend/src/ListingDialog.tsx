import { lazy, Suspense, useState, type FormEvent } from 'react'
import {
  Alert,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  TextField,
} from '@mui/material'
import { ExternalLink, Link2, MessageSquare, Pencil, Plus, Trash2, X } from 'lucide-react'
import { date, money, phaseNames, processing, useResource, type Channel, type Details } from './listings'
import { FacebookCategoryField } from './FacebookCategory'
import { ConditionField } from './Condition'
import { conditionChoice, defaultListingCondition } from '../../shared/review'
import { EditListing } from './EditListing'
import { Capture, Resume } from './Capture'

const ReviewListing = lazy(async () => ({ default: (await import('./ReviewListing')).ReviewListing }))
const Gallery = lazy(async () => ({ default: (await import('./ReviewListing')).Gallery }))

type Close = { close: () => void }

function Heading({ title, close, edit, remove }: Close & { title: string; edit?: () => void; remove?: () => void }) {
  return (
    <DialogTitle className="heading">
      <span className="dialog-heading">{title}</span>
      {edit && (
        <Button className="edit-action" aria-label="Edit listing" onClick={edit}>
          <Pencil size={16} /><span>Edit listing</span>
        </Button>
      )}
      {remove && (
        <IconButton aria-label="Delete listing" title="Delete listing" color="error" onClick={remove}>
          <Trash2 size={19} />
        </IconButton>
      )}
      <IconButton aria-label="Close" onClick={close}>
        <X size={20} />
      </IconButton>
    </DialogTitle>
  )
}

function DeleteListing({ item, cancel, deleted }: { item: Details; cancel: () => void; deleted: () => void }) {
  const [state, setState] = useState<'ready' | 'deleting' | 'changed' | 'error'>('ready')
  const busy = state === 'deleting'

  async function confirm() {
    setState('deleting')
    const version = new URLSearchParams({ revision: String(item.revision), createdAt: item.createdAt })
    try {
      const response = await fetch('/api/listings/' + encodeURIComponent(item.sku) + '?' + version, {
        method: 'DELETE', headers: { 'X-Puter-Client': 'local' },
      })
      // A retry after a lost response may find the listing already gone.
      if (response.status === 204 || response.status === 404) deleted()
      else setState(response.status === 409 ? 'changed' : 'error')
    } catch {
      setState('error')
    }
  }

  return (
    <Dialog open fullWidth maxWidth="xs" aria-labelledby="delete-title" aria-describedby="delete-impact"
      onClose={busy ? undefined : cancel}>
      <DialogTitle id="delete-title">Delete listing?</DialogTitle>
      <DialogContent>
        <DialogContentText id="delete-impact" sx={{ overflowWrap: 'anywhere' }}>
          This permanently deletes <strong>{item.title}</strong> ({item.sku}) from Puter, including its photos,
          notes and buyer conversations. {item.status === 'sold' && 'The sale will also disappear from Sales. '}
          This cannot be undone.
        </DialogContentText>
        {processing(item.phase) && <DialogContentText sx={{ mt: 1 }}>Requests already sent may still finish.</DialogContentText>}
        <DialogContentText sx={{ mt: 1 }}>Any eBay or Facebook Marketplace posts will stay live.</DialogContentText>
        {state === 'changed' && <Alert severity="warning" sx={{ mt: 2 }}>
          This listing changed. Close and reopen it to review the latest version before deleting.
        </Alert>}
        {state === 'error' && <Alert severity="error" sx={{ mt: 2 }}>
          Unable to confirm deletion. Check your connection and try again.
        </Alert>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button autoFocus disabled={busy} onClick={cancel}>Cancel</Button>
        <Button variant="contained" color="error" disableElevation disabled={busy || state === 'changed'} onClick={confirm}>
          {busy ? 'Deleting…' : 'Delete permanently'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

function MarketplaceLinks({ item, add }: { item: Details; add: (channel: Channel) => void }) {
  const marketplaces = [
    { channel: 'Facebook', name: 'Facebook Marketplace', url: item.facebookUrl },
    { channel: 'eBay', name: 'eBay', url: item.ebayUrl },
  ] as const
  return (
    <section className="listing-links" aria-label="Marketplace links">
      <h3><Link2 size={18} /> Marketplace links</h3>
      {marketplaces.map(({ channel, name, url }) =>
        url ? (
          <a key={channel} href={url} target="_blank" rel="noopener noreferrer" aria-label={name}>
            {name}
            <span>Open listing <ExternalLink size={15} /></span>
          </a>
        ) : (
          <button key={channel} onClick={() => add(channel)} aria-label={`Add ${name} link`}>
            {name}
            <span><Plus size={16} /> Add link</span>
          </button>
        ),
      )}
    </section>
  )
}

function Conversations({ item }: { item: Details }) {
  return <>
    <h3>
      <MessageSquare size={18} /> Buyer conversations
    </h3>
    {!item.threads.length && <p>No messages yet.</p>}
    {item.threads.map((thread) => (
      <section className="thread" key={thread.id}>
        <strong>
          {thread.buyer} · {thread.channel}
        </strong>
        {thread.reviewReason && <p>{thread.reviewReason}</p>}
        {thread.messages.map((message) => (
          <div key={message.id} className={'bubble ' + message.sender}>
            {message.body}
            <small>
              {message.sender === 'seller' ? 'You' : thread.buyer} · {date(message.sentAt, true)} CT
            </small>
          </div>
        ))}
      </section>
    ))}
  </>
}

export function ListingDialog({ sku, close, saved }: Close & { sku: string; saved: () => void }) {
  const [editing, setEditing] = useState<Channel | 'details' | null>(null)
  // Hold the version the seller chose even if a socket refresh changes the underlying listing.
  const [deleting, setDeleting] = useState<Details>()
  const { result: item, refresh } = useResource<Details>('/api/listings/' + encodeURIComponent(sku), sku,
    (current) => !editing && (!current.workflow || current.phase === 'published' ||
      current.phase === 'uploading' || processing(current.phase)))
  const remove = item && item !== 'error' && item.status !== 'pending' ? () => setDeleting(item) : undefined
  const confirmation = deleting && (
    <DeleteListing item={deleting} cancel={() => setDeleting(undefined)} deleted={() => { close(); saved() }} />
  )
  function reload() {
    setEditing(null)
    refresh()
    saved()
  }
  if (item && item !== 'error' && item.workflow && item.phase && item.phase !== 'published') {
    return (
      <Dialog open onClose={close} fullWidth maxWidth="sm" aria-label="Review listing">
        <Heading title="Review listing" close={close} remove={remove} />
        {confirmation}
        <DialogContent>
          {item.phase === 'uploading' ? <Resume item={item} reload={reload} /> :
            processing(item.phase) ? <p role="status">{phaseNames[item.phase]} · Photos saved. You can close this window.</p> :
              <Suspense fallback={<CircularProgress />}><ReviewListing item={item} reload={reload} /></Suspense>}
          {item.threads.length > 0 && <Conversations item={item} />}
        </DialogContent>
      </Dialog>
    )
  }
  if (editing && item && item !== 'error') {
    return (
      <EditListing
        item={item}
        focusLink={editing === 'details' ? undefined : editing}
        cancel={() => setEditing(null)}
        reload={reload}
      />
    )
  }
  return (
    <Dialog open onClose={close} fullWidth maxWidth="sm" aria-label="Listing details">
      <Heading
        title="Listing details"
        close={close}
        edit={item && item !== 'error' ? () => setEditing('details') : undefined}
        remove={remove}
      />
      {confirmation}
      <DialogContent>
        {!item ? (
          <CircularProgress />
        ) : item === 'error' ? (
          <Alert severity="error" action={<Button onClick={refresh}>Retry</Button>}>
            Unable to load this listing.
          </Alert>
        ) : (
          <>
            <div className="detail">
              {item.workflow ? (
                <Suspense fallback={<CircularProgress />}><Gallery item={item} /></Suspense>
              ) : item.photo && <img src={item.photo} alt={item.title} />}
              <div>
                <span className={'status ' + item.status}>{item.status}</span>
                <h2>{item.title}</h2>
                <strong>{money(item.askingCents)}</strong>
                <p>Minimum {money(item.minimumCents)}</p>
              </div>
            </div>
            <MarketplaceLinks item={item} add={setEditing} />
            <p className="description">{item.description}</p>
            <div className="facts">
              <span>
                {item.sku} · {conditionChoice(item.condition) || item.condition || 'Condition not set'}
              </span>
              {item.facebookCategory && <span>{item.facebookCategory}</span>}
              <span>
                {item.channels.join(' & ') || 'Unpublished'} · Created {date(item.createdAt, true)} CT
              </span>
              {item.eventAt && (
                <strong>
                  {item.status === 'pending' ? 'Pickup' : item.status === 'sold' ? 'Sold' : 'Removed'}{' '}
                  {date(item.eventAt, true)} CT
                  {item.agreedCents && ' · ' + money(item.agreedCents)}
                </strong>
              )}
              {item.notes && <span>{item.notes}</span>}
              {item.status === 'pending' && <span>Resolve the pickup in Edit listing before deleting this listing.</span>}
            </div>
            <Conversations item={item} />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function NewDraft({ close, saved, openai, comps }: Close & {
  saved: (another: boolean) => void; openai: boolean; comps: boolean
}) {
  const [state, setState] = useState('')
  const [facebookCategory, setFacebookCategory] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const cents = (name: string) => Math.round(Number(form.get(name)) * 100) || null
    const askingCents = cents('price')
    const minimumCents = cents('floor')
    if (minimumCents && minimumCents > (askingCents ?? 0)) {
      setState('Set an asking price at or above the minimum.')
      return
    }
    setState('saving')
    try {
      const response = await fetch('/api/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Puter-Client': 'local' },
        body: JSON.stringify({
          sku: String(form.get('sku')).trim().toUpperCase(),
          title: form.get('title'),
          description: form.get('description'),
          condition: form.get('condition') || undefined,
          facebookCategory: facebookCategory || undefined,
          askingCents,
          minimumCents,
        }),
      })
      if (!response.ok) {
        setState(response.status === 409 ? 'That SKU already exists.' : 'Check the listing fields.')
        return
      }
      saved(false)
    } catch {
      setState('Unable to save. Check your connection.')
    }
  }
  return (
    <Dialog open onClose={close} fullWidth maxWidth="xs" aria-label="New listing">
      <Heading title="New listing" close={close} />
      <DialogContent>
        <Capture done={saved} openai={openai} comps={comps}
          facebookCategory={facebookCategory} setFacebookCategory={setFacebookCategory}>
        <form className="draft" onSubmit={submit}>
          <TextField required name="title" label="Title" slotProps={{ htmlInput: { maxLength: 150 } }} />
          <TextField
            required
            name="sku"
            label="SKU"
            helperText="Letters, numbers, underscores and hyphens"
          />
          <FacebookCategoryField current={facebookCategory} onChange={setFacebookCategory} />
          <ConditionField current={defaultListingCondition} />
          <TextField multiline rows={3} name="description" label="Description" />
          {['price', 'floor'].map((name) => (
            <TextField
              key={name}
              name={name}
              type="number"
              label={name === 'price' ? 'Asking price ($)' : 'Private minimum ($)'}
              slotProps={{ htmlInput: { min: '0.01', step: '0.01' } }}
            />
          ))}
          {state && state !== 'saving' && <Alert severity="error">{state}</Alert>}
          <Button disabled={state === 'saving'} variant="contained" type="submit">
            Save draft
          </Button>
        </form>
        </Capture>
      </DialogContent>
    </Dialog>
  )
}
