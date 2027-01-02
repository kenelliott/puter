import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, CircularProgress } from '@mui/material'
import { ArrowLeft, ArrowRight, Camera, Images, X } from 'lucide-react'
import { photoPath } from '../../shared/listing'
import { sampleProduct } from '../../shared/sampleListings'
import { FacebookCategoryOptions } from './FacebookCategory'
import type { Details } from './listings'
import './pipeline.css'

type Selection = { file: File; url: string }
const headers = { 'X-Puter-Client': 'local' }
const types = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif'

async function digest(file: File) {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('')
}

class UnreadablePhoto extends Error {}

async function send(sku: string, id: string, file: File, position: number) {
  const result = await fetch(photoPath(sku, id), {
    method: 'PUT', headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: file,
  })
  if (result.status === 400 && (await result.json())?.error === 'Invalid image or dimensions') {
    throw new UnreadablePhoto(`Photo ${position} could not be processed. Try a JPEG copy up to 10,000 pixels per side.`)
  }
  if (!result.ok) throw new Error('Upload failed')
}

function pickedFiles(files: FileList | null) {
  return Array.from(files ?? [])
}

type Props = {
  children: ReactNode
  done: (another: boolean) => void
  openai: boolean
  comps: boolean
  facebookCategory: string
  setFacebookCategory: (value: string) => void
}

export function Capture({ children, done, openai, comps, facebookCategory, setFacebookCategory }: Props) {
  const [files, setFiles] = useState<Selection[]>([])
  const [notes, setNotes] = useState('')
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [count, setCount] = useState(0)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const [requestId, setRequestId] = useState('')
  const urls = useRef(new Set<string>())
  useEffect(() => {
    const created = urls.current
    return () => created.forEach((url) => URL.revokeObjectURL(url))
  }, [])

  function arrange(next: Selection[]) {
    setFiles(next)
    setRequestId('')
    setError('')
    setSuccess(false)
    setChecked(false)
    setCount(0)
  }

  function add(added: File[]) {
    if (files.length + added.length > 10 || added.some((file) => file.size > 12 * 1024 * 1024)) {
      setError('Select up to 10 photos, 12 MB each.')
      return
    }
    arrange([...files, ...added.map((file) => {
      const url = URL.createObjectURL(file)
      urls.current.add(url)
      return { file, url }
    })])
  }

  function pick(input: HTMLInputElement) {
    add(pickedFiles(input.files))
    input.value = ''
  }

  async function sample() {
    setBusy(true)
    try {
      const response = await fetch('/products/' + sampleProduct.image)
      if (!response.ok) throw new Error('Sample missing')
      add([new File([await response.blob()], sampleProduct.image, { type: 'image/jpeg' })])
    } catch {
      setError('Sample unavailable. Try again or select a local example.')
    } finally {
      setBusy(false)
    }
  }

  function move(index: number, position: number) {
    const next = [...files]
    const [entry] = next.splice(index, 1)
    if (position >= 0) next.splice(position, 0, entry)
    else {
      URL.revokeObjectURL(entry.url)
      urls.current.delete(entry.url)
    }
    arrange(next)
  }

  async function generate(another: boolean) {
    setBusy(true)
    setError('')
    try {
      const photos = []
      for (const selection of files) photos.push(await digest(selection.file))
      if (new Set(photos).size !== photos.length) {
        setError('Remove duplicate photos before continuing.')
        return
      }
      const id = requestId || crypto.randomUUID()
      setRequestId(id)
      const response = await fetch('/api/captures', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, photos, notes, reviewed: checked, openai, compsPricing: comps,
          modelResearch: openai, facebookCategory: facebookCategory || undefined }),
      })
      if (response.status === 409) {
        setError('The analysis settings or draft changed. Reload and review the photos again.')
        return
      }
      if (!response.ok) throw new Error('Capture unavailable')
      const { sku } = await response.json()
      for (let i = count; i < files.length; i++) {
        await send(sku, photos[i], files[i].file, i + 1)
        setCount(i + 1)
      }
      if (another) {
        files.forEach(({ url }) => URL.revokeObjectURL(url))
        urls.current.clear()
        arrange([])
        setNotes('')
        setFacebookCategory('')
        setSuccess(true)
      }
      done(another)
    } catch (error) {
      setError(error instanceof UnreadablePhoto ? error.message :
        'Upload interrupted. Check the files and connection, then retry. Saved photos stay in Drafts.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="capture">
        {openai ? <strong>OpenAI image analysis &middot; {comps ? 'CompsAPI pricing' : 'Manual pricing'}</strong>
          : <Alert severity="warning">
            <strong>Local demo only.</strong> Image analysis is off. Only sample photos generate product details.
            Use synthetic photos here or enable image analysis and reload before adding a real product.
          </Alert>}
        <p>Choose photos of one item. The first photo is the cover.</p>
        <div className="pickers">
          <label><Camera size={22} />Take photos
            <input type="file" accept={types} capture="environment" onChange={(e) => pick(e.currentTarget)} disabled={busy} />
          </label>
          <label><Images size={22} />Choose from library
            <input type="file" accept={types} multiple onChange={(e) => pick(e.currentTarget)} disabled={busy} />
          </label>
        </div>
        {!openai && !files.length && <Button disabled={busy} onClick={() => void sample()}>Try sample photo</Button>}
        {success && <Alert severity="success">Photos saved. You can close this window or start another item.</Alert>}
        {error && <Alert severity="error">{error}</Alert>}
        {files.length > 0 && (
          <>
            <div className="photos">
              {files.map(({ file, url }, i) => (
                <div className="shot" key={url}>
                  <img src={url} alt={'Photo ' + (i + 1) + ' · ' + file.name} />
                  <button disabled={busy} className="drop" aria-label={'Remove photo ' + (i + 1)}
                    onClick={() => move(i, -1)}><X size={16} /></button>
                  <div>
                    <button disabled={busy || !i} aria-label={'Move photo ' + (i + 1) + ' left'}
                      onClick={() => move(i, i - 1)}><ArrowLeft size={16} /></button>
                    <button disabled={busy || !i} onClick={() => move(i, 0)}>
                      {i < count ? 'Saved' : i === 0 ? 'Cover' : 'Set cover'}
                    </button>
                    <button disabled={busy || i === files.length - 1} aria-label={'Move photo ' + (i + 1) + ' right'}
                      onClick={() => move(i, i + 1)}><ArrowRight size={16} /></button>
                  </div>
                </div>
              ))}
            </div>
            <label>Facebook category
              <select value={facebookCategory} disabled={busy} onChange={e => {
                setFacebookCategory(e.target.value)
                setRequestId('')
                setCount(0)
              }}>
                <FacebookCategoryOptions placeholder="Let the drafter choose" />
              </select>
            </label>
            <label>Public notes (optional)
              <textarea value={notes} rows={2} disabled={busy} maxLength={500}
                placeholder="Missing the original box"
                onChange={(e) => { setNotes(e.target.value); setChecked(false); setRequestId(''); setCount(0) }} />
            </label>
            {openai && <small>Keep the public model marking visible and cover serial numbers before uploading.</small>}
            <label className="tick">
              <input type="checkbox" checked={checked} disabled={busy} onChange={(e) => setChecked(e.target.checked)} />
              I checked photos and notes for faces, addresses and serial numbers.
              {openai ? ' I agree to send them to OpenAI for analysis and allow a manufacturer search using only the public brand and model for Agent knowledge.' : ' These are safe to share.'}
              {comps && ' I agree to share product search terms with CompsAPI for pricing and send sold titles and public product details to OpenAI for relevance scoring.'}
            </label>
            {busy ? <span role="status">Saving photos · {count} of {files.length}. Keep this window open.</span> :
              <>
                <Button disabled={!checked} variant="contained" onClick={() => void generate(false)}>
                  {requestId ? 'Retry upload' : 'Generate listing'}
                </Button>
                <Button disabled={!checked} onClick={() => void generate(true)}>Generate and add another item</Button>
              </>}
          </>
        )}
      </div>
      {!files.length && <><div className="manual-label">Or enter details manually</div>{children}</>}
    </>
  )
}

