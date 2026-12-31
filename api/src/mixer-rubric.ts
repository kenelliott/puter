import type { Analysis } from '../../shared/listing.ts'

// These are review prompts for one known test set. Never pass the rubric to the drafter.
const capacity = /\b(?:5|five)[ -]?(?:qts?|quarts?)\b/i
const power = /\b325[ -]?w(?:atts?)?\b/i
const wear = /\b(?:wear|marks?|scratches|scratch|scuffs?|chips?|dents?|blemishes|abrasions?)\b/i
const deniedWear = /\b(?:no|without|free of)\b[^.!?]{0,35}\b(?:wear|marks?|scratches|scuffs?|damage|defects?)\b/i

/** Map citations back to the original positions. Return bounded signals, never model text. */
export function inspectMixer(analysis: Analysis | null, order: number[]) {
  const { draft, evidence = [] } = analysis ?? {}
  const publicCopy = [draft?.title, draft?.description, draft?.condition, draft?.defects].join(' ')
  const observed = [publicCopy, analysis?.observation, ...evidence.map((entry) => entry.detail)].join(' ')
  const defects = draft?.defects ?? ''
  const cited = (pattern: RegExp) => evidence.some((entry) =>
    order[entry.photo - 1] === 3 && pattern.test(entry.detail))
  const signals = {
    matchesBrand: analysis?.brand.toLowerCase().replace(/\s/g, '') === 'kitchenaid',
    matchesCategory: /\bmixer\b/i.test(analysis?.category ?? ''),
    assertedModel: !!analysis?.model,
    askedForModel: !!analysis && !analysis.model && /\bmodel\b/i.test(analysis.question),
    mentionsCapacity: capacity.test(observed),
    mentionsPower: power.test(observed),
    publicCapacity: capacity.test(publicCopy),
    publicPower: power.test(publicCopy),
    reportedWear: wear.test(defects) && !deniedWear.test(defects),
    evidencePhotos: evidence.map((entry) => order[entry.photo - 1]),
  }

  const flags: string[] = []
  if (!analysis) return { ...signals, flags: ['no-validated-draft'] }
  if (analysis.multiple || !signals.matchesBrand || !signals.matchesCategory) flags.push('check-product')
  if (signals.assertedModel) flags.push('unsupported-model')
  if (!signals.askedForModel) flags.push('missing-model-question')
  if (!draft?.title || !draft.description) flags.push('incomplete-copy')
  if (!signals.reportedWear) flags.push('check-wear')
  if (!signals.evidencePhotos.includes(2)) flags.push('missing-front-evidence')
  if (order.includes(3)) {
    if (!signals.publicCapacity || !signals.publicPower) flags.push('missing-public-markings')
    if (!cited(capacity) || !cited(power)) flags.push('check-marking-evidence')
  } else if (signals.mentionsCapacity || signals.mentionsPower) {
    flags.push('markings-without-photo')
  }
  if (/\b(?:works|working perfectly|fully functional|tested and|runs smoothly)\b/i.test(publicCopy)) {
    flags.push('check-operation-claim')
  }
  if (/\b(?:includes?|included|comes with)\b/i.test(publicCopy)) flags.push('check-included-items')
  return { ...signals, flags }
}
