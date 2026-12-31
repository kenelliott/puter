import { useLayoutEffect, useRef, useState } from 'react'
import { Alert, Button } from '@mui/material'
import { draftAiLimitCents, limitMessages, matchesResearch, photoPath, publicPost, reviewOriginalDefects, suggestedAgentDescription, suggestedCopy, type Market, type Review } from '../../shared/listing'
import { money, phaseNames, type Details } from './listings'
import { Fulfillment, MarketPrices, type EditorProps, type MoneyField } from './Terms'
import { approvalSchema, draftSchema, rewriteFailure, rewriteFields, rewriteResult, type RewriteFailure, type RewriteField } from '../../shared/review'
import { Field, ReviewErrors } from './ReviewField'

const rewriteMessages: Record<RewriteFailure, string> = {
  unchanged: 'OpenAI returned the same wording. Try adding a specific detail.',
  performance: 'The suggestion made an unverified claim about how the item works. Add any test results to Condition.',
  accessories: 'We could not verify what comes with the item. List included accessories in the description.',
  serial: 'The suggestion mentioned a serial number. Keep private identifiers out of the listing.',
  length: 'The suggestion was too long. Titles can have 80 characters and descriptions can have 5,000 including notes.',
  multiline: 'The suggested title used multiple lines. A title must fit on one line.',
  empty: 'OpenAI returned empty text. Check the item details and try again.',
  invalid: 'OpenAI returned an unexpected response format. Try again or edit manually.',
  refused: 'OpenAI declined the rewrite. Review the public details or edit manually.',
  incomplete: 'OpenAI stopped before finishing the rewrite. Try shortening the text.',
  usage: 'We could not verify the AI usage for this request. You can still edit manually.',
  provider: 'The OpenAI request failed. Try again later.',
  timeout: 'OpenAI took too long to respond. Try again later.',
  expired: 'The request expired or the draft changed before the suggestion arrived. Check the current draft.',
  budget: 'This draft has reached its AI budget. You can still edit it manually.',
}

async function rewriteMessage(response: Response) {
  if (response.status === 429) return rewriteMessages.budget
  if (response.status === 409) return 'This draft changed, is busy or has AI disabled. Your edits are still here.'
  const body = await response.json().catch(() => null)
  const reason = rewriteFailure.safeParse(body?.reason).data
  return reason ? rewriteMessages[reason] : 'No new suggestion was available. Your edits are still here.'
}

export function Gallery({ item }: { item: Details }) {
  const [selected, select] = useState(0)
  const photos = item.workflow!.photos.map((digest) => photoPath(item.sku, digest))
  const evidence = item.workflow!.analysis?.evidence?.filter((entry) => entry.photo === selected + 1)
  return (
    <div className="gallery">
      <img src={photos[selected]} alt={'Item photo ' + (selected + 1)} />
      <div>{photos.map((src, index) => (
        <button type="button" key={src} aria-pressed={index === selected} onClick={() => select(index)}>
          <img src={src} alt={'View photo ' + (index + 1)} />
        </button>
      ))}</div>
      {item.status === 'draft' && evidence?.map((entry, index) => (
        <small key={index}>Photo {entry.photo} · {entry.detail}</small>
      ))}
    </div>
  )
}

function Knowledge({ review, update }: EditorProps) {
  return (
    <section>
      <h3 id="agent-heading">Agent knowledge</h3>
      <small id="agent-help">The agent can use this in replies after approval. It stays off the public listing. Leave out private details.</small>
      <Field name="agentDescription">{(props) => (
        <textarea {...props} aria-labelledby="agent-heading" rows={6} maxLength={12000}
          aria-describedby={['agent-help', props['aria-describedby']].filter(Boolean).join(' ')}
          placeholder="Add details about testing, accessories, compatibility or common buyer questions."
          value={review.agentDescription} onChange={(e) => update({ agentDescription: e.target.value })} />
      )}</Field>
    </section>
  )
}

function Preview({ market, review, full = false }: { market: Market; review: Review; full?: boolean }) {
  const post = publicPost(review, market)
  return (
    <article className="preview">
      <small>{market === 'Facebook' ? 'Facebook Marketplace' : 'eBay'} · {post.fulfillment === 'both' ? 'pickup and shipping' : post.fulfillment}</small>
      <h4>{post.title}</h4>
      <strong>{money(post.askingCents)}</strong>
      <p>{post.condition} · {post.category}</p>
      {full && <p className="description">{post.description}</p>}
    </article>
  )
}

