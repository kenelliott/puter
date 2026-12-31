import { json } from 'node:stream/consumers'
import { prepareCopies } from '../src/photos.ts'
import { visionRequest } from '../src/vision.ts'

/** Exercise the worker's real decoder and request builder without persistence or inference. */
export async function checkPhotos(input: unknown) {
  const copies = await prepareCopies(input)
  const request = visionRequest(copies, '')
  return {
    images: request.input[0].content.length - 1,
    normalizedBytes: copies.reduce((sum, photo) => sum + photo.length, 0),
    requestBytes: Buffer.byteLength(JSON.stringify(request)),
  }
}

if (import.meta.main) {
  try {
    if (process.env.PUTER_TARGET !== 'test') throw new Error()
    console.log('Offline photo check', JSON.stringify(await checkPhotos(await json(process.stdin))))
  } catch {
    // Parser errors can contain image data. Never log raw errors or payloads.
    console.error('Offline photo check failed. Check the file count, format, dimensions and duplicates.')
    process.exitCode = 1
  }
}
