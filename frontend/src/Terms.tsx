import type { ChangeEventHandler } from 'react'
import { ExternalLink } from 'lucide-react'
import { minimumLiveSales, minimumMatchScore, pricing, proceeds, saleBreakdown, samplePostage, type Comparable, type Review, type Workflow } from '../../shared/listing'
import { money } from './listings'
import { draftSchema, linkedResearch } from '../../shared/review'
import { Field } from './ReviewField'

export type MoneyField = 'askingCents' | 'minimumCents' | 'fees' | 'packaging'
export type EditorProps = {
  review: Review
  update: (fields: Partial<Review>) => void
  amount: (field: MoneyField) => { value: string; onChange: ChangeEventHandler<HTMLInputElement> }
}

function Price({ name, label, amount, required = false }: {
  name: MoneyField; label: string; amount: EditorProps['amount']; required?: boolean
}) {
  const allowZero = name === 'packaging' || (name === 'fees' && !required)
  return (
    <Field name={name}>{(props) => (
      <label>{label}{required && ' (required)'}
        <input {...props} {...amount(name)} type="number" required={required} min={allowZero ? 0 : 0.01}
          step=".01" max="21474836.47" />
      </label>
    )}</Field>
  )
}

export function MarketPrices({ update, amount, research, search }: EditorProps & {
  research: Comparable[]
  search?: Workflow['marketSearch']
}) {
  const listings = linkedResearch(research)
  const comps = search?.provider === 'compsapi'
  const { sales, used, outliers } = saleBreakdown(listings)
  const estimate = pricing(listings, search ? minimumLiveSales : 1)
  const rounded = estimate && estimate.median !== estimate.recommended
  const exactCount = used.filter((sale) => sale.match === 'Exact').length
  const familyCount = used.filter((sale) => sale.match === 'Family').length
  const similarCount = used.length - exactCount - familyCount
  const evidence = listings.map((row, i) => (
    <div key={i} className="evidence">
      <span>
        <a target="_blank" rel="noopener noreferrer" href={row.url}>
          {row.source} <ExternalLink size={14} aria-hidden="true" />
        </a>
        <small>{row.date} · {row.condition} · {row.match === 'Family' || row.match === 'Similar'
          ? <span className="match-badge">{row.match === 'Family' ? 'Same family' : 'Similar item'} · Not exact</span>
          : row.match} · Shipping {row.shipping === null ? 'unknown' : money(row.shipping)}</small>
        {row.rating && <small>
          Match {row.rating.score}/100 · {row.rating.method === 'Rules' ? 'Rules only' : row.rating.method + ' + rules'}
        </small>}
        {row.kind === 'Sold' && !used.includes(row) && <small>{outliers.has(row) ? 'Outlier · excluded'
          : row.rating && row.rating.score < minimumMatchScore ? 'Weak match · excluded' : 'Excluded from estimate'}</small>}
      </span>
      <strong>{search && !comps ? 'Reported' : row.kind} {money(row.price)}</strong>
    </div>
  ))
  return (
    <section>
      <h3>Pricing research</h3>
      {search?.status === 'partial' && <small>Some searches failed. Results may be incomplete.</small>}
      {comps && search.status === 'complete' && <small>
        CompsAPI · {used.length} of {search.returned} US listings used · {outliers.size} outliers excluded.
        Used items sold in the 90 days before the estimate. Prices exclude shipping.
      </small>}
      {!comps && (search?.status === 'complete' || search?.status === 'partial') && <small>
        {used.length} of {sales.length} reported eBay sales matched after filtering. Prices exclude shipping.
        Saved web research. Displayed prices can differ from the final sale amount.
      </small>}
      {estimate ? (
        <div className="estimate">
          <strong>{money(estimate.recommended)} recommended</strong>
          {exactCount < used.length && <small className="match-summary">
            {exactCount} exact {exactCount === 1 ? 'match' : 'matches'}
            {familyCount > 0 && <> · {familyCount} same family</>}
            {similarCount > 0 && <> · {similarCount} similar</>}
          </small>}
          <small>{estimate.count} comparable sales · {money(estimate.low)} – {money(estimate.high)} · {estimate.confidence} confidence
            {rounded && <> · Sold median {money(estimate.median)}</>}
          </small>
          <div className="strategies">
            {[['Quick sale', estimate.quick], [rounded ? 'Near median' : 'Median', estimate.recommended], ['Higher ask', estimate.highAsk]].map(
              ([name, value]) => <button type="button" key={name} onClick={() => update({ askingCents: Number(value) })}>
                {name}<strong>{money(Number(value))}</strong>
              </button>,
            )}
          </div>
        </div>
      ) : <p>{!search ? 'No verified sales found for this item.' :
        search.status === 'unavailable' ? 'Price search unavailable. You can still enter a price.' :
        search.status === 'insufficient-identity' ? 'Too little product information to search for sales.' :
        'At least ' + minimumLiveSales + ' comparable sales are needed for a recommendation.'}</p>}
      {sales.some(row => row.rating) && <small>
        Match scores compare products, independent of price. Scores below {minimumMatchScore} are excluded.
      </small>}
      {evidence.slice(0, 4)}
      {evidence.length > 4 && <details className="more-sales">
        <summary>More sales ({evidence.length - 4})</summary>
        {evidence.slice(4)}
      </details>}
      <div className="field-row">
        <Price name="askingCents" label="Asking price ($)" amount={amount} />
        <Price name="minimumCents" label="Private minimum ($)" amount={amount} />
      </div>
    </section>
  )
}

