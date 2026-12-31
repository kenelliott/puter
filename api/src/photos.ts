import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import sharp from 'sharp'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { params } from './inventory.ts'
import { photoPath, type Workflow } from '../../shared/listing.ts'

export const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const fingerprint = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const photoParams = params.extend({ digest })
sharp.concurrency(2)

// Select a decoder from a small allowlist, never a user-provided filename or URL.
function format(data: Buffer) {
  if (data.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpeg'
  if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png'
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  if (/^ftyp(heic|heix|mif1|hevc|heif)$/.test(data.toString('latin1', 4, 12))) return 'heic'
  return null
}

type Pixels = { width: number; height: number; data: Uint8ClampedArray }

// HEVC decoding is CPU-bound. Keep it off the request thread and release the WASM heap after each photo.
function heicPixels(data: Buffer): Promise<Pixels | null> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./heic-worker.ts', import.meta.url), {
      workerData: data, stdout: true, stderr: true,
    })
    const timer = setTimeout(() => void worker.terminate(), 15_000)
    worker.once('message', resolve)
    worker.once('error', () => resolve(null))
    worker.once('exit', () => {
      clearTimeout(timer)
      resolve(null)
    })
  })
}

/** Only the resized metadata-free JPEG is ever served. Originals stay in PostgreSQL. */
export async function preview(data: Buffer): Promise<Buffer | null> {
  const codec = format(data)
  if (!codec) return null
  try {
    let image: ReturnType<typeof sharp>
    if (codec === 'heic') {
      const pixels = await heicPixels(data)
      if (!pixels) return null
      image = sharp(pixels.data, { raw: { width: pixels.width, height: pixels.height, channels: 4 } })
    } else {
      image = sharp(data, { limitInputPixels: 100_000_000, pages: 1 })
      const { format, width, height } = await image.metadata()
      if (format !== codec || width > 10_000 || height > 10_000) return null
    }
    // Sharp strips metadata by default. Apply EXIF orientation before losing it.
    const jpeg = await image.autoOrient().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 }).timeout({ seconds: 15 }).toBuffer()
    return jpeg.length <= 5_000_000 ? jpeg : null
  } catch {
    // Malformed images and decoder timeouts are invalid uploads. Never expose decoder diagnostics.
    return null
  }
}

/** Normalize a reviewed, ordered batch from a private operator stream without writing originals. */
export async function prepareCopies(input: unknown) {
  const images = z.array(z.string().max(16 * 1024 * 1024)).min(1).max(10).parse(input)
  const seen = new Set<string>()
  const copies: Buffer[] = []
  for (const encoded of images) {
    const original = Buffer.from(encoded, 'base64')
    const id = fingerprint(original)
    if (seen.has(id)) throw new Error('Duplicate photo')
    seen.add(id)
    const jpeg = await preview(original)
    if (!jpeg) throw new Error('Unsupported photo')
    copies.push(jpeg)
  }
  return copies
}

export function registerPhotos(app: FastifyInstance, pool: Pool) {
  const route = '/api/captures/:sku/photos/:digest'
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 12 * 1024 * 1024 },
    (_request, body, done) => done(null, body))
  app.get(route, async (request, reply) => {
    const { sku, digest } = photoParams.parse(request.params)
    const result = await pool.query('SELECT preview FROM item_photos WHERE sku=$1 AND digest=$2', [sku, digest])
    if (!result.rowCount) return reply.code(404).send({ error: 'Photo missing' })
    return reply.type('image/jpeg').header('cache-control', 'private, no-store')
      .header('cross-origin-resource-policy', 'same-origin').send(result.rows[0].preview)
  })
  app.put(route, { bodyLimit: 12 * 1024 * 1024 }, async (request, reply) => {
    const { sku, digest } = photoParams.parse(request.params)
    const data = request.body
    if (!Buffer.isBuffer(data) || fingerprint(data) !== digest) {
      return reply.code(400).send({ error: 'File does not match selected photo' })
    }
    const copy = await preview(data)
    if (!copy) return reply.code(400).send({ error: 'Invalid image or dimensions' })

    // Serialize completion across parallel uploads. The final insert and job enqueue commit together.
    const db = await pool.connect()
    try {
      await db.query('BEGIN')
      const { rows: [item] } = await db.query<{ workflow: Workflow; phase: string }>(
        'SELECT workflow, phase FROM items WHERE sku=$1 FOR UPDATE', [sku])
      if (!item?.workflow) {
        await db.query('ROLLBACK')
        return reply.code(404).send({ error: 'Capture missing' })
      }
      const photos = item.workflow.photos
      if (!photos.includes(digest)) {
        await db.query('ROLLBACK')
        return reply.code(409).send({ error: 'Photo outside selection' })
      }
      await db.query(`INSERT INTO item_photos VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [sku, digest, data, copy])
      const count = await db.query('SELECT 1 FROM item_photos WHERE sku=$1', [sku])
      if (item.phase === 'uploading' && count.rowCount === photos.length) {
        await db.query(`UPDATE items SET phase='analyzing', photo=$2 WHERE sku=$1`,
          [sku, photoPath(sku, photos[0])])
      }
      await db.query('COMMIT')
      return reply.code(204).send()
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally {
      db.release()
    }
  })
}
