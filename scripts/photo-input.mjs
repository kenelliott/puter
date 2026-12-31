import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// This opt-in check accepts a single reviewed folder. Never walk links or nested folders.
export function photoInput() {
  const downloads = join(homedir(), 'Downloads')
  const folder = join(downloads, 'test images')
  try {
    if (![downloads, folder].every((dir) => lstatSync(dir).isDirectory())) throw new Error()
    const names = readdirSync(folder)
      .filter((name) => !name.startsWith('.') && !/\.env\./i.test(name) && /\.jpe?g$/i.test(name))
      .sort()
    if (!names.length || names.length > 10) throw new Error()
    const images = names.map((name) => {
      const file = join(folder, name)
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 12 * 1024 * 1024) throw new Error()
      const bytes = readFileSync(file)
      if (bytes.length !== stat.size || bytes.subarray(0, 3).toString('hex') !== 'ffd8ff') throw new Error()
      return bytes.toString('base64')
    })
    return Buffer.from(JSON.stringify(images))
  } catch {
    throw new Error('Expected 1–10 regular JPEG test images, up to 12 MiB each, in Downloads/test images.')
  }
}