const measurements = [
  ['weightOz', 'Packed weight (oz)'], ['length', 'Length (in)'], ['width', 'Width (in)'], ['height', 'Height (in)'],
] as const

export function Fulfillment({ review, update, amount }: EditorProps) {
  const { parcel, fulfillment, fees, packaging, markets } = review
  const shipping = fulfillment !== 'pickup'
  // Invalid dimensions must not prevent approval after switching to pickup only.
  function resetPackage(method: Review['fulfillment']) {
    if (method !== 'pickup' || draftSchema.shape.parcel.safeParse(parcel).success) return {}
    return { parcel: { weightOz: 0, length: 0, width: 0, height: 0, confirmed: false } }
  }
  const quote = shipping ? samplePostage(parcel) : null
  const net = (amount: number) => proceeds(amount, quote?.far ?? 0, quote?.far ?? 0, fees, packaging)
  return (
    <section>
      <h3>Marketplaces &amp; delivery</h3>
      <Field name="markets">{(props) => (
        <div className="field-row">
          {(['Facebook', 'eBay'] as const).map((market) => (
            <label className="tick" key={market}>
              <input {...props} type="checkbox" checked={markets.includes(market)} onChange={(e) => {
                const selected = e.target.checked ? [...markets, market] : markets.filter((m) => m !== market)
                const method = !selected.includes('eBay') ? 'pickup' :
                  selected.includes('Facebook') && fulfillment === 'shipping' ? 'both' : fulfillment
                update({ markets: selected, fulfillment: method, ...resetPackage(method) })
              }} />
              {market === 'Facebook' ? 'Facebook Marketplace' : 'eBay'}
            </label>
          ))}
        </div>
      )}</Field>
      {markets.includes('eBay') && (
        <Field name="fulfillment">{(props) => (
          <label>eBay fulfillment
            <select {...props} value={fulfillment} onChange={(e) => {
              const method = e.target.value as Review['fulfillment']
              update({ fulfillment: method, ...resetPackage(method) })
            }}>
              <option value="pickup">Local pickup</option>
              {!markets.includes('Facebook') && <option value="shipping">Shipping only</option>}
              <option value="both">Pickup and shipping</option>
            </select>
          </label>
        )}</Field>
      )}
      {shipping && <>
        <p>Use a padded box. Suggested dimensions are provisional. Check packed measurements and special handling.</p>
        <div className="field-row">
          {measurements.map(([key, name]) => (
            <Field key={key} name={`parcel.${key}`}>{(props) => (
              <label>{name}
                <input {...props} type="number" min="1" value={parcel[key] || ''} onChange={(e) =>
                  update({ parcel: { ...parcel, [key]: Number(e.target.value), confirmed: false } })} />
              </label>
            )}</Field>
          ))}
        </div>
        <Field name="parcel.confirmed">{(props) => (
          <label className="tick"><input {...props} type="checkbox" checked={parcel.confirmed}
            onChange={(e) => update({ parcel: { ...parcel, confirmed: e.target.checked } })} />
            I checked the package size, weight and handling requirements.
          </label>
        )}</Field>
        {quote && <div className="estimate">
          <strong>Demo postage {money(quote.near)} – {money(quote.far)}</strong>
          <small>Near and far examples only. Use calculated shipping paid by the buyer. Verify carrier rates before posting.</small>
        </div>}
      </>}
      <div className="field-row">
        <Price name="fees" label="Estimated fees ($)" amount={amount} required={shipping} />
        <Price name="packaging" label="Packaging ($)" amount={amount} />
      </div>
      <div className="estimate">
        <strong>Estimated proceeds</strong>
        <span>At ask {review.askingCents ? money(net(review.askingCents)) : '—'} · At minimum {review.minimumCents ? money(net(review.minimumCents)) : '—'}</span>
        <small>Assumes the buyer covers postage exactly. Enter fees and packaging above.</small>
      </div>
    </section>
  )
}
