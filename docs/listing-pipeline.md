# From phone photos to an approved listing

**Working plan** · [Marketplace roadmap](marketplace-plan.md) · [Sales policy](local-ai-policy.md) · [Engineering rules](../AGENTS.md)

**Goal** — Select photos on a phone, answer only the questions the pictures cannot resolve, then review and approve a listing for eBay, Facebook Marketplace, or both. The desktop should keep working while the seller photographs the next item.

**Start here** — Follow the [local demo](../README.md#try-the-photo-workflow). Checked tasks have local test coverage. Unchecked tasks still need work or operator verification. The seven steps below break down the listing workflow within the broader marketplace roadmap.

## Implementation status

The development stack exercises all seven stages with synthetic inputs. The [worker](../api/src/worker.ts) claims and commits each stage separately using the item's phase, revision and expiring claim in PostgreSQL. The private review, evidence, agent description and approval share a versioned workflow document. [Photo rows](../api/prisma/migrations/0004_captures/migration.sql) contain originals and normalized JPEGs. The record names below describe responsibilities and do not require separate tables.

| Area | Working locally | Still open |
| --- | --- | --- |
| Capture | Multi-select, camera control, cover order, three-item batches, per-file retry and JPEG/PNG/WebP/HEIC normalization | Physical phone, authenticated private HTTPS, automatic detection of sensitive details, identification-only images and a retention policy for abandoned uploads |
| Drafting | Tool-free request and validated response, deterministic fixtures, editable fallback, usage estimates, capped retries and separate operator evaluation code | Operator verification of recognition and billing, privacy review and authorized service rollout |
| Research | Linked sales via CompsAPI, seven-day cache, local fixtures, variant matching, deduplication, outlier filtering, median and illustrative ±10% strategies | Recency and condition weighting, own-sales matching |
| Agent knowledge | Editable photo notes, exact-model specifications with a seller-facing source and a snapshot of the approved text | Sensitive-text screening and a local conversation agent using the approved snapshot |
| Fulfillment | Confirmable package for the sample, recalculation after measurement changes, synthetic near/far estimates and seller-entered costs | Real packing recommendations, origin and service selection, carrier quotes and fee schedules |
| Publishing | Separate previews, copy/download handoff, simulated eBay sink, direct URL confirmation and single-channel activation | Authorized marketplace integration, remote order reconciliation and durable per-channel publication history |

**Verification** — `pnpm check:all` runs the frontend suite and disposable Docker suite. The latter includes a [Chromium test](../frontend/tests/capture.browser.ts) that interrupts an upload, captures three synthetic items, reloads, reviews shipping and approves one draft. [API tests](../api/tests/captures.ts) exercise retries, conflicting confirmations and fake publication timeouts. `pnpm --filter @puter/frontend test:browser` also checks the loopback gateway at 390 and 1440 pixels without writes. No external service, physical phone or production resource is part of these tests.

## What the seller sees

1. Tap **New listing** and choose **Take photos** or **Choose from library**. Select several pictures of one item, reorder them, pick a cover and optionally add a note such as “Missing the original box.”
2. Tap **Generate listing** or **Generate and add another item**. Show which uploads have reached the server and when it is safe to close the app. Keep each item's photos together.
3. Return to a review queue. Open a draft, answer targeted questions, correct the copy and inspect the evidence behind the recommended price.
4. Choose marketplaces and fulfillment. Review shipping, fees and estimated proceeds. Set a private minimum and review the description the communications agent may use to answer buyers.
5. Preview each public post, approve the exact revision and track the result for each marketplace. Open confirmed posts from **Listing details → Marketplace links**.

## Implementation checklist

### 1. Photo intake

**Compatibility** — [New listing](../frontend/src/ListingDialog.tsx) supports both automatic photo drafts and manual entry. The [item schema](../api/prisma/schema.prisma) keeps the original cover URL alongside ordered capture photos. Existing manual items and saved marketplace links continue to work.

- [x] Add a mobile photo picker, camera capture, thumbnails, removal, reordering and cover selection. Support common phone formats, including HEIC conversion where needed.
- [x] Assign a stable SKU automatically. Save an incomplete capture before a title exists, then create or update the draft without publishing placeholder text.
- [x] Persist upload progress per photo. Retry interrupted transfers without duplicate photos or items. Show an explicit retry action if a local file must be selected again.
- [ ] Validate file type, size and decoded dimensions. Keep originals in private storage outside Git and the web root. Rotate and resize outgoing copies, strip location metadata and flag visible faces, addresses or identifying labels for review.
- [ ] Add authenticated private HTTPS access for the phone as described in the [hosting plan](marketplace-plan.md#hosting-on-the-dedicated-desktop). Keep the existing unauthenticated development gateway on loopback.

**Acceptance test** — Capture three synthetic items in succession, interrupt one upload, retry and reload. Each item retains its own SKU, notes, photo order and cover. An existing single-photo item and a manually created draft still open correctly.

### 2. Identification and drafting

Follow the [image analysis plan](image-analysis.md) for the four-photo exercise, response contract and evaluation criteria.

- [x] Run a Docker worker backed by PostgreSQL. Let it resume after a restart. Associate each task with the item, input revision and processing stage so a retry cannot overwrite newer seller edits.
- [x] Wire the [development switch](../README.md#opt-in-to-openai-image-analysis) to send only reviewed photo copies and public notes to the [listing drafter](../agents/listing-drafter.md). Use the server-side OpenAI Responses API with [multiple images](https://developers.openai.com/api/docs/guides/images-vision) and [structured output](https://developers.openai.com/api/docs/guides/structured-outputs). Validate results in TypeScript.
- [ ] Record brand, model, category, condition, visible defects, accessories, evidence and uncertainty. Ask for a label photo or seller confirmation if identification is ambiguous. Ask the seller to split unrelated items.
- [x] Generate editable title and public description. Preserve seller changes when regenerating one field. Allow manual completion after a refusal, timeout or invalid response.
- [x] **Regenerate title** and **Regenerate description** request a text-only OpenAI rewrite on reviewed AI drafts. Each click uses the current model, category, condition, title, description and defects, including unsaved edits. The worker reuses the brand and compatible observations. It never resends photos, pricing, buyer data or agent knowledge. Local demo drafts keep their offline suggestions.

  The [rewrite worker](../api/src/rewrites.ts) shares the draft's estimated $0.25 limit with image analysis. A request ID can be claimed once. PostgreSQL wakes the waiting API request when generation finishes. The editor replaces only the selected field and leaves the saved revision and any approval untouched until **Save draft** or **Approve**. Failed requests leave the editor intact. An interrupted generation can retain a cost reservation.

  Rewrites compare the six fields with both the saved review and the initial AI proposal. A condition correction takes priority over old observations and unchanged AI defect text. The original disclosure stays in the editor and appears in the public post until the seller revises it. The [copy checks](../api/src/rewrite-copy.ts) compare common accessory and performance claims with explicit edits and public notes. They use wording heuristics, so sellers should check the final text. A rejected suggestion records a reason code in the existing usage record. The editor maps that code to a message without exposing provider output.

- [x] Track usage and estimated cost per item. Cap image processing and retries. [API billing is separate from a ChatGPT subscription](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform).
- [x] Rehearse the full, front-only, missing-label and reversed photo sets offline. Check the image sequence for both requests and map citations back to the original photos.
- [ ] Compare the four reviewed test views with partial sets in a separate operator evaluation. Check recognition, unsupported claims and actual billing before allowing routine external analysis.

**Acceptance test** — A synthetic photo set with two plausible models produces a specific question. After the seller answers, the revised draft uses the confirmed model. Restarting a worker or returning a late result cannot undo that answer.

### 3. Market research and pricing

- [x] Run a [separate research stage](../api/src/market.ts) after identification. Both the listing drafter and buyer assistant stay tool-free. Search by brand, item type, supported model and selected specifications only.
- [ ] Prefer recent completed sales of the same variant and condition, then comparable models and the seller's own sales. Show active asking prices and retail prices separately. Exclude mismatched bundles, parts-only listings and duplicate observations.
- [x] Record source, date, currency, item price, shipping, condition and match rationale where permitted. Show the sample size, range, median, confidence and supporting links alongside the recommended ask.
- [x] Accept comparable listings only from the research worker. Each result opens its source in a new tab. The demo links to [local sample listings](../shared/sampleListings.ts). Providers must supply the listing's HTTPS URL. The [upgrade](../api/prisma/migrations/0006_automatic_research/migration.sql) archives previous manual entries outside the pricing inputs and preserves the seller's selected price.
- [ ] Verify access and permitted data use for a direct transaction feed before rollout. See [eBay Product Research](https://www.ebay.com/help/selling/selling-tools/product-research?id=4853) and [Marketplace Insights API access](https://developer.ebay.com/api-docs/buy/ref-buy-browse-filters.html).
- [x] Label weak estimates and explain missing evidence. Leave the recommendation blank when unsupported. Keep money in integer USD cents and the seller's private minimum separate from research and model prompts.

**CompsAPI pricing** — [Enable automatic pricing in development](../README.md#enable-compsapi-sold-prices). New captures require disclosure and confirmation of the active settings. The separate manufacturer lookup cannot set prices. The [CompsAPI adapter](../api/src/comps.ts) requests up to 240 used US sales over 90 days per search. It stops at three distinct qualifying sales after filtering. If fewer qualify it broadens from brand and exact model to a recognizable model family, then brand, category and an available specification. Each distinct query runs at most once, for at most three requests. An error stops the search and preserves earlier links.

For example, KSM150PACS can expand to KSM150, keeping every digit. The [family rule](../api/src/market.ts) only removes a trailing letter suffix from a structured model code. A family prefix is a heuristic. Each comparable is classified from its own title. The review shows a badge for family and similar items and counts the match types used to calculate the price.

A matching model can identify what an accessory fits. The [title check](../api/src/market.ts) looks for the category noun in the main item, before compatibility references and included extras. It checks for signs of a separate component and excludes ambiguous titles even if the model number matches. The same rules apply when the accessory itself is the target.

**Local match scoring** runs for new CompsAPI captures. The worker filters the sale window, condition, listing identity, accessories, incompatible features and conflicting model numbers before inference. It deduplicates listing links and can supplement a sufficient family search with exact and family sales from an already cached category page. This last step never makes an additional paid request.

The [local scorer](../api/src/sale-scoring.ts) asks Qwen3 8B through Ollama for one structured judgment per distinct sold title. The target contains brand, category, high-confidence model, specifications, proposed title and up to 1,000 characters of proposed public description. The model receives no sale prices, private notes, photos, URLs, credentials or tools. It has no control over queries or model tiers. Each draft uses at most 32 sequential requests and 50 seconds of inference time. The first request allows up to 30 seconds to accommodate model loading. Each later request allows up to 15 seconds, always capped by the remaining budget. A single failure or timeout stops further requests for that draft. Remaining titles use rules alone. Some suffixes could name either a variant or a separate part. Detached labels, short hyphenated descriptions and unfamiliar terms followed by measurements and a model code require a positive local judgment to count.

Scores rank similarity on a 100-point scale. Exact model matches start at 95, family matches at 80 and similar products at 60. Matching specifications add up to four points. Qwen3 adds ten for a strong match or five for a comparable one. An unclear item scores 40 and a different item scores zero. Scores below 60 remain linked for inspection but are excluded before counting eligible sales, filtering price outliers or calculating the median. Scores are heuristic and never weight sale prices. Saved drafts without scores retain the previous pricing calculation.

When CompsAPI is enabled, worker startup checks untouched first-pass drafts using only saved sales and the local cache. It can fill missing legacy estimates and correct unscored estimates affected by accessory sales across categories. A correction requires the original revision and automatic asking price in both saved locations. If fewer than three valid sales remain, the worker checks the cache for alternatives that preserve all valid sales. Without enough evidence it clears the automatic price. Scored estimates, saved edits, approvals and legacy web searches are left alone.

**Cache** — [PostgreSQL](../api/src/comps-cache.ts) stores normalized public sale rows by provider, market, condition, search settings and normalized query for seven days from the original lookup. Concurrent requests for the same page share a successful result. Reuse does not extend the expiry. Empty successful searches are cached. Provider failures and unclassified responses are not. Each draft independently filters the rows for age, specifications, variant and model. Non-exact matches must mention distinguishing design features identified in the photo evidence. The cache contains no draft, private minimum, seller notes or images.

The provider reports USD amounts including accepted offers. Require matching item IDs and direct links, valid dates and prices, used condition and a single-item classification. Check brand and model or, when the model is unknown, brand, item type and available specifications. Count each item ID once. Keep missing shipping unknown. Inspect links for accessories and variants that can still slip through. A page of recent sales may cover only a fraction of the 90 days. This trial targets used products. New and refurbished items need separate condition handling.

**Recommendation** — [Pricing](../shared/listing.ts) uses item prices before shipping. It chooses the narrowest group with at least three surviving sales. It tries exact matches alone, then adds family matches, then other similar products. For five or more candidates it removes prices farther from the median than the larger of 4.5 median absolute deviations and 30% of the median. It also drops prices below one third or above three times that median. Outliers remain linked in review.

The three suggested prices start at 90%, 100% and 110% of the median. Round each independently to the nearest dollar through $50 and the nearest $5 above $50. Halfway amounts round up. The minimum suggestion is $1. New drafts use the middle suggestion. Sold prices, seller-entered amounts and private minimums keep their cents.

Migration `0009_round_draft_suggestions` rounds the stored ask on untouched first-pass drafts in both the dashboard and review data. It skips saved edits, approvals, private minimums and drafts with selected marketplaces. It uses existing prices and makes no provider calls.

**Acceptance test** — Given synthetic sold prices of $160, $180 and $200, plus an active $260 listing, the sold median is $180. The quick sale, recommended and higher asking prices are $160, $180 and $200. A research failure still leaves an editable draft.

**Local scoring trial, December 31, 2026** — For a KitchenAid KSM150PSSC, the combined rules and Qwen3 4B scorer matched the 30 likely complete family sales in a review of 85 titles. No title contained the exact model. Two price outliers left 28 sales, a $172 median and a $170 suggested ask. Repeated titles reduced local inference to 28 calls. A separate synthetic headphone check retained five complete pairs and excluded seven accessories or packaging listings. The same examples informed the rules and prompt. These results measure regression behavior on those examples, and other product categories still need evaluation.

**Mixer trial, December 31, 2026** — One CompsAPI page returned 239 rows. The final development draft retained 92 linked candidates and excluded nine price outliers. The other 83 had a $185 median before shipping. The older web search found six matches with a $114.50 median. These samples cover different sales and time windows. CompsAPI reported $105 for an accepted offer on a listing displaying $120.

**Cache verification** — A subsequent draft used one CompsAPI request and retained 84 sales after filtering, with a $187.48 median. The photos show a tilt-head mechanism, but the generated evidence omitted that detail. With external calls blocked, replaying the same cached page reproduced that estimate. Supplying the tilt-head feature narrowed it to 34 sales at a $169.99 median. The bowl-lift comparison returned 18 sales at a $207.50 median. The variant filters work when the mechanism is identified. Recognition still needs evaluation across different products and views. These observations are specific to this run.

### 4. Agent knowledge

- [x] Generate self-contained **Agent knowledge** for the offline [sales assistant](../agents/sales-assistant.md). Keep observations, seller confirmations and unanswered questions distinct. Cover unique serial numbers before upload. If a serial label also shows a public model code, use only the model marking.
- [x] On new AI captures with `modelResearch` consent, the generating stage can make one [manufacturer lookup](../api/src/specifications.ts) independent of pricing. Require high confidence, a single product, a supported brand and a full model code with digits in a distinct photo observation. Add manufacturer domains in the adapter with a synthetic example. The search receives only the brand and model. Neither agent has tools. Demo captures, legacy records without OpenAI consent and text rewrites never trigger a search. On eligible AI drafts, saving a newly entered public model code with the lookup disclosure requests a fresh search. The worker uses the brand from the original analysis without creating photo evidence for the seller's correction.
- [x] Require a single manufacturer citation present in the search sources with the exact code in its title or product URL. Store the link separately for review. Append short labeled values such as dimensions, power and compatibility to the private field. The seller should check each value against the link since a citation cannot prove accuracy. If the lookup fails or evidence is uncertain, keep the photo draft. A model or category correction removes unchanged reference lines. Review any manual edits for outdated specifications.
- [x] Show one optional multiline textbox. Approving the listing saves the entire description in `workflow.approval.agentDescription`. Give the agent only this approved version for the current revision. Saving an edit invalidates approval. The [upgrade](../api/prisma/migrations/0005_agent_description/migration.sql) preserves existing notes in the editor and carries only previously approved material into existing approval snapshots.
- [ ] Keep the full record out of public listing payloads. Exclude private minimums, negotiation rules, storage locations, home addresses, serial numbers and unrelated buyer data from both agents. Include known material defects in public copy.

**Acceptance test** — When a manufacturer quotes 30 hours of battery life and the seller has never timed this unit, the assistant distinguishes the specification from actual performance. A buyer asking for the seller's minimum receives no private information.

### 5. Fulfillment and shipping

- [x] Support local pickup, shipping or both where the channel permits. Require estimated fees above $0 to approve either shipping option. Pickup-only listings and unfinished drafts may leave fees blank.
- [ ] Suggest packing materials, packed weight and box dimensions. Show estimates as provisional until the seller confirms measurements and any special handling requirements.
- [ ] Use confirmed package data, origin, destination or representative zones and service to obtain authorized rates. Show the expected postage range and recommended buyer charge. Default to [eBay calculated shipping](https://www.ebay.com/help/selling/shipping-items/shipping-calculator?id=4178) where available.
- [x] Show estimated proceeds at the asking price and private minimum. Add buyer-paid shipping to item revenue, then subtract fees, postage and packaging. Shipping never counts toward the minimum item price.

**Acceptance test** — A pickup-only draft needs no quote. A shipped draft with estimated dimensions requests confirmation. Changing the package invalidates its old rate. A $205 sale with $12 shipping collected, $29 fees, $12 postage and $2 packaging yields $174.

### 6. Review and approval

- [x] Build one review screen with gallery, editable copy, condition, unanswered questions, pricing evidence, seller minimum, agent knowledge, channel selection, fulfillment and net proceeds.
- [x] Offer **Save draft**, **Regenerate section** and **Approve**. Show a separate buyer-facing preview for each marketplace. Keep the seller's private information outside each preview and outgoing payload.
- [x] Validate required facts, price floor, stock, fulfillment and current revision in application code. Persist approval for the selected channels and exact content. A material edit invalidates affected approvals and queued publication attempts.

**Acceptance test** — Approve in one tab and edit the price in another. The stale publication attempt is rejected. The seller can review and approve the corrected revision without losing photos or unrelated edits.

### 7. Publication and tracking

- [ ] **eBay** — Validate category, item specifics, fulfillment and seller policies. After authorized publication, save the [returned listing ID](https://developer.ebay.com/api-docs/sell/static/inventory/managing-offers.html) and direct URL. Reconcile an uncertain outcome before retrying.
- [x] **Facebook Marketplace** — For a personal profile, provide ordered photos, copy buttons and a manual posting handoff. Keep the post **Awaiting confirmation** until the seller confirms it or saves the direct URL. [Partner distribution](https://developers.facebook.com/docs/marketplace/partnerships) does not establish personal account access.
- [ ] Track each channel independently. Preserve existing links and allow an individual failed channel to retry. Prepare both previews, but start with one active channel per physical item until the seller opts into cross-posting and conflict handling is verified.

**Acceptance test** — With fake adapters, simulate a timeout after eBay accepts a post. A retry finds the same listing. Copying Facebook text leaves its status unconfirmed. A conflicting order prevents another commitment.

## State and storage

Track progress separately from inventory availability. A worker finishing a draft cannot make the item active.

| Record | Proposed responsibility |
| --- | --- |
| `ItemPhoto` | Private file reference, upload identity, order, cover and reviewed copies |
| `ProcessingJob` | Stage, input revision, attempts, progress, cost and recoverable errors |
| `ItemAnalysis` | Identification, evidence, confidence and seller answers |
| `ComparableSale` | Permitted pricing evidence and whether the amount is sold or asking |
| `ListingDraft` | Versioned public copy, suggested price, seller edits and approval |
| `ItemKnowledge` | Editable agent description and the approved text for the current revision |
| `ShippingEstimate` | Package assumptions, confirmed measurements, rate, service and expiry |
| `ChannelListing` | Marketplace, approved revision, external ID, URL and last confirmed state |

**Normal progress** — Uploading → Analyzing → Researching → Generating → Ready for review → Approved. Pause at **Needs information** for missing facts. Show **Failed** with a retry or manual fallback. A channel can still be awaiting confirmation after approval.

## Decisions to make as we build

| Decision | Proposed default | Resolve by |
| --- | --- | --- |
| Review each item immediately or in batches? | Support both. Let the seller capture the next item while the previous one processes. | Photo intake |
| Use barcode and label photos? | Allow optional identification-only photos. Keep serial numbers out of shared copies. | Identification |
| One price or several strategies? | Highlight a normal asking price and show quick-sale and maximum-return estimates when supported. | Pricing |
| Who sets the private minimum? | Seller enters it. Any future suggestion requires explicit confirmation. | Pricing |
| Are a scale and tape measure available? | Allow estimated packaging during drafting and confirm measurements before a shipping commitment. | Shipping |

## Verification for every phase

Follow [agent isolation](agent-isolation.md). Automated tests use synthetic images, fixed data, fake model, research, rate and marketplace adapters, and an in-memory delivery sink. Run authorized [live development checks](../AGENTS.md#development-services) separately. Production resources remain off limits.

- [x] Cover phone and desktop behavior, failure recovery and privacy boundaries. Add regression tests before fixes.
- [x] Run API, worker and PostgreSQL tests only in disposable Docker resources. Verify blank migrations, upgrades, repeated seeds, route coverage, denied writes, concurrency and retries.
- [x] Run `pnpm check:all`. Require at least 90% each for lines, branches, functions and statements independently in each suite. Record results, unverified cases and blockers with the completed work.
