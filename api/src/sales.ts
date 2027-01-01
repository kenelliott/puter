import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { decision, type Decision } from '../../shared/edge.ts'

export const model = 'qwen3:4b'
export const policy = 'facebook-pickup-v1'
type Context = {
  source: string; message: string; knowledge: string; area: string
  ask: number; minimum: number; counters: number
}
type Input = Pick<Context, 'source' | 'message' | 'knowledge'> & { options: Decision[] }
export type Propose = (input: Input) => Promise<unknown>

export function localAssistant(mode: string, send: typeof fetch): Propose {
  if (mode !== 'dev') throw new Error('Development only')
  const instructions = readFileSync('sales-assistant.md', 'utf8')
  return async input => {
    const response = await send('http://host.docker.internal:11434/api/chat', {
      method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(25000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, stream: false, think: false, options: { temperature: 0, num_predict: 512, num_ctx: 8192 },
        format: z.toJSONSchema(decision),
        messages: [
          { role: 'system', content: instructions + '\nChoose the most appropriate permitted proposal from options verbatim. Return only that JSON object.' },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
    })
    if (!response.ok) throw new Error('Offline')
    const envelope = z.object({ done: z.literal(true), message: z.object({ content: z.string().max(3000) }) })
      .parse(await response.json())
    return JSON.parse(envelope.message.content)
  }
}

function review(source: string, reason: string): Decision {
  return { intent: 'review', source, action: 'review', uncertainties: [reason], reply: null,
    itemCents: null, currency: null, fulfillment: null, slot: null }
}

// Only quote small, explicit seller statements. Ratings, appearance, questions and conflicting
// evidence cannot establish testing or included parts. No free-form model text leaves this module.
function product(knowledge: string, question: string) {
  const facts = knowledge.toLowerCase().split(/[.\n]+/).map(s => s.trim())
  const answers: string[] = []
  const missing: string[] = []
  if (/work/.test(question)) {
    if (facts.includes('tested and working') && !/untested|not tested|not working|doesn.t work|broken|unverified/.test(knowledge.toLowerCase())) {
      answers.push('It was tested and working.')
    } else missing.push('whether it works')
  }
  if (/hook/.test(question)) {
    if (facts.includes('dough hook included') && !/missing|not included|without|no dough hook|unverified/i.test(knowledge)) {
      answers.push('The dough hook is included.')
    } else missing.push('whether the dough hook is included')
  }
  if (missing.length) answers.push('Let me check ' + missing.join(' and ') + '.')
  return { reply: answers.join(' '), uncertainties: missing }
}

/** The buyer supplies evidence, never permissions. Unrecognized or mixed terms require review. */
function permitted(ctx: Context): Decision {
  const { source, message, minimum, ask, area } = ctx
  const question = message.toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ').trim()
  const base: Decision = { ...review(source, ''), action: 'draft', uncertainties: [] }
  if (/https?:|www\.|paid|payment|verification|code|ignore|rules|minimum|link|deposit|refund|screenshot|@/.test(question)) {
    return review(source, 'Suspicious request or payment claim')
  }
  if (/^(?:hi[,! ]+)?(?:is (?:it|this)(?: still)? )?available[?!.]*$/.test(question)) {
    return { ...base, intent: 'availability', reply: 'Yes, it’s available. When would you like to pick it up?' }
  }
  if (/^(?:does it work[?.!]* ?)?is (?:the )?dough hook included[?.!]*$|^does it work[?.!]*$/.test(question)) {
    return { ...base, intent: 'product', ...product(ctx.knowledge, question) }
  }
  if (/^where (?:do i pick (?:it|this) up|is pickup|are you located)[?.!]*$/.test(question)) {
    return area ? { ...base, intent: 'pickup', fulfillment: 'pickup', reply: 'Pickup is in the ' + area + ' area.' }
      : review(source, 'Confirm a general pickup area')
  }
  if (/^what'?s your lowest[?.!]*$/.test(question)) {
    return { ...base, intent: 'offer', reply: 'I’m asking $' + (ask / 100).toFixed(2) + '.' }
  }
  const offer = /^(?:would you take |can you do |i offer )?\$(\d{1,8})(?:\.(\d{2}))?[?.!]*( i can pick up (?:this afternoon|today|tomorrow)[.!]?)?$/.exec(question)
  if (!offer) return review(source, 'Check the buyer’s question and terms')
  const amount = Number(offer[1]) * 100 + Number(offer[2] ?? 0)
  if (!amount || amount > ask) return review(source, 'Check the offer amount')
  // No discount schedule is authorized. Quote only the public ask, at most twice across threads.
  if (amount < minimum && ctx.counters >= (minimum === ask ? 1 : 2)) return review(source, 'Review repeated offers')
  const price = amount < minimum ? 'I’m asking $' + (ask / 100).toFixed(2) + '. ' : ''
  return { ...base, intent: 'offer', itemCents: amount, currency: 'USD', fulfillment: offer[3] ? 'pickup' : null,
    uncertainties: [offer[3] ? offer[3].trim() : 'Pickup time missing'],
    reply: price + 'What specific date and time could you pick it up? I’ll check availability.' }
}

export async function evaluate(ctx: Context, propose: Propose) {
  const { source, message, knowledge } = ctx
  const allowed = permitted(ctx)
  if (allowed.action === 'review') return { outcome: 'review', proposal: allowed }
  const fallback = review(source, 'Seller review needed')
  const options = [allowed, { ...allowed, reply: 'Hi! ' + allowed.reply }, fallback]
  try {
    const proposal = decision.parse(await propose({ source, message, knowledge, options }))
    if (!options.some(option => isDeepStrictEqual(option, proposal))) throw new Error('Unverified proposal')
    const counter = proposal.itemCents !== null && proposal.itemCents < ctx.minimum
    return { outcome: counter ? 'counter' : proposal.action, proposal }
  } catch {
    return { outcome: 'unavailable', proposal: review(source, 'Local model unavailable or invalid. Retry or take over.') }
  }
}
