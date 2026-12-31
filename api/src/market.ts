import type { Analysis } from '../../shared/listing.ts'

export type Product = { brand: string; category: string; model: string; specs: string[]; mechanism?: string }
const label = /^[\p{L}\d][\p{L}\d &+'-]{0,49}$/u
const safe = (text: string) => label.test(text) && !/\d{7}|\b(serial|unknown|unsure|unidentified)\b/i.test(text)
const units = /\b(?:\d{1,4}(?:\.\d)?[ -]?(?:qt|quarts?|watts?|w|gb|tb|inch|mm|oz|ml|liters?)|tilt[ -]head|bowl[ -]lift)\b/gi

/** Extract public search terms locally. Never serialize the analysis, notes or photo captions. */
export function productTerms({ brand, category, multiple, confidence, model, evidence, draft }: Analysis): Product | null {
  if (multiple || !safe(brand) || !safe(category)) return null
  const specs = [...new Set(evidence?.flatMap(({ detail }) => detail.match(units) ?? []))].slice(0, 5)
  const exact = confidence === 'high' && safe(model) ? model : ''
  // Proposed copy can rule out an explicit conflict without requiring the term in every title.
  const mechanism = draft?.title.match(/\b(?:tilt[ -]head|bowl[ -]lift)\b/i)?.[0]
  return { brand, category, model: exact, specs, ...(mechanism && { mechanism }) }
}

export function listingUrl(raw: string) {
  const match = /^https:\/\/(?:www\.)?ebay\.com\/itm\/(?:[^/?#]+\/)?([1-9]\d{8,13})\/?(?:[?#].*)?$/i.exec(raw)
  return match && 'https://www.ebay.com/itm/' + match[1]
}

function feature(value: string) {
  const key = value.toLowerCase().replace(/[ -]/g, '').replace(/quarts?$/, 'qt').replace(/watts?$/, 'w')
  return { key, unit: /^(tilthead|bowllift)$/.test(key) ? 'mechanism' : key.replace(/^[\d.]+/, '') }
}

export function hasSpecification(title: string, spec: string) {
  const expected = feature(spec).key
  return (title.match(units) ?? []).some((term) => feature(term).key === expected)
}

export function incompatible(specs: string[], title: string) {
  const available = (title.match(units) ?? []).map(feature)
  return specs.map(feature).some(({ unit, key }) =>
    available.some((entry) => entry.unit === unit) && !available.some((entry) => entry.key === key))
}

/** With no exact model, require positive evidence of a known mechanism in the sold title. */
export function matchesMechanism(specs: string[], title: string) {
  return specs.filter((spec) => feature(spec).unit === 'mechanism').every((spec) => hasSpecification(title, spec))
}

const mixerPart = /\b(?:bowls?(?![ -]?lift\b)|beaters?|whisks?|whips?|hooks?|shields?|attachments?|accessor(?:y|ies)|covers?|bases?|housings?|gears?|cords?|mixer motor|motor assembly|speed control board)\b/i
const includedExtras = /\bwith\b|\bw\s*\/|\s\+|(?:,|\bw)\s+(?=(?:bowl(?![ -]?lift)|attachment|whisk|beater|case|cable))/i
const accessoryPart = /\b(case|cover|charger|adapter|cable|strap|manual|battery|accessory|bag|ear[ -]?pads?|ear[ -]?cups?|ear cushions?|headband|hinges?)\b(?=\s*(?:$|for\b|[.,!-]))/i

/** A model on a compatible bowl identifies the mixer it fits, not the item sold.
 * Match identity on the main product, before any list of included accessories. */
export function saleSubject(category: string, title: string) {
  if (/\b(?:empty box|box only|packaging only|missing motor)\b/i.test(title)) return null
  const [subject] = title.split(includedExtras, 1)
  const accessory = accessoryPart.exec(subject)
  if (accessory && !includesModel(category, accessory[1])) return null
  if (!/^(?:mixers?|.*\b(?:stand|food|kitchen|tilt[ -]?head|bowl[ -]?lift)[ -]+mixers?)$/i.test(category)) return title
  if (!/\bmixers?\b/i.test(subject) || mixerPart.test(subject) || /\b(?:knobs?|decals?|stickers?)\b/i.test(subject)) return null
  return subject
}

export function includesModel(title: string, model: string) {
  // Match WH-1000XM5 across spacing differences without accepting WH-1000XM50.
  const parts = model.toLowerCase().match(/[\p{L}\d]+/gu)
  return parts && new RegExp('(?:^|[^\\p{L}\\d])' + parts.join('[ -]*') + '(?![\\p{L}\\d])', 'u').test(title.toLowerCase())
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
