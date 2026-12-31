import type { Comparable, Parcel } from '../../shared/listing.ts'
import { sampleListings, sampleProduct } from '../../shared/sampleListings.ts'

type DemoProduct = {
  image: string
  brand: string
  model: string
  category: string
  observation: string
  description: string
  evidence?: string
  question?: string
  agentDescription?: string
  sales?: Comparable[]
  parcel?: Parcel
}

/** Offline fixtures only. Live analysis must never select a record based on a predicted model. */
export const demoProducts: DemoProduct[] = [
  {
    ...sampleProduct,
    observation: 'Black over-ear headphones.',
    evidence: 'Black over-ear headphones with a padded headband.',
    description: 'I’m selling a pair of Sony WH-1000XM5 headphones in black. They fit over the ears and have a padded headband.',
    agentDescription: 'The sample specification lists up to 30 hours of battery life. Actual battery life is untested. ' +
      'Confirm whether a carrying case is included before promising it to a buyer.',
    sales: sampleListings,
    parcel: { length: 12, width: 10, height: 5, weightOz: 32, confirmed: false },
  },
  {
    image: 'camera.jpg',
    brand: 'Fujifilm',
    model: '',
    category: 'Camera',
    question: 'Is this the X-T30 or X-T30 II? Check the model label.',
    observation: 'Silver top and textured black body.',
    description: 'This Fujifilm camera has a silver top and a textured black body.',
  },
]
