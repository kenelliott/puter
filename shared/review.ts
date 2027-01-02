import { z } from 'zod'
import { draftFacebookCategory } from './facebook-categories.ts'
import { sampleListings } from './sampleListings.ts'

export const market = z.enum(['Facebook', 'eBay'])
export const listingCondition = z.enum(['New', 'Used - Like New', 'Used - Good', 'Used - Fair'])
export type ListingCondition = z.infer<typeof listingCondition>
export const defaultListingCondition: ListingCondition = 'Used - Good'
export const draftCondition = z.enum(['', ...listingCondition.options], { error: 'Choose a condition.' })

/** Older listings used free text. Only preselect a grade when the wording is unambiguous. */
export function conditionChoice(value: string | null) {
  const text = value?.trim().toLowerCase()
  return listingCondition.options.find(option =>
    option.toLowerCase() === text || option.replace('Used - ', '').toLowerCase() === text) ?? ''
}

export const maxPriceCents = 2_147_483_647
const label = z.string().trim().max(120, 'Use 120 characters or fewer.')
const nonnegative = z.number().min(0, 'Enter zero or a positive amount.')
  .max(maxPriceCents, 'Enter $21,474,836.47 or less.')
  .refine(Number.isInteger, 'Use no more than two decimal places.')
const price = nonnegative.refine((amount) => amount > 0, 'Enter a price greater than zero.')
const dimension = z.number().min(0).max(200, 'Use 200 inches or less.')
  .refine(Number.isInteger, 'Enter whole inches.')

const comparableSchema = z.strictObject({
  source: label.min(1), date: z.iso.date(), kind: z.enum(['Sold', 'Asking', 'Retail']),
  price, shipping: nonnegative.nullable(), condition: label.min(1),
  match: z.enum(['Exact', 'Family', 'Similar', 'Exclude']),
  rating: z.strictObject({ score: z.int().min(0).max(100), method: z.enum(['OpenAI', 'Qwen3', 'Rules']) }).optional(),
  url: z.union([z.string().refine((url) => sampleListings.some((sample) => sample.url === url)),
    z.url({ protocol: /^https$/ }).max(2048)
    .refine((value) => {
      const url = URL.parse(value)
      return url !== null && !url.username && !url.password
    })]),
})

export type Comparable = z.infer<typeof comparableSchema>

/** Ignore unusable sources so the estimate always has inspectable supporting links. */
export function linkedResearch(rows: readonly unknown[]): Comparable[] {
  return rows.flatMap((row) => {
    const parsed = comparableSchema.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })
}

const review = z.strictObject({
  title: z.string().trim().min(1, 'Enter a title.').max(150, 'Use 150 characters or fewer.'),
  description: z.string().trim().max(5000, 'Use 5,000 characters or fewer.'),
  condition: draftCondition, category: label, facebookCategory: draftFacebookCategory.optional(), model: label,
  defects: z.string().trim().max(500, 'Use 500 characters or fewer.'),
  askingCents: price.nullable(), minimumCents: price.nullable(),
  markets: z.array(market).max(2).refine((values) => new Set(values).size === values.length),
  agentDescription: z.string().trim().max(12000, 'Use 12,000 characters or fewer.'),
  fulfillment: z.enum(['pickup', 'shipping', 'both']),
  fees: nonnegative, packaging: nonnegative,
  parcel: z.strictObject({
    weightOz: z.number().min(0).max(2400, 'Use 2,400 ounces or less.').refine(Number.isInteger, 'Enter whole ounces.'),
    length: dimension, width: dimension, height: dimension, confirmed: z.boolean(),
  }),
})

// Rewrites are allowed before the listing is complete, including when the target is empty.
export const rewriteFields = review.pick({
  model: true, category: true, condition: true, title: true, description: true, defects: true,
}).extend({ title: z.string().trim().max(150) })
export const rewriteField = z.enum(['title', 'description'])
export type RewriteField = z.infer<typeof rewriteField>
export const rewriteResult = (field: RewriteField) => z.strictObject({
  suggestion: z.string().trim().min(1).max(field === 'title' ? 80 : 5000),
})
// Only these codes may cross from a failed generation into the editor.
export const rewriteFailure = z.enum([
  'unchanged', 'performance', 'accessories', 'serial', 'length', 'multiline', 'empty',
  'invalid', 'refused', 'incomplete', 'usage', 'provider', 'timeout', 'expired', 'budget',
])
export type RewriteFailure = z.infer<typeof rewriteFailure>

/** Incomplete drafts may omit approval details, but must always respect the seller's floor. */
export const draftSchema = review.refine(
  (value) => (value.minimumCents ?? 0) <= (value.askingCents ?? 0),
  { path: ['askingCents'], message: 'The asking price must cover the private minimum.' },
)

export const approvalSchema = draftSchema.superRefine((value, ctx) => {
  function issue(field: string, message: string) {
    ctx.addIssue({ code: 'custom', path: field.split('.'), message })
  }
  if (!value.model) issue('model', 'Enter a product or model.')
  if (!value.category) issue('category', 'Enter a product type.')
  if (value.markets.includes('Facebook') && !value.facebookCategory) {
    issue('facebookCategory', 'Choose a Facebook category.')
  }
  if (!value.condition) issue('condition', 'Choose a condition.')
  if (value.title === 'Photo draft') issue('title', 'Replace the placeholder title.')
  if (!value.description) issue('description', 'Enter a public description.')
  if (!value.askingCents) issue('askingCents', 'Enter an asking price.')
  if (!value.minimumCents) issue('minimumCents', 'Enter your private minimum.')
  if (!value.markets.length) issue('markets', 'Select at least one marketplace.')
  const ebay = value.markets.includes('eBay')
  if (ebay && value.title.length > 80) issue('title', 'Shorten the eBay title to 80 characters or fewer.')
  if (value.fulfillment === 'pickup') return
  if (value.fees <= 0) issue('fees', 'Enter estimated fees greater than $0 when offering shipping.')
  if (!ebay) issue('markets', 'Select eBay to offer shipping.')
  if (value.fulfillment === 'shipping' && value.markets.includes('Facebook')) {
    issue('fulfillment', 'Include local pickup for Facebook Marketplace.')
  }
  for (const key of ['weightOz', 'length', 'width', 'height'] as const) {
    if (value.parcel[key] <= 0) issue('parcel.' + key, 'Enter a value greater than zero.')
  }
  if (!value.parcel.confirmed) issue('parcel.confirmed', 'Confirm the package measurements and handling.')
})

// Stored reviews can still have a legacy description until the seller edits them.
export type Review = Omit<z.infer<typeof review>, 'condition'> & { condition: string }
