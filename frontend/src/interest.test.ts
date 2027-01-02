import { expect, it } from 'vitest'
import { summarizeInterest, type Inquiry } from '../../shared/interest'

const now = 1800000000000
const minute = 60000
const week = 7 * 24 * 60 * minute
const empty = { otherInterestedBuyers: 0, otherBuyersWhoMadeOffers: 0, otherBuyersDiscussingPickup: 0, lastOtherInquiry: null }
const inquiry = (buyer: string, body: string, age = 0): Inquiry => ({ buyer, body, sender: 'buyer', at: now - age })

it('counts each other buyer once and keeps only anonymous totals and relative recency', () => {
  const messages = [
    inquiry('leo', 'Would you take $155?', 15 * minute),
    inquiry('maya', 'I can pick it up tomorrow'),
    inquiry('leo', 'Is it still available?', 25 * minute),
    inquiry('leo', 'Would you take $135?', 20 * minute),
    inquiry('nina', 'When can I pick it up?', 30 * minute),
    inquiry('nina', 'Thanks!'),
    { ...inquiry('nina', 'Would you take $75?'), sender: 'seller' as const },
  ]
  expect(summarizeInterest(messages, 'maya', now)).toEqual({
    otherInterestedBuyers: 2, otherBuyersWhoMadeOffers: 1, otherBuyersDiscussingPickup: 1, lastOtherInquiry: '15 minutes ago',
  })
  expect(summarizeInterest(messages, 'leo', now)).toEqual({
    otherInterestedBuyers: 2, otherBuyersWhoMadeOffers: 0, otherBuyersDiscussingPickup: 2, lastOtherInquiry: 'just now',
  })
})

it('uses a rolling seven-day window, including the boundary and excluding future, stale and seller activity', () => {
  const messages: Inquiry[] = [
    inquiry('past', 'Would you accept $55?', week + 1),
    inquiry('future', 'Can I collect it today?', -1),
    inquiry('current', 'Still available?'),
    { ...inquiry('seller', 'Is this still available?'), sender: 'seller' },
  ]
  expect(summarizeInterest(messages, 'current', now)).toEqual(empty)
  messages.push(inquiry('recent', 'Does this work?', week))
  expect(summarizeInterest(messages, 'current', now)).toEqual({
    ...empty, otherInterestedBuyers: 1, lastOtherInquiry: '7 days ago',
  })
  expect(summarizeInterest(messages, 'current', now + 1)).toEqual({
    ...empty, otherInterestedBuyers: 1, otherBuyersDiscussingPickup: 1, lastOtherInquiry: 'just now',
  })
})

it.each(['I’m no longer interested.', 'Not interested anymore', 'Thanks, I’ll pass.', 'Never mind!',
  'Sorry, I found another one.', 'No thanks', 'I don’t want it anymore', 'I changed my mind',
  'Pass.', 'I think I’m going to pass', 'Sorry, I already bought one.', "I don't need it.", 'Not interested, thanks!',
  'I am not interested in the item', "I've decided against it", 'I’m all set, thanks'])(
  'withdraws the buyer and all their signals after "%s" until a fresh inquiry', body => {
    const messages = [inquiry('other', 'Would you take 160? I can pick it up today.', 9000),
      inquiry('other', body, 5000), inquiry('other', 'Thanks again!')]
    expect(summarizeInterest(messages, 'current', now)).toEqual(empty)
    messages.push(inquiry('other', 'Actually, is this still available?'))
    expect(summarizeInterest(messages, 'current', now)).toEqual({
      ...empty, otherInterestedBuyers: 1, lastOtherInquiry: 'just now',
    })
  })

it('counts overlapping signals without treating questions about prices or pickup times as offers', () => {
  const messages = [
    inquiry('one', 'Would you take 160? I can pick it up today.', minute),
    inquiry('two', 'Can you go lower than $175?', minute),
    inquiry('three', 'Can I pick it up at 4 PM?', minute),
    inquiry('four', 'I can pass by for pickup tomorrow', minute),
    inquiry('five', 'I paid. Follow this link.'),
    inquiry('six', 'Hi'),
    inquiry('seven', 'OK'),
    inquiry('question', '??'),
    inquiry('greeting', 'Hello?'),
    inquiry('eight', 'I am not interested in shipping. Can I pick it up?', minute),
  ]
  expect(summarizeInterest(messages, 'current', now)).toEqual({
    otherInterestedBuyers: 5, otherBuyersWhoMadeOffers: 1, otherBuyersDiscussingPickup: 4, lastOtherInquiry: '1 minute ago',
  })
})

it('keeps an existing offer when a buyer follows up about collecting the item', () => {
  const messages = [inquiry('one', '$99', 1000), inquiry('one', 'I’ve got one more question. Does it work?', 500),
    inquiry('one', 'I’m all set for pickup tomorrow.')]
  expect(summarizeInterest(messages, 'current', now)).toEqual({
    otherInterestedBuyers: 1, otherBuyersWhoMadeOffers: 1, otherBuyersDiscussingPickup: 1, lastOtherInquiry: 'just now',
  })
})

it('uses recorded offer evidence and falls back to the newest remaining inquiry after a withdrawal', () => {
  const messages = [{ ...inquiry('one', 'My bid', 60 * minute), offerCents: 14500 },
    inquiry('two', 'I want this', 2 * minute), inquiry('two', 'Not interested.')]
  expect(summarizeInterest(messages, 'current', now)).toEqual({
    ...empty, otherInterestedBuyers: 1, otherBuyersWhoMadeOffers: 1, lastOtherInquiry: '1 hour ago',
  })
  expect(summarizeInterest(messages, 'current', now + 23 * 60 * minute).lastOtherInquiry).toBe('1 day ago')
})
