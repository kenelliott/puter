import { z } from 'zod'
import { rewriteResult, type RewriteFailure, type RewriteField } from '../../shared/review.ts'
import { serial } from './drafting.ts'
import { readProposal } from './vision.ts'

const performance = /\b(?:works perfectly|fully functional)\b/gi
const uncertain = /\b(?:not|no|never|without|untested|unknown|unconfirmed|unsure|may|might|cannot|doesn't|isn't|don't|can't)\b/i

function clauses(text: string) {
  return text.toLowerCase().replaceAll('’', "'").split(/[.!;\n]+/).map(part => part.trim())
}

// Compare the promised object, not just the verb: a confirmed bowl can't authorize a whisk.
function includedObjects(clause: string) {
  const objects: string[] = []
  for (const match of clause.matchAll(/\b(?:includes?|comes with)\b\s*([^;]*?)(?=\s+and\s+(?:has|is|comes with|includes?|works)\b|$)/g)) {
    objects.push(match[1])
  }
  const passive = /^(.*?)\s+(?:is|are) included\b/.exec(clause)
  if (passive) objects.push(passive[1])
  return objects.map(object => object.replace(/\b(?:a|an|the)\b/g, '').replace(/[\s-]+/g, ' ').trim())
}

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' })
type CheckedCopy = { suggestion: string } | { reason: RewriteFailure }

// A pictured component is not a promise of inclusion. Drop only whole sentences
// so removing an unsupported claim cannot turn a qualification into an assertion.
function checkClaims(text: string, field: RewriteField, facts: string[]): CheckedCopy {
  const confirmed = facts.flatMap(clauses).filter(part => !uncertain.test(part) && !part.includes('?'))
  const accessories = new Set(confirmed.flatMap(includedObjects))
  const operation = new Set(confirmed.flatMap(part => part.match(performance) ?? []))
  if (clauses(text).some(part => part.match(performance)?.some(claim => !operation.has(claim)))) {
    return { reason: 'performance' }
  }
  const parts = [...sentences.segment(text)]
  const safe = parts.filter(({ segment }) => clauses(segment).every(part =>
    includedObjects(part).every(object => object && accessories.has(object))))
  if (safe.length === parts.length) return { suggestion: text }
  if (field === 'title' || !safe.length) return { reason: 'accessories' }
  return { suggestion: safe.map(part => part.segment.trim()).join(' ') }
}

const singleSuggestion = z.strictObject({ suggestion: z.string().trim() })
const refusal = z.object({ output: z.array(z.object({ content: z.array(z.object({ type: z.string() })).optional() })) })

/** Return only validated copy or a bounded reason. Never persist provider content on rejection. */
export function checkRewrite(result: unknown, field: RewriteField, current: string, notes: string,
  facts: string[]): CheckedCopy {
  if (z.object({ status: z.literal('incomplete') }).safeParse(result).success) return { reason: 'incomplete' }
  if (refusal.safeParse(result).data?.output.some(message => message.content?.some(part => part.type === 'refusal'))) {
    return { reason: 'refused' }
  }
  let suggestion: string
  try {
    suggestion = singleSuggestion.parse(readProposal(result)).suggestion
  } catch {
    return { reason: 'invalid' }
  }
  if (!suggestion) return { reason: 'empty' }
  if (serial.test(suggestion)) return { reason: 'serial' }
  if (field === 'title' && /[\r\n]/.test(suggestion)) return { reason: 'multiline' }
  const checked = checkClaims(suggestion, field, facts)
  if ('reason' in checked) return checked
  suggestion = checked.suggestion
  const text = field === 'description' && notes && !suggestion.endsWith(notes) ? suggestion + '\n' + notes : suggestion
  if (!rewriteResult(field).safeParse({ suggestion: text }).success) return { reason: 'length' }
  if (text.toLowerCase() === current.toLowerCase()) return { reason: 'unchanged' }
  return { suggestion: text }
}
