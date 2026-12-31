import type { Analysis } from '../../shared/listing.ts'

export type Product = { brand: string; category: string; model: string; specs: string[]; variant?: string }
const label = /^[\p{L}\d][\p{L}\d &+'-]{0,49}$/u
const safe = (text: string) => label.test(text) && !/\d{7}|\b(serial|unknown|unsure|unidentified)\b/i.test(text)
const units = /\b\d{1,4}(?:\.\d)?[ -]?(?:qt|quarts?|watts?|w|gb|tb|inch|mm|oz|ml|liters?)\b/gi
const compound = /\b[a-z]{3,}-[a-z]{3,}\b/i

/** Extract public search terms locally. Never serialize the analysis, notes or photo captions. */
export function productTerms({ brand, category, multiple, confidence, model, evidence, draft }: Analysis): Product | null {
  if (multiple || !safe(brand) || !safe(category)) return null
  const specs = [...new Set(evidence?.flatMap(({ detail }) => {
    const numbers = detail.match(units) ?? []
    // Older evidence sometimes ends a list of ratings with a compound design term.
    // Do not interpret every hyphenated phrase in a photo caption as a required feature.
    const variant = /^variant:\s*([a-z]+(?:[ -][a-z]+){0,2})(?:[.;]|$)/i.exec(detail)?.[1]
      ?? (numbers.length ? /\b([a-z]{3,}-[a-z]{3,})\.?$/i.exec(detail)?.[1] : undefined)
    return variant ? [...numbers, variant] : numbers
  }))].slice(0, 5)
  const exact = confidence === 'high' && safe(model) ? model : ''
  const variant = draft?.title.match(compound)?.[0]
  return { brand, category, model: exact, specs, ...(variant && { variant }) }
}

export function listingUrl(raw: string) {
  const match = /^https:\/\/(?:www\.)?ebay\.com\/itm\/(?:[^/?#]+\/)?([1-9]\d{8,13})\/?(?:[?#].*)?$/i.exec(raw)
  return match && 'https://www.ebay.com/itm/' + match[1]
}

function feature(value: string) {
  const key = value.toLowerCase().replace(/[ -]/g, '').replace(/quarts?$/, 'qt').replace(/watts?$/, 'w')
  return { key, unit: key.replace(/^[\d.]+/, '') }
}

export function hasSpecification(title: string, spec: string) {
  if (!/\d/.test(spec)) return !!includesModel(title, spec)
  const expected = feature(spec).key
  return (title.match(units) ?? []).some((term) => feature(term).key === expected)
}

export function incompatible(specs: string[], title: string) {
  const available = (title.match(units) ?? []).map(feature)
  return specs.filter(spec => /\d/.test(spec)).map(feature).some(({ unit, key }) =>
    available.some((entry) => entry.unit === unit) && !available.some((entry) => entry.key === key))
}

/** A non-exact match must mention the distinguishing design identified in the photo evidence. */
export function matchesVariant(specs: string[], title: string) {
  return specs.filter(spec => !/\d/.test(spec)).every(spec => hasSpecification(title, spec))
}

const extras = /\bwith\b|\bw\s*\/|\s\+|(?<!\d)\sw\s+|,\s+/i
const word = /[\p{L}\d]+/gu
const singular = (value: string) => value.toLowerCase().replace(/([^s])s$/, '$1')

// Sellers append model codes, measurements, colors and condition notes after
// the product name. An unexplained noun there may instead name a component.
const annotation = /^(?:in|model|no|series|size|feet|inches|new|used|tested|working|works|excellent|great|good|refurbished|mint|read|see|free)$/i
const color = /\b(?:black|white|gray|grey|silver|gold|red|orange|yellow|green|blue|purple|pink|brown|beige|metallic)\b/i

/** Identify the primary item using the seller's category, independently of the brand and model.
 * A compatibility reference or an included extra cannot establish what was sold. */
export function saleSubject(category: string, title: string, allowAmbiguous = false) {
  if (/\b(?:empty box|box only|packaging only|missing)\b/i.test(title)) return null
  const [subject] = title.split(extras, 1)
  const [primary] = subject.split(/\bfor\b/i, 1)
  const head = category.match(word)?.at(-1)
  if (!head) return null
  const tokens = [...primary.matchAll(word)]
  const words = tokens.map(token => token[0])
  const index = words.findLastIndex(token => singular(token) === singular(head))
  if (index < 0) return null
  const after = words.slice(index + 1)
  const code = /^[A-Z]{1,3} \d/.test(after.slice(0, 2).join(' '))
  if (after.length && !code && !/\d/.test(after[0]) && !annotation.test(after[0]) &&
      !color.test(after.slice(0, 3).join(' '))) {
    // Detached labels and compound modifiers can describe a variant or
    // name a part. Let the local judge resolve those ambiguities.
    const suffix = primary.slice(tokens[index].index + words[index].length)
    const detached = /^\s+[-–—]\s+/.test(suffix)
    const descriptive = suffix.match(units) && /\b[a-z]+\d/i.test(suffix)
    const shortModifier = after.length <= 3 && compound.test(suffix)
    if (!allowAmbiguous || !(detached || descriptive || shortModifier)) return null
  }

  // A gerund followed by another noun can name a separate item made for
  // the same activity (e.g. a sanding disc sold under a sander's model).
  const stem = singular(head).replace(/er$/, '')
  if (stem.length >= 3 && words.some((token, i) => i + 1 !== index && i + 1 < words.length &&
    token.toLowerCase() === stem + 'ing')) return null
  return subject
}

export function includesModel(title: string, model: string) {
  // Ignore spacing differences but keep complete token boundaries.
  const parts = model.toLowerCase().match(/[\p{L}\d]+/gu)
  return parts && new RegExp('(?:^|[^\\p{L}\\d])' + parts.join('[ -]*') + '(?![\\p{L}\\d])', 'u').test(title.toLowerCase())
}

/** Omitted design details are fine. A competing modifier in the same position is ambiguous. */
export function conflictingVariant(title: string, product: Product) {
  if (!product.variant || includesModel(title, product.variant)) return false
  const beforeType = title.toLowerCase().split(product.category.toLowerCase())[0]
  const modifier = /\b[a-z]+\d+[a-z\d]*\s+([a-z]{3,}[ -][a-z]{3,})\s+$/i.exec(beforeType)
  return beforeType.length < title.length && !!modifier && !color.test(modifier[1])
}

// Only shorten a trailing letter variant. Keep every digit and never infer a
// family from a model ending in a number or a free-form product name.
export function modelFamily(model: string) {
  const parts = /^([a-z]{2,8})[ -]?(\d{2,6})[ -]?[a-z]{1,5}$/i.exec(model)
  if (!parts) return
  const [, prefix, digits] = parts
  // Revision digits can follow variant letters, never extend the numeric core.
  const matches = new RegExp('(?:^|[^\\p{L}\\d])' + prefix + '[ -]?' + digits + '(?:[a-z][a-z0-9]{0,5})?(?![\\p{L}\\d])', 'iu')
  return { name: prefix + digits, matches }
}

/** Do not backfill a broad category search with an explicitly different series. */
export function conflictingModel(title: string, model: string) {
  const code = /^([a-z]{2,8})[ -]?(\d{2,6})/i.exec(model)
  if (!code) return false
  const series = new RegExp('\\b' + code[1] + '[ -]?(\\d+)', 'gi')
  return [...title.matchAll(series)].some(match => match[1] !== code[2])
}
