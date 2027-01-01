// Invoked only by the disposable Docker integration suite, with no public gateway.
import { chromium, expect } from '@playwright/test'

const origin = process.argv[2]
if (process.env.PUTER_TARGET !== 'test' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
  throw new Error('Expected disposable loopback test server')
}
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium-headless-shell' })
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  context.setDefaultTimeout(5000)
  const page = await context.newPage()
  let interrupt = true
  const errors: string[] = []
  const feed = origin.replace('http:', 'ws:') + '/api/events'
  page.on('pageerror', (error) => errors.push(error.name))
  // Intercept new source tabs too, including their initial document requests.
  await context.route('**/*', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/') return route.continue()
    if (url.pathname.startsWith('/api/')) {
      if (interrupt && request.method() === 'PUT' && url.pathname.includes('/photos/')) {
        interrupt = false
        return route.abort()
      }
      return route.continue()
    }
    const asset = url.pathname
    if (!/^\/(?:puter.svg|(?:assets|products)\/[\w.-]+)$/.test(asset)) return route.abort()
    return route.fulfill({ path: '../frontend/dist' + asset })
  })
  await page.goto(origin)
  // A second tab never writes or reloads. It must see both worker and seller changes.
  const observer = await context.newPage()
  observer.on('pageerror', (error) => errors.push(error.name))
  let ready = false
  observer.on('websocket', (socket) => {
    expect(socket.url()).toBe(feed)
    socket.on('framereceived', ({ payload }) => {
      if (JSON.parse(String(payload)).type === 'ready') ready = true
    })
  })
  await observer.goto(origin)
  await expect.poll(() => ready).toBe(true)
  await observer.getByRole('button', { name: /^Drafts/ }).click()
  const headphones = observer.getByRole('button', { name: 'Open Sony WH-1000XM5 Headphones' })
  const originalCount = await headphones.count()
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const dialog = page.getByRole('dialog')
  // Verify the mobile action and that another tab removes the deleted card without a reload.
  const temporary = observer.getByRole('button', { name: 'Open Temporary draft' })
  await click('New listing')
  await dialog.getByLabel('Title', { exact: false }).fill('Temporary draft')
  await dialog.getByLabel(/SKU/).fill('PHONE-DELETE')
  await dialog.getByLabel('Facebook category').selectOption('Furniture')
  await expect(dialog.getByLabel('Condition', { exact: true })).toHaveValue('Used - Good')
  await click('Save draft')
  await expect(temporary).toBeVisible()
  await click('Open Temporary draft')
  await expect(dialog.getByText(/PHONE-DELETE.*Used - Good/)).toBeVisible()
  await expect(dialog.getByText('Furniture')).toBeVisible()
  await click('Delete listing')
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await click('Cancel')
  await expect(temporary).toBeVisible()
  await click('Delete listing')
  await click('Delete permanently')
  await expect(dialog).toHaveCount(0)
  await expect(temporary).toHaveCount(0)
  await click('New listing')
  for (const [index, name] of ['headphones','camera','lamp'].entries()) {
    await dialog.getByLabel('Choose from library').setInputFiles(['fixtures/table.jpg','fixtures/' + name + '.jpg'])
    await click('Set cover')
    await dialog.getByLabel('Public notes').fill('Phone demo ' + name)
    await dialog.getByLabel(/I checked photos/).check()
    const action = index === 2 ? 'Generate listing' : 'Generate and add another item'
    await click(action)
    if (index === 0) {
      await expect(dialog.getByText(/Upload interrupted/)).toBeVisible()
      await click(action)
    }
    if (index < 2) await expect(dialog.getByText(/Photos saved/)).toBeVisible()
  }
  await expect(dialog).toHaveCount(0)
  await expect(headphones).toHaveCount(originalCount + 1)
  // Reload mid-queue. The Docker test harness advances the real PostgreSQL worker.
  await page.reload()
  await page.getByRole('button', { name: /^Drafts/ }).click()
  const target = page.getByRole('button', { name: 'Open Sony WH-1000XM5 Headphones' }).first()
  await target.click()
  await expect(dialog.getByText('Notes · Phone demo headphones')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'View photo 2' })).toBeVisible()
  await expect(dialog.getByText('$180 recommended')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Add comparable' })).toHaveCount(0)
  const sources = dialog.getByRole('link', { name: /Sample listing/ })
  await expect(sources).toHaveCount(4)
  for (const [index, price] of ['Sold $160', 'Sold $180', 'Sold $200', 'Asking $260'].entries()) {
    const source = sources.nth(index)
    await expect(source).toHaveAttribute('href', '/?sample-listing=xm5-' + (index + 1))
    const [tab] = await Promise.all([page.waitForEvent('popup'), source.click()])
    await expect(tab.getByText(price)).toBeVisible()
    await expect(tab.getByText(/Simulated pricing research/)).toBeVisible()
    await tab.close()
  }
  await click('Approve')
  await expect(dialog.getByLabel('Facebook category')).toHaveValue('Electronics & computers')
  const condition = dialog.getByLabel('Condition', { exact: true })
  const minimum = dialog.getByLabel(/Private minimum/)
  await expect(minimum).toBeFocused()
  await expect(minimum).toBeInViewport()
  await expect(minimum).toHaveAttribute('aria-invalid', 'true')
  await expect(condition).toHaveValue('Used - Good')
  await condition.selectOption('Used - Fair')
  await expect(condition).toHaveValue('Used - Fair')
  await expect(condition).not.toHaveAttribute('aria-invalid', 'true')
  await click('Approve')
  await expect(dialog.getByLabel(/Private minimum/)).toBeFocused()
  await dialog.getByLabel(/Private minimum/).fill('150')
  const knowledge = dialog.getByRole('textbox', { name: 'Agent knowledge' })
  await expect(knowledge).toHaveValue(/Actual battery life is untested/)
  await knowledge.fill('Includes case.\nBattery has not been tested.')
  await dialog.getByLabel('Facebook Marketplace').check()
  await dialog.getByLabel('eBay', { exact: true }).check()
  await dialog.getByLabel('eBay fulfillment').selectOption('both')
  await dialog.getByLabel(/I checked the package/).check()
  await expect(dialog.getByText(/Demo postage/)).toBeVisible()
  await click('Approve')
  const fees = dialog.getByLabel(/Estimated fees/)
  await expect(fees).toBeFocused()
  await expect(fees).toHaveAttribute('aria-invalid', 'true')
  await fees.fill('29')
  await expect(fees).not.toHaveAttribute('aria-invalid', 'true')
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await click('Approve')
  await expect(dialog.getByText('Awaiting confirmation')).toBeVisible()
  await expect(dialog.getByText(/^Used - Fair/)).toHaveCount(2)
  await expect(dialog.getByText('Used - Fair · Electronics & computers')).toBeVisible()
  await expect(dialog.getByText('Used - Fair · Headphones')).toBeVisible()
  await expect(headphones.first().getByText('Approved', { exact: true })).toBeVisible()
  await observer.close()
  await expect(dialog.getByText(/Includes case/)).toHaveCount(0)
  await click('Simulate eBay post')
  await expect(dialog.getByText(/^Demo CAP-/)).toBeVisible()
  await click('Close')
  await page.reload()
  await expect(page.getByText('Approved', { exact: true })).toBeVisible()
  expect(errors).toEqual([])
} finally {
  await browser.close()
}
