import type { ListingCondition } from '../../shared/review.ts'
import type { PrismaClient } from '../generated/client/index.js'

const fb = 'Facebook'
const ebay = 'eBay'
type Exchange = [buyer: string, lines: string[], offer?: number, unread?: boolean]
type Fixture = {
  id: number
  title: string
  description: string
  image: string
  condition: ListingCondition
  status: 'active' | 'sold' | 'pending' | 'removed' | 'draft'
  channels: string[]
  price: number
  floor: number
  date: string
  chats: Exchange[]
  event?: string
  agreed?: number
  notes?: string
}

// Synthetic USD amounts in cents. Fixed Central time offsets make order and pickup tests repeatable.
const fixtures: Fixture[] = [
  {
    id: 5,
    title: 'Fujifilm X-T30 II Camera',
    image: 'camera',
    condition: 'Used - Like New',
    description:
      'Silver mirrorless camera with a 15–45 mm zoom lens. Includes a battery, USB cable and strap. The screen has had a protector since day one.',
    status: 'active',
    channels: [fb, ebay],
    price: 82500,
    floor: 75000,
    date: '12-30T10:42',
    chats: [
      [
        'Maya Chen',
        [
          'Would you take $700 for the kit?',
          'I could do $790 with the lens.',
          'Does that include the battery too?',
        ],
        70000,
        true,
      ],
      ['Evan Reed', ['How many shutter clicks?', 'Just under 4,200. I can send a photo of the count.']],
    ],
  },
  {
    id: 6,
    title: 'Leather Lounge Chair',
    image: 'chair',
    condition: 'Used - Good',
    description:
      'Cognac leather cushions on a solid walnut frame. Light patina on the arms. Measures 30 inches wide and 32 inches deep.',
    status: 'pending',
    channels: [fb],
    price: 35000,
    floor: 30000,
    date: '12-29T16:15',
    chats: [
      [
        'Jordan Ellis',
        [
          'Could I pick it up for $300?',
          'Yes, Thursday at 4 PM at the library?',
          'Confirmed, $300 at 4 on Thursday.',
        ],
        30000,
      ],
    ],
    event: '12-31T16:00',
    agreed: 30000,
    notes: 'Pickup at the library entrance.',
  },
  {
    id: 7,
    title: 'Sony WH-1000XM5',
    image: 'headphones',
    condition: 'Used - Good',
    description:
      'Black wireless noise-canceling headphones with carrying case and charging cable. Both ear pads are clean and intact.',
    status: 'sold',
    channels: [ebay],
    price: 22000,
    floor: 18000,
    date: '12-28T09:20',
    chats: [
      [
        'Ari Blake',
        ['Can you ship for $200?', 'Yes, shipping is included.', 'Thanks, just checked out.'],
        20000,
      ],
    ],
    event: '12-29T11:05',
    agreed: 20000,
    notes: 'Payment confirmed. Parcel shipped.',
  },
  {
    id: 8,
    title: 'Green & White Sneakers',
    image: 'sneakers',
    condition: 'Used - Like New',
    description:
      'Low-top leather sneakers in white and forest green, US size 10. Worn twice indoors. Original box included.',
    status: 'active',
    channels: [ebay],
    price: 8500,
    floor: 7000,
    date: '12-27T14:30',
    chats: [
      [
        'Drew Grant',
        ['Are these true to size?', 'Yes, a regular US 10.', 'Would you consider $75?'],
        undefined,
        true,
      ],
    ],
  },
  {
    id: 9,
    title: 'Orange Mushroom Lamp',
    image: 'lamp',
    condition: 'Used - Good',
    description:
      'Glossy tangerine dome lamp with a warm LED bulb and inline switch. Stands 14 inches tall.',
    status: 'removed',
    channels: [fb],
    price: 6800,
    floor: 5000,
    date: '12-26T11:12',
    event: '12-28T12:30',
    notes: 'Removed after the seller decided to keep it.',
    chats: [['Noah Patel', ['Is the bulb replaceable?', 'Yes, it takes a standard E26 bulb.']]],
  },
  {
    id: 10,
    title: 'Canvas Hiking Backpack',
    image: 'pack',
    condition: 'Used - Good',
    description:
      'Olive green waxed canvas pack with leather straps, padded back and two side pockets. Slight fading on the lid.',
    status: 'active',
    channels: [fb, ebay],
    price: 5500,
    floor: 4000,
    date: '12-24T17:05',
    chats: [],
  },
  {
    id: 11,
    title: 'MacBook Air 13″ M1',
    image: 'laptop',
    condition: 'Used - Good',
    description:
      'Silver 13-inch MacBook Air, 8 GB memory and 256 GB SSD. Battery health is 91%. Includes the original charger.',
    status: 'pending',
    channels: [fb],
    price: 48000,
    floor: 42500,
    date: '12-23T12:10',
    chats: [
      [
        'Jamie Cruz',
        ['Can we do $450?', 'Sure. December 31, 4:30 PM at the café?', 'See you then.'],
        45000,
      ],
    ],
    event: '12-31T16:30',
    agreed: 45000,
    notes: 'Café pickup. Bring the charger.',
  },
  {
    id: 12,
    title: 'Belt-Drive Turntable',
    image: 'turntable',
    condition: 'Used - Good',
    description:
      'Two-speed record player with a built-in preamp and a recently replaced belt. Includes the power adapter. Record shown for scale.',
    status: 'removed',
    channels: [ebay, fb],
    price: 14500,
    floor: 12000,
    date: '12-22T15:15',
    event: '12-24T10:00',
    notes: 'Withdrawn by seller to check the tonearm.',
    chats: [
      ['Sam Ortiz', ['Does this run at 45 RPM?']],
      ['Nina Park', ['Can I try it before pickup?', 'Yes, I can have it set up.']],
    ],
  },
  {
    id: 1,
    title: 'Oak side table',
    image: 'table',
    condition: 'Used - Good',
    description: 'Round solid oak side table with splayed legs. One faint water ring on the top.',
    status: 'draft',
    channels: [],
    price: 7500,
    floor: 5500,
    date: '12-21T09:00',
    chats: [],
  },
  {
    id: 2,
    title: 'Adjustable desk lamp',
    image: 'task-lamp',
    condition: 'Used - Good',
    description: 'Matte black spring-arm task light with weighted base. Cord and switch work smoothly.',
    status: 'active',
    channels: [fb],
    price: 2500,
    floor: 1800,
    date: '12-20T08:35',
    chats: [],
  },
  {
    id: 3,
    title: 'Folding camp chair',
    image: 'camp-chair',
    condition: 'Used - Good',
    description: 'Packable olive camping chair with armrests and a cup holder. Carry bag included.',
    status: 'pending',
    channels: [fb],
    price: 3000,
    floor: 2000,
    date: '12-18T11:15',
    event: '12-30T13:00',
    agreed: 2500,
    notes: 'Pickup window passed. Confirm handoff or reschedule.',
    chats: [['Alex Ross', ['Is $25 okay?', 'Yes. Park entrance at 1 on the 30th?', 'Agreed.'], 2500]],
  },
  {
    id: 4,
    title: 'Ceramic planter',
    image: 'planter',
    condition: 'Used - Like New',
    description: 'Speckled cream ceramic planter with a rooted pothos and drainage saucer.',
    status: 'sold',
    channels: [fb],
    price: 1200,
    floor: 900,
    date: '12-17T10:11',
    event: '12-18T11:00',
    agreed: 1200,
    notes: 'Collected and paid in person.',
    chats: [
      [
        'Casey Hill',
        ['I can pay $12 at pickup.', 'Tomorrow at 11 works for me.', 'Perfect, thanks!'],
        1200,
      ],
    ],
  },
]