export function Resume({ item, reload }: { item: Details; reload: () => void }) {
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const remaining = item.workflow!.photos.filter((id) => !item.photos.some((photo) => photo.digest === id))

  async function resume(input: HTMLInputElement) {
    const files = pickedFiles(input.files)
    input.value = ''
    setBusy(true)
    try {
      let matched = false
      for (const file of files) {
        const id = await digest(file)
        if (!remaining.includes(id)) continue
        await send(item.sku, id, file, item.workflow!.photos.indexOf(id) + 1)
        matched = true
      }
      if (matched) reload()
      else setMessage('Choose the missing original photos for this item.')
    } catch (error) {
      setMessage(error instanceof UnreadablePhoto ? error.message + ' Start a new listing to use a different file.' :
        'Upload interrupted. Retry with the original files.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="capture">
      <strong>{item.photos.length} of {item.workflow!.photos.length} photos saved</strong>
      <div className="photos">
        {item.workflow!.photos.map((id, index) => (
          <div key={id} className="shot">
            {remaining.includes(id) ? <p>Missing photo {index + 1}</p> :
              <img alt={'Saved photo ' + (index + 1)} src={photoPath(item.sku, id)} />}
          </div>
        ))}
      </div>
      <p>{item.workflow!.notes}</p>
      {item.workflow!.openai && <Alert severity="info">This listing was reviewed for OpenAI image analysis.{item.workflow!.modelResearch && ' Public brand and model research is enabled.'}</Alert>}
      {message && <Alert severity="warning">{message}</Alert>}
      {busy ? <CircularProgress /> : <label>Retry missing photos
        <input type="file" accept={types} multiple onChange={(e) => void resume(e.currentTarget)} />
      </label>}
    </div>
  )
}