type Command = (action: string, fields?: object) => Promise<void>
function Handoff({ item, send }: { item: Details; send: Command }) {
  const { approval, review, photos } = item.workflow!
  const [message, setMessage] = useState('')
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setMessage('Copied. Confirm the post separately.')
    } catch {
      setMessage('Select the preview text to copy it manually.')
    }
  }
  return (
    <section>
      <h3>Approved · revision {approval!.revision}</h3>
      <p>Only one marketplace can be active. The demo never posts online. Confirm a direct URL only after posting.</p>
      {photos.map((id, i) => <a className="download" key={id} href={photoPath(item.sku, id)}
        download={item.sku + '-' + (i + 1) + '.jpg'}>Photo {i + 1}</a>)}
      {review.markets.map((market) => {
        const post = publicPost(review, market)
        return (
          <section key={market}>
            <Preview market={market} review={review} full />
            <strong>{approval!.states[market]}</strong>
            {market === 'Facebook' ? (
              <div className="copy-actions">
                <Button onClick={() => void copy(post.title)}>Copy title</Button>
                <Button onClick={() => void copy(post.description)}>Copy description</Button>
                <Button onClick={() => void copy(money(post.askingCents))}>Copy price</Button>
                <a href="https://www.facebook.com/marketplace/create/item" rel="noopener noreferrer" target="_blank">Open Marketplace</a>
              </div>
            ) : <Button onClick={() => void send('simulate')}>Simulate eBay post</Button>}
            {message && market === 'Facebook' && <p role="status">{message}</p>}
            <form onSubmit={(event) => {
              event.preventDefault()
              void send('confirm', { market, url: new FormData(event.currentTarget).get('url') })
            }}>
              <label>{market} listing URL<input required name="url" type="url" placeholder="https://" /></label>
              <Button type="submit">Confirm {market} listing</Button>
            </form>
          </section>
        )
      })}
    </section>
  )
}