const timestamp = (value: string) => new Date('2026-' + value + ':00-06:00')

/** Install each batch once. Never re-create deleted drafts or overwrite seller edits. */
export async function seed(db: PrismaClient) {
  await db.$transaction(async (tx) => {
    const legacy = await tx.seedHistory.findUnique({ where: { version: 1 } })
    // The original twelve share batch 2. Later fixtures get independent markers
    // so adding a row does not require replaying deleted or edited examples.
    const version = (id: number) => (id <= 12 ? 2 : id)
    const batches = await tx.seedHistory.createManyAndReturn({
      data: fixtures.map((f) => ({ version: version(f.id) })),
      skipDuplicates: true,
    })
    for (const f of fixtures) {
      if (!batches.some((batch) => batch.version === version(f.id))) continue
      const sku = 'DEMO-' + f.id
      const data = {
        photo: '/products/' + f.image + '.jpg',
        description: f.description,
        condition: f.condition,
        channels: f.channels,
        createdAt: timestamp(f.date),
        eventAt: f.event && timestamp(f.event),
        agreedCents: f.agreed,
        notes: f.notes,
      }
      const original = {
        sku,
        title: f.title,
        status: f.status,
        askingCents: f.price,
        minimumCents: f.floor,
      }
      const result =
        legacy && f.id <= 4
          ? await tx.item.updateMany({ where: { ...original, revision: 1, description: '' }, data })
          : await tx.item.createMany({ data: [{ ...original, ...data }], skipDuplicates: true })
      if (!result.count) continue

      for (const [index, [buyer, lines, offer, unread]] of f.chats.entries()) {
        const id = sku + '-' + index
        await tx.conversation.create({
          data: {
            id,
            itemSku: sku,
            channel: f.channels[index],
            buyer,
            messages: {
              create: lines.map((body, n) => ({
                id: id + '-' + n,
                sender: n % 2 ? 'seller' : 'buyer',
                body,
                sentAt: new Date(data.createdAt.getTime() + (10 + index * 45 + n * 5) * 60000),
                offerCents: n === 0 ? offer : undefined,
                unread: unread && n === lines.length - 1,
              })),
            },
          },
        })
      }
    }
  })
}
