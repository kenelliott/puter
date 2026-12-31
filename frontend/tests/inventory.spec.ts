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
    await page.screenshot({ path: info.outputPath('inventory.png') })
    await camera.click()
    await expect(page.getByText('Maya Chen · Facebook')).toBeVisible()
    await expect(page.getByText('Would you take $700 for the kit?')).toBeVisible()
    await page.getByRole('button', { name: 'Close' }).click()
    await page.getByRole('button', { name: /^Pending/ }).click()
    await expect(camera).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Open Leather Lounge Chair' })).toBeVisible()
  })
}
