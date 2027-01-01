import { useState, type FormEvent } from 'react'
import {
  Alert, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, TextField,
} from '@mui/material'
import { FacebookCategoryField } from './FacebookCategory'
import { ConditionField } from './Condition'
import { money, statuses, type Channel, type Details, type Status } from './listings'

const dollars = (value: number | null) => value === null ? '' : (value / 100).toFixed(2)
const priceInput = { min: '0.01', step: '0.01', max: '21474836.47' }

function availableStatuses(item: Details) {
  if (item.status === 'sold') return ['sold']
  if (item.status === 'pending') return ['pending', 'sold', 'removed']
  const canReserve = item.status === 'active' && !item.channels.includes('eBay')
  return statuses.filter((status) => status !== 'pending' || canReserve)
}

function Confirmation({ item, status }: { item: Details; status: Status }) {
  if (item.status === status) return null
  if (status === 'removed' && item.status === 'pending') {
    return <FormControlLabel control={<Checkbox required name="release" />}
      label="The pickup was cancelled and no payment was received." />
  }
  if (status !== 'pending' && status !== 'sold') return null
  return (
    <div className="terms">
      {item.status === 'pending' ? (
        <strong>Agreed price {money(item.agreedCents)}</strong>
      ) : (
        <TextField required name="agreed" label="Agreed price ($)" type="number"
          slotProps={{ htmlInput: priceInput }} defaultValue={dollars(item.askingCents)} />
      )}
      {status === 'pending' ? (
        <>
          <TextField required name="pickup" type="datetime-local" label="Pickup time"
            helperText={`On the hour or half hour · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { step: 1800 } }} />
          <FormControlLabel control={<Checkbox required name="agreedPickup" />}
            label="The buyer confirmed this price and pickup time." />
        </>
      ) : (
        <>
          <FormControlLabel control={<Checkbox required name="paid" />} label="I received payment." />
          <FormControlLabel control={<Checkbox required name="handedOver" />} label="I handed over the item." />
        </>
      )}
    </div>
  )
}

function confirmation(item: Details, status: Status, form: FormData) {
  if (item.status === status) return
  const agreedCents = item.agreedCents ?? Math.round(Number(form.get('agreed')) * 100)
  if (status === 'pending') {
    const pickupAt = new Date(String(form.get('pickup'))).toISOString()
    return { kind: 'pickup', agreedCents, pickupAt, agreed: form.has('agreedPickup') }
  }
  if (status === 'sold') {
    return { kind: 'sale', agreedCents, paid: form.has('paid'), handedOver: form.has('handedOver') }
  }
  if (item.status === 'pending') return { kind: 'release', unpaidAndCancelled: form.has('release') }
}

type Props = { item: Details; focusLink?: Channel; cancel: () => void; reload: () => void }

export function EditListing({ item, focusLink, cancel, reload }: Props) {
  const [status, setStatus] = useState(item.status)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const stale = error === 'stale'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const askingCents = form.get('price') ? Math.round(Number(form.get('price')) * 100) : null
    const evidence = confirmation(item, status, form)
    const floor = item.minimumCents ?? 0
    if ((askingCents ?? 0) < floor || (evidence?.agreedCents ?? floor) < floor) {
      setError('Set prices at or above the private minimum.')
      return
    }
    setSaving(true)
    setError('')
    try {
      const response = await fetch('/api/listings/' + encodeURIComponent(item.sku), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Puter-Client': 'local' },
        body: JSON.stringify({
          revision: item.revision,
          title: form.get('title'),
          description: form.get('description'),
          condition: form.get('condition') || undefined,
          facebookCategory: form.get('facebookCategory') || (item.facebookCategory ? '' : undefined),
          askingCents,
          status,
          facebookUrl: String(form.get('facebookUrl')).trim() || null,
          ebayUrl: String(form.get('ebayUrl')).trim() || null,
          confirmation: evidence,
        }),
      })
      if (response.ok) {
        reload()
      } else if (response.status === 409) {
        const reason = await response.json().catch(() => null)
        if (reason?.error === 'occupied') setError('That pickup time is taken. Choose another time.')
        else if (reason?.error === 'conflict') setError('This status conflicts with an existing listing or sale.')
        else setError('stale')
      } else {
        setError('Check the listing fields, direct item links and any pickup time.')
      }
    } catch {
      setError('Unable to save. Check your connection.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onClose={saving ? undefined : cancel} fullWidth maxWidth="sm" aria-label="Edit listing">
      <DialogTitle>Edit listing</DialogTitle>
      <DialogContent dividers>
        <form id="edit-listing" className="draft editor" onSubmit={submit}>
          <small>{item.sku} · Changes stay in Puter. Update each marketplace separately.</small>
          <TextField required name="title" label="Title" defaultValue={item.title}
            slotProps={{ htmlInput: { maxLength: 150 } }} />
          <FacebookCategoryField current={item.facebookCategory} />
          <ConditionField current={item.condition} />
          <TextField multiline minRows={3} maxRows={6} name="description" label="Description"
            defaultValue={item.description} slotProps={{ htmlInput: { maxLength: 5000 } }} />
          <div className="edit-row">
            <TextField name="price" type="number" label="Asking price ($)" defaultValue={dollars(item.askingCents)}
              required={status === 'active' || item.minimumCents !== null}
              helperText={item.minimumCents !== null && 'Private minimum ' + money(item.minimumCents)}
              slotProps={{ htmlInput: priceInput }} />
            <TextField select label="Status" value={status} disabled={item.status === 'sold'}
              onChange={(event) => setStatus(event.target.value as Status)}
              helperText={item.status === 'sold' && 'Completed sale'}
              slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}>
              {availableStatuses(item).map((option) => (
                <option key={option} value={option}>{option[0].toUpperCase() + option.slice(1)}</option>
              ))}
            </TextField>
          </div>
          <Confirmation key={status} item={item} status={status} />
          <div>
            <strong>Listing links</strong>
            <small>Use direct item URLs from facebook.com or ebay.com. Clear a field to remove its link.</small>
          </div>
          <TextField type="url" name="facebookUrl" label="Facebook Marketplace URL"
            autoFocus={focusLink === 'Facebook'}
            placeholder="https://www.facebook.com/marketplace/item/…" defaultValue={item.facebookUrl ?? ''} />
          <TextField type="url" name="ebayUrl" label="eBay URL"
            autoFocus={focusLink === 'eBay'}
            placeholder="https://www.ebay.com/itm/…" defaultValue={item.ebayUrl ?? ''} />
          {item.status === 'active' && item.channels.includes('eBay') && (
            <small>Local pickup reservations are unavailable while this item is listed on eBay.</small>
          )}
        </form>
      </DialogContent>
      {error && (
        <Alert severity="error" action={stale && <Button onClick={reload}>Reload listing</Button>}>
          {stale ? 'This listing changed. Reload to discard your edits and see the latest version.' : error}
        </Alert>
      )}
      <DialogActions>
        <Button disabled={saving} onClick={cancel}>Cancel</Button>
        <Button disabled={saving || stale} variant="contained" type="submit" form="edit-listing">
          Save changes
        </Button>
      </DialogActions>
    </Dialog>
  )
}
