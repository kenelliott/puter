import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { sourceVersion, watchService } from './dev-watch.ts'

test('tracks additions, replacements and deletions in either source tree', () => {
  const dir = mkdtempSync('watch-test-')
  const file = join(dir, 'example.ts')
  const ignored = join(dir, 'example.txt')
  try {
    writeFileSync(ignored, 'ignored')
    assert.equal(sourceVersion([dir]), '')
    writeFileSync(file, 'one')
    const version = sourceVersion([dir])
    assert.ok(version)
    writeFileSync(file, 'longer')
    assert.notEqual(sourceVersion([dir]), version)
    unlinkSync(file)
    assert.equal(sourceVersion([dir]), '')
  } finally {
    unlinkSync(ignored)
    rmdirSync(dir)
  }
})

// Only simulate process lifecycle events. No API, worker, Docker or network access.
function simulation(t) {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const children = []
  const shutdown = new AbortController()
  let revision = 0
  const done = watchService(() => {
    const child = new EventEmitter()
    child.kill = t.mock.fn(() => { child.killed = true })
    children.push(child)
    return child
  }, () => String(revision), shutdown.signal)
  return { children, shutdown, done, save: () => revision++, poll: () => t.mock.timers.tick(500) }
}

test('coalesces saves, waits for shutdown and starts exactly one replacement', async t => {
  const { children, shutdown, done, save, poll } = simulation(t)
  const first = children[0]
  poll()
  save()
  poll()
  save()
  poll()
  assert.equal(first.kill.mock.callCount(), 0)
  poll()
  assert.deepEqual(first.kill.mock.calls[0].arguments, ['SIGTERM'])
  save()
  poll()
  poll()
  assert.equal(first.kill.mock.callCount(), 1)
  assert.equal(children.length, 1)
  first.emit('exit', 0)
  await setImmediate()
  assert.equal(children.length, 2)
  poll()
  poll()
  assert.equal(children[1].kill.mock.callCount(), 0)
  shutdown.abort()
  assert.equal(children[1].kill.mock.callCount(), 1)
  children[1].emit('exit', null)
  assert.equal(await done, 0)
  assert.equal(children.length, 2)
})

test('reports unexpected exits for Compose recovery', async t => {
  const { children, done } = simulation(t)
  children[0].emit('exit', 1)
  assert.equal(await done, 1)
})

test('stopping the stack during a reload prevents another launch', async t => {
  const { children, shutdown, done, save, poll } = simulation(t)
  save()
  poll()
  poll()
  shutdown.abort()
  assert.equal(children[0].kill.mock.callCount(), 1)
  children[0].emit('exit', 0)
  assert.equal(await done, 0)
  assert.equal(children.length, 1)
})
