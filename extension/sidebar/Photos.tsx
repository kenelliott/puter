import { useEffect, useState, type DragEvent } from 'react'
import { Download, ImageUp } from 'lucide-react'
import { handoff, image, type Selection } from '../../shared/edge'
import { download, freshDrag } from '../adapters/facebook/manual'
import { addPhotos, downloadBatch, makePhoto, type Photo } from '../adapters/facebook/photos'
import { call } from './client'
import { useTask } from './useTask'

type Props = {
  item: Selection; count: number; checkedAt: number; fail: (error: unknown) => void
  onTransfer?: (photos: Photo[]) => void; transferStatus?: string
}

export function Photos({ item, count, checkedAt, fail, onTransfer, transferStatus }: Props) {
  const [photos, setPhotos] = useState<Photo[]>([])
  const [message, report] = useState('')
  const { busy, run } = useTask(fail)
  useEffect(() => {
    let active = true
    const loaded: Photo[] = []
    async function load() {
      for (let index = 0; index < count; index++) {
        const { jpeg } = await call({ ...item, action: 'photo', index }, image)
        if (!active) return
        loaded.push(makePhoto(jpeg, index))
        setPhotos([...loaded])
      }
    }
    void load().catch(error => { if (active) fail(error) })
    return () => {
      active = false
      for (const photo of loaded) URL.revokeObjectURL(photo.url)
    }
  }, [item, count, fail])

  const ready = photos.length === count && !busy
  function drag(e: DragEvent, selection: Photo[]) {
    if (!ready || !freshDrag(checkedAt)) {
      e.preventDefault()
      report('Wait for Puter to refresh before dragging.')
      return
    }
    try {
      if (!addPhotos(e.dataTransfer, selection)) throw new Error()
      report('Check the photos and cover on Facebook. If the drop fails, download the folder.')
    } catch {
      e.preventDefault()
      report('Edge could not attach the files. Use Download all photos.')
    }
  }
  async function recheck() {
    const current = await call({ ...item, action: 'post' }, handoff)
    if (current.count !== count) throw 409
  }

  function saveAll() {
    report('')
    void run(async active => {
      const folder = 'Puter/' + item.sku + '-r' + item.revision + '-' + crypto.randomUUID().slice(0, 8)
      const status = await downloadBatch(folder, photos, active, recheck)
      if (active()) report(status)
    })
  }
  return <div className="gallery">
    <div className="bar"><strong>Photos · {count}</strong><span>Click a photo to save it</span></div>
    <div className="photos">
      {photos.map((photo, index) => {
        const label = 'Photo ' + (index + 1) + (index === 0 ? ' · Cover' : '')
        return <button className="thumb" key={photo.url} title={label} aria-label={label} draggable={ready}
          onDragStart={event => drag(event, [photo])} disabled={busy}
          onClick={() => void run(async active => {
            await recheck()
            if (active()) download(item.sku, index, photo.url)
          })}>
          <img alt="" src={photo.url} draggable={false} />
          <span>{index === 0 ? 'Cover' : index + 1}</span>
        </button>
      })}
    </div>
    {photos.length < count && <small>Loading approved photos…</small>}
    <button className="primary" disabled={!ready || !onTransfer} onClick={() => {
      report('')
      onTransfer?.(photos)
    }}>
      <ImageUp /> Transfer all photos
    </button>
    <small>Uploads these photos to Facebook now. Start with an empty photo area.</small>
    {transferStatus && <small role="status">{transferStatus}</small>}
    <button className="download-batch" disabled={!ready} onClick={saveAll}>
      <Download /> {busy ? 'Saving…' : 'Download all photos'}
    </button>
    {message && <small role="status">{message}</small>}
  </div>
}
