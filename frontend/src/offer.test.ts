import { expect, it } from 'vitest'
import { offerEvidence, supportsPrice } from '../../shared/offer'

it('keeps the exact current amount and converts only that amount to integer cents', () => {
  expect(offerEvidence('Best I can do is 300')).toMatchObject({ amount: '300', cents: 30000, marked: false })
  expect(offerEvidence('Would you take $140? I can pick up this afternoon.')).toMatchObject({
    amount: '140', cents: 14000, marked: true, pickup: 'i can pick up this afternoon.',
  })
  expect(offerEvidence('I can pay 150.37 USD')?.cents).toBe(15037)
  expect(offerEvidence('How about 150.3 for it?')?.cents).toBe(15030)
  expect(offerEvidence('$ 150.36')?.cents).toBe(15036)
})

it('distinguishes an explicit price from an isolated number', () => {
  for (const message of ['Best I can do is 300', 'Would you take 300?', '$300', '300 dollars']) {
    expect(supportsPrice(offerEvidence(message)!, [])).toBe(true)
  }
  const bare = offerEvidence('300?')!
  expect(supportsPrice(bare, [])).toBe(false)
  expect(supportsPrice(bare, [{ body: 'I’m asking $400.00.' }])).toBe(true)
  expect(supportsPrice(offerEvidence('It weighs 300')!, [{ body: '$250' }])).toBe(false)
})

it('rejects ambiguous or conditional amounts without extracting a convenient substring', () => {
  for (const message of ['300W', 'Model KSM300', 'I can pick up at 300', 'After 300', '$90 delivered',
    'I can do 300 plus shipping', '$150 plus $20 shipping', 'I can do CAD $300', '£300', 'I can do 300 euros',
    '$10.999', '$250-$300', 'I can’t do 300', 'I can do 3:00', 'I can do 300 if you deliver',
    'Can you deliver for $300?', 'Best time is 300', 'How about pickup 300', 'I can offer NZD $300',
    'I can’t pay $300', 'Could you hold it for $300?', 'If you include extras I can pay $300']) {
    expect(offerEvidence(message), message).toBeUndefined()
  }
})
