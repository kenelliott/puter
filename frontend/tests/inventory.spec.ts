import { expect, test } from '@playwright/test'

// Only render the synthetic Compose stack. Block any external resources or writes.
const origin = 'http://127.0.0.1:5173'
for (const width of [1440, 390]) {
  test('inventory and buyer conversations at ' + width + 'px', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 920 })
    await page.route('**/*', (route) => {
      const request = route.request()
      return request.method() === 'GET' && new URL(request.url()).origin === origin
        ? route.continue()
        : route.abort()
    })
    await page.goto(origin)
    const camera = page.getByRole('button', { name: 'Open Fujifilm X-T30 II Camera' })
    await expect(camera).toBeVisible()
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.images].map((image) => image.decode()))
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    const chips = page.locator('.cover .status')
    await expect(page.locator('.cover .status.draft').first()).toBeVisible()
    const activeHeight = await camera.locator('.status').evaluate((chip) => chip.clientHeight)
    expect(await chips.evaluateAll((elements, height) => elements
      .filter((chip) => chip.clientHeight !== height)
      .map((chip) => chip.textContent), activeHeight)).toEqual([])
    await page.screenshot({ path: info.outputPath('inventory.png') })
    await page.getByRole('button', { name: 'New listing' }).click()
    const capture = page.getByRole('dialog', { name: 'New listing' })
    await expect(capture.getByLabel('Take photos')).toHaveAttribute('capture', 'environment')
    await capture.getByRole('button', { name: 'Try sample photo' }).click()
    await expect(capture.getByRole('img')).toBeVisible()
    await capture.getByRole('checkbox').check()
    await expect(capture.getByRole('button', { name: 'Generate listing' })).toBeEnabled()
    expect(await capture.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('capture.png'), animations: 'disabled' })
    await capture.getByRole('button', { name: 'Close' }).click()
    await camera.click()
    await expect(page.getByText('Maya Chen · Facebook')).toBeVisible()
    await expect(page.getByText('Would you take $700 for the kit?')).toBeVisible()
    const links = page.getByRole('region', { name: 'Marketplace links' })
    await expect(links).toBeVisible()
    for (const name of ['Facebook Marketplace', 'eBay']) {
      await expect(links.getByRole('link', { name }).or(
        links.getByRole('button', { name: 'Add ' + name + ' link' }),
      )).toBeInViewport()
    }
    expect(await links.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('marketplace-links.png'), animations: 'disabled' })
    await page.getByRole('button', { name: 'Edit listing' }).click()
    const editor = page.getByRole('dialog', { name: 'Edit listing' })
    await expect(editor.getByLabel(/Title/)).toHaveValue('Fujifilm X-T30 II Camera')
    await expect(editor.getByLabel('Status')).toHaveValue('active')
    await expect(editor.getByLabel('Facebook Marketplace URL')).toBeVisible()
    await expect(editor.getByLabel('eBay URL')).toBeVisible()
    await expect(editor.getByRole('button', { name: 'Save changes' })).toBeInViewport()
    expect(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('edit-listing.png'), animations: 'disabled' })
    await editor.getByLabel(/Title/).fill('Cancelled change')
    await editor.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('heading', { name: 'Fujifilm X-T30 II Camera' })).toBeVisible()
    await page.getByRole('button', { name: 'Close' }).click()
    await page.getByRole('button', { name: /^Pending/ }).click()
    await expect(camera).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Open Leather Lounge Chair' })).toBeVisible()
  })
}
