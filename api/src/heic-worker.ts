import { parentPort, workerData } from 'node:worker_threads'
import decode from 'heic-decode'

// Prebuilt Sharp lacks the HEVC codec. libheif applies the container's orientation at decode time.
// Inspect dimensions before allocating a full RGBA frame and transfer only the primary image.
const images = await decode.all({ buffer: workerData })
try {
  const first = images[0]
  if (first.width <= 10_000 && first.height <= 10_000) {
    const pixels = await first.decode()
    parentPort!.postMessage(pixels, [pixels.data.buffer as ArrayBuffer])
  }
} finally {
  images.dispose()
}