export function ReviewListing({ item, reload }: { item: Details; reload: () => void }) {
  const work = item.workflow!
  const runs = work.visionRuns ?? []
  const last = runs.at(-1)
  const disabled = work.openai && !item.openai
  const held = runs.reduce((sum, run) => sum + run.heldCents, 0)
  const [review, setReview] = useState(work.review)
  const sameProduct = matchesResearch(work, review)
  const [amounts, setAmounts] = useState<Partial<Record<MoneyField, string>>>({})
  const [editing, setEditing] = useState(!work.approval)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [rewriting, setRewriting] = useState<RewriteField>()
  const [rewriteError, setRewriteError] = useState<{ field: RewriteField; message: string }>()
  const form = useRef<HTMLFieldSetElement>(null)
  const [attempt, setAttempt] = useState<{ action: 'save' | 'approve' }>()
  function validate(action: 'save' | 'approve') {
    const schema = action === 'approve' ? approvalSchema : draftSchema
    // Compare the typed dollars with the integer cents before submitting any rounded amount.
    return schema.superRefine((data, ctx) => {
      for (const field of Object.keys(amounts) as MoneyField[]) {
        const raw = amounts[field]
        if (raw && Number(raw) !== (data[field] ?? 0) / 100) {
          ctx.addIssue({ code: 'custom', path: [field], message: 'Use no more than two decimal places.' })
        }
      }
    }).safeParse(review)
  }
  const validation = attempt && validate(attempt.action)
  const multiple = !!work.analysis?.multiple

  // Focus only on a failed submission. Revalidating while typing must never move the cursor.
  useLayoutEffect(() => {
    if (!attempt) return
    const first = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
    first?.focus({ preventScroll: true })
    first?.scrollIntoView?.({ block: 'center' })
  }, [attempt])

  const update = (fields: Partial<Review>) => {
    const correctingModel = (fields.model !== undefined && work.analysis?.model && review.model === work.analysis.model) ||
      (fields.category !== undefined && work.marketSearch && sameProduct)
    if ('askingCents' in fields || correctingModel) setAmounts({ ...amounts, askingCents: undefined })
    if (correctingModel) {
      setReview({ ...review, ...fields, askingCents: null, parcel: { ...review.parcel, confirmed: false },
        agentDescription: review.agentDescription === suggestedAgentDescription(work.analysis!) ? '' : review.agentDescription })
      return
    }
    setReview({ ...review, ...fields })
  }
  const editor: EditorProps = {
    review, update,
    amount(field) {
      const cents = field === 'fees' && review.fees === 0 && review.fulfillment !== 'pickup' ? null : review[field]
      return {
        value: amounts[field] ?? (cents === null ? '' : String(cents / 100)),
        onChange(event) {
          const raw = event.target.value
          const empty = field === 'fees' || field === 'packaging' ? 0 : null
          setAmounts({ ...amounts, [field]: raw })
          setReview({ ...review, [field]: raw ? Math.round(Number(raw) * 100) : empty })
        },
      }
    },
  }
  async function regenerate(field: RewriteField) {
    if (!work.openai) {
      update({ [field]: suggestedCopy(work.analysis, review, work.notes)[field] })
      return
    }
    const { model, category, condition, title, description, defects } = review
    setRewriting(field)
    setRewriteError(undefined)
    try {
      const fields = rewriteFields.parse({ model, category, condition, title, description, defects })
      const response = await fetch('/api/captures/' + item.sku, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Puter-Client': 'local' },
        body: JSON.stringify({ revision: item.revision, action: 'regenerate', id: crypto.randomUUID(), field, fields }),
        signal: AbortSignal.timeout(55000),
      })
      if (!response.ok) {
        setRewriteError({ field, message: await rewriteMessage(response) })
        return
      }
      const { suggestion } = rewriteResult(field).parse(await response.json())
      setReview((current) => ({ ...current, [field]: suggestion }))
    } catch {
      setRewriteError({ field, message: 'Could not regenerate the ' + field + '. Your edits are still here.' })
    } finally {
      setRewriting(undefined)
    }
  }

  function rewriteButton(field: RewriteField) {
    if (work.openai && (disabled || !work.analysis || multiple)) return null
    return <>
      <button type="button" className="regenerate" onClick={() => void regenerate(field)}>
        {rewriting === field ? 'Regenerating ' + field + '…' : 'Regenerate ' + field}
      </button>
      {rewriteError?.field === field && <Alert severity="warning">{rewriteError.message}</Alert>}
    </>
  }
  const send: Command = async (action, fields) => {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/captures/' + item.sku, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Puter-Client': 'local' },
        body: JSON.stringify({ revision: item.revision, action, ...fields }),
      })
      if (response.status === 409) setError('This draft changed or is unavailable. Reload to see the latest revision.')
      else if (!response.ok) setError('Check listing fields, prices, channels and any package details or links.')
      else reload()
    } catch {
      setError('Unable to save. Check your connection and retry.')
    } finally {
      setBusy(false)
    }
  }

  function save(action: 'save' | 'approve') {
    const result = validate(action)
    if (!result.success || (action === 'approve' && multiple)) {
      setError('')
      setAttempt({ action })
      return
    }
    setAttempt(undefined)
    void send(action, { review: result.data })
  }

  return (
    <fieldset ref={form} disabled={busy || !!rewriting} className="review">
      <ReviewErrors error={validation?.error} multiple={attempt?.action === 'approve' && multiple}>
        <small>{phaseNames[item.phase!]} · {item.sku}</small>
        <Field name="photos">{(props) => (
          <div role="group" aria-label="Item photos" tabIndex={-1} {...props}><Gallery item={item} /></div>
        )}</Field>
        {!editing ? <>
          <Handoff item={item} send={send} />
          <Button onClick={() => setEditing(true)}>Edit approved draft</Button>
        </> : <>
          <div className="estimate">
            <strong>{last || work.openai ? 'Image analysis' : 'Local demo'} · {work.photos.length} photos · {work.attempts} attempts · {money(work.costCents)} estimated</strong>
            {last ? <details>
              <summary>Analysis usage</summary>
              {runs.map((run, i) => <small key={i}>
                {run.model} · {run.outcome} · {run.inputTokens} input tokens · {run.outputTokens} output tokens · {money(run.costCents)}
                {run.failedRequest && <> · {run.failedRequest === 'count' ? 'Counting input' : 'Generating draft'}
                  {run.providerStatus ? ' (HTTP ' + run.providerStatus + ')' : ''}</>}
              </small>)}
            </details> : !work.openai && <small>Only sample products are recognized. Research and postage are simulated. Confirm every claim.</small>}
            {held > 0 && <small>{money(held)} reserved for unconfirmed usage.</small>}
            {work.marketSearch?.provider === 'compsapi' ? <small>
              CompsAPI · {work.marketSearch.cached
                ? 'Cached sales from ' + work.marketSearch.fetchedAt?.slice(0, 10) + ' · No new request'
                : work.marketSearch.searches === 1 ? '1 request'
                  : work.marketSearch.searches ? work.marketSearch.searches + ' requests' : 'No request'}
              {!work.marketSearch.cached && !!work.marketSearch.cachedPages &&
                <> · {work.marketSearch.cachedPages} cached {work.marketSearch.cachedPages === 1 ? 'page' : 'pages'}</>}
            </small> : work.marketSearch && <small>Price research · {work.marketSearch.searches} searches · {
              work.marketSearch.costCents === null ? 'Cost unknown' : money(work.marketSearch.costCents) + ' estimated'
            }</small>}
            {work.analysis && <span>Identification confidence · {work.analysis.confidence}</span>}
            {work.notes && <span>Notes · {work.notes}</span>}
          </div>
          {item.phase === 'failed' && <Alert severity="warning">
            {disabled ? 'OpenAI image analysis is off.' :
              last?.outcome === 'budget' ? 'The remaining analysis budget is too low.' :
              last?.outcome === 'timeout' ? 'Image analysis timed out.' :
              last?.outcome === 'expired' ? 'Image analysis was interrupted.' :
              last?.limit ? limitMessages[last.limit] :
              last?.providerStatus === 429 ? 'OpenAI reported a rate or quota limit. Check the development project’s usage and billing.' :
              last?.providerStatus === 401 || last?.providerStatus === 403 ? 'OpenAI denied access. Check the development project and key permissions.' :
              last?.outcome === 'invalid' ? 'The response could not be verified.' : 'Analysis failed.'}
            {' '}You can complete the draft manually.
            {!disabled && work.attempts < 3 && last?.outcome !== 'budget' &&
              <Button onClick={() => void send('retry')}>Retry analysis</Button>}
          </Alert>}
          {work.analysis?.question && (!review.model || work.analysis.model === review.model || work.analysis.multiple) && (
            <Alert severity="info">{work.analysis.question}</Alert>
          )}
          <div className="field-row">
            <Field name="model">{(props) => (
              <label>Product or model<input {...props} value={review.model} maxLength={120} onChange={(e) => update({ model: e.target.value })} /></label>
            )}</Field>
            <Field name="category">{(props) => (
              <label>Category<input {...props} value={review.category} maxLength={120} onChange={(e) => update({ category: e.target.value })} /></label>
            )}</Field>
          </div>
          <Field name="condition">{(props) => (
            <label>Condition<input {...props} value={review.condition} maxLength={120} onChange={(e) => update({ condition: e.target.value })} /></label>
          )}</Field>
          {work.openai && !disabled && work.analysis && !multiple && <small>
            Regenerate sends your current public text to OpenAI and replaces only the selected field.
            It shares the {money(draftAiLimitCents)} draft limit with image analysis.
          </small>}
          <Field name="title">{(props) => (
            <label>Title<input {...props} value={review.title} maxLength={150} onChange={(e) => update({ title: e.target.value })} /></label>
          )}</Field>
          {rewriteButton('title')}
          <Field name="description">{(props) => (
            <label>Description<textarea {...props} value={review.description} rows={4} maxLength={5000}
              onChange={(e) => update({ description: e.target.value })} /></label>
          )}</Field>
          {rewriteButton('description')}
          <Field name="defects">{(props) => (
            <label>Defects to disclose<textarea {...props} rows={2} value={review.defects} maxLength={500}
              onChange={(e) => update({ defects: e.target.value })} /></label>
          )}</Field>
          {work.openai && reviewOriginalDefects(work.analysis, review) && <Alert severity="info">
            Review the original defect disclosure against your updated condition. It will still appear in the public listing.
          </Alert>}
          <MarketPrices {...editor} research={sameProduct ? work.research : []} search={sameProduct ? work.marketSearch : undefined} />
          <Knowledge {...editor} />
          <Fulfillment {...editor} />
          {review.markets.length > 0 && <h3>Public previews</h3>}
          {review.markets.map((market) => <Preview key={market} market={market} review={review} />)}
          {work.approval && <p>Saving changes will invalidate the previous approval.</p>}
          <div className="review-actions">
            <Button onClick={() => save('save')}>Save draft</Button>
            <Button variant="contained" onClick={() => save('approve')}>Approve</Button>
          </div>
        </>}
        {error && <Alert severity="error" action={<Button onClick={reload}>Reload</Button>}>{error}</Alert>}
      </ReviewErrors>
    </fieldset>
  )
}
