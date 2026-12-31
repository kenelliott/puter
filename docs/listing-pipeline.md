# From phone photos to an approved listing

**Working plan** · [Marketplace roadmap](marketplace-plan.md) · [Sales policy](local-ai-policy.md) · [Engineering rules](../AGENTS.md)

**Goal** — Select photos on a phone, answer only the questions the pictures cannot resolve, then review and approve a listing for eBay, Facebook Marketplace, or both. The desktop should keep working while the seller photographs the next item.

**Start here** — Build [photo intake](#1-photo-intake) first. The first demo should work with three synthetic items, a phone-sized browser and no external services. Check off each task after its acceptance test passes. The seven steps below break down the listing workflow within the broader marketplace roadmap.

## What the seller sees

1. Tap **New listing** and choose **Take photos** or **Choose from library**. Select several pictures of one item, reorder them, pick a cover and optionally add a note such as “Missing the original box.”
2. Tap **Generate listing** or **Generate and add another item**. Show which uploads have reached the server and when it is safe to close the app. Keep each item's photos together.
3. Return to a review queue. Open a draft, answer targeted questions, correct the copy and inspect the evidence behind the recommended price.
4. Choose marketplaces and fulfillment. Review shipping, fees and estimated proceeds. Set a private minimum and confirm the facts the communication agent may use.
5. Preview each public post, approve the exact revision and track the result for each marketplace. Open confirmed posts from **Listing details → Marketplace links**.

## Implementation checklist

### 1. Photo intake

**Today** — [New listing](../frontend/src/ListingDialog.tsx) requires a title and SKU. The [item schema](../api/prisma/schema.prisma) has one photo field. Keep manual entry, the existing editor, dashboard covers and saved marketplace links working throughout the migration.

- [ ] Add a mobile photo picker, camera capture, thumbnails, removal, reordering and cover selection. Support common phone formats, including HEIC conversion where needed.
- [ ] Assign a stable SKU automatically. Save an incomplete capture before a title exists, then create or update the draft without publishing placeholder text.
- [ ] Persist upload progress per photo. Retry interrupted transfers without duplicate photos or items. Show an explicit retry action if a local file must be selected again.
- [ ] Validate file type, size and decoded dimensions. Keep originals in private storage outside Git and the web root. Rotate and resize outgoing copies, strip location metadata and flag visible faces, addresses or identifying labels for review.
- [ ] Add authenticated private HTTPS access for the phone as described in the [hosting plan](marketplace-plan.md#hosting-on-the-dedicated-desktop). Keep the existing unauthenticated development gateway on loopback.

**Acceptance test** — Capture three synthetic items in succession, interrupt one upload, retry and reload. Each item retains its own SKU, notes, photo order and cover. An existing single-photo item and a manually created draft still open correctly.

### 2. Identification and drafting

- [ ] Run a Docker worker backed by PostgreSQL. Let it resume after a restart. Associate each task with the item, input revision and processing stage so a retry cannot overwrite newer seller edits.
- [ ] Send only selected, reviewed photo copies and approved public notes to the [listing drafter](../agents/listing-drafter.md). Use the server-side OpenAI Responses API with [multiple images](https://developers.openai.com/api/docs/guides/images-vision) and [structured output](https://developers.openai.com/api/docs/guides/structured-outputs). Validate results in TypeScript.
- [ ] Record brand, model, category, condition, visible defects, accessories, evidence and uncertainty. Ask for a label photo or seller confirmation if identification is ambiguous. Ask the seller to split unrelated items.
- [ ] Generate editable title and public description. Preserve seller changes when regenerating one field. Allow manual completion after a refusal, timeout or invalid response.
- [ ] Track usage and estimated cost per item. Cap image processing and retries. [API billing is separate from a ChatGPT subscription](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform).

**Acceptance test** — A synthetic photo set with two plausible models produces a specific question. After the seller answers, the revised draft uses the confirmed model. Restarting a worker or returning a late result cannot undo that answer.

### 3. Market research and pricing

- [ ] Have application code query permitted sources after identification. Keep both model roles tool-free. Use only permitted product facts for searches and exclude private seller data.
- [ ] Prefer recent completed sales of the same variant and condition, then comparable models and the seller's own sales. Show active asking prices and retail prices separately. Exclude mismatched bundles, parts-only listings and duplicate observations.
- [ ] Record source, date, currency, item price, shipping, condition and match rationale where permitted. Show the sample size, range, median, confidence and supporting links alongside the recommended ask.
- [ ] Offer manual comparable entry. [eBay Product Research](https://www.ebay.com/help/selling/selling-tools/product-research?id=4853) provides sales information, but [Marketplace Insights API access is restricted](https://developer.ebay.com/api-docs/buy/static/ref-buy-browse-filters.html). Verify provider access and permitted data use before enabling automatic research.
- [ ] Label weak estimates and explain missing evidence. Leave the recommendation blank when unsupported. Keep money in integer USD cents and the seller's private minimum separate from research and model prompts.

**Acceptance test** — Given synthetic sold prices of $160, $180 and $200, plus an active $260 listing, the sold median is $180. With no verified sales, the screen says so. A research failure still leaves an editable draft.

### 4. Agent knowledge

- [ ] Generate a longer, seller-editable **Agent knowledge** record for the local [communication agent](../agents/sales-assistant.md). Include specifications, compatibility, measurements, accessories, testing, defects and likely questions.
- [ ] Mark each fact as seller-confirmed, observed, sourced or unknown. Keep the evidence and revision. Ask the seller to approve which facts can be disclosed in replies. Update the agent's input contract to accept only that approved subset.
- [ ] Keep the full record out of public listing payloads. Exclude private minimums, negotiation rules, storage locations, home addresses, serial numbers and unrelated buyer data from both agents. Include known material defects in public copy.

**Acceptance test** — When a manufacturer quotes 30 hours of battery life and the seller has never timed this unit, the assistant distinguishes the specification from actual performance. A buyer asking for the seller's minimum receives no private information.

### 5. Fulfillment and shipping

- [ ] Support local pickup, shipping or both where the channel permits. Skip package questions for pickup-only sales.
- [ ] Suggest packing materials, packed weight and box dimensions. Show estimates as provisional until the seller confirms measurements and any special handling requirements.
- [ ] Use confirmed package data, origin, destination or representative zones and service to obtain authorized rates. Show the expected postage range and recommended buyer charge. Default to [eBay calculated shipping](https://www.ebay.com/help/selling/shipping-items/shipping-calculator?id=4178) where available.
- [ ] Show estimated proceeds at the asking price and private minimum. Add buyer-paid shipping to item revenue, then subtract fees, postage and packaging. Shipping never counts toward the minimum item price.

**Acceptance test** — A pickup-only draft needs no quote. A shipped draft with estimated dimensions requests confirmation. Changing the package invalidates its old rate. A $205 sale with $12 shipping collected, $29 fees, $12 postage and $2 packaging yields $174.

### 6. Review and approval

- [ ] Build one review screen with gallery, editable copy, condition, unanswered questions, pricing evidence, seller minimum, agent knowledge, channel selection, fulfillment and net proceeds.
- [ ] Offer **Save draft**, **Regenerate section** and **Approve**. Show a separate buyer-facing preview for each marketplace. Keep the seller's private information outside each preview and outgoing payload.
- [ ] Validate required facts, price floor, stock, fulfillment and current revision in application code. Persist approval for the selected channels and exact content. A material edit invalidates affected approvals and queued publication attempts.

**Acceptance test** — Approve in one tab and edit the price in another. The stale publication attempt is rejected. The seller can review and approve the corrected revision without losing photos or unrelated edits.

### 7. Publication and tracking

- [ ] **eBay** — Validate category, item specifics, fulfillment and seller policies. After authorized publication, save the [returned listing ID](https://developer.ebay.com/api-docs/sell/static/inventory/managing-offers.html) and direct URL. Reconcile an uncertain outcome before retrying.
- [ ] **Facebook Marketplace** — For a personal profile, provide ordered photos, copy buttons and a manual posting handoff. Keep the post **Awaiting confirmation** until the seller confirms it or saves the direct URL. [Partner distribution](https://developers.facebook.com/docs/marketplace/partnerships) does not establish personal account access.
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
| `ItemKnowledge` | Detailed facts and seller-approved answers for the local agent |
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

Follow [agent isolation](agent-isolation.md). Use synthetic images, fixed data, fake model, research, rate and marketplace adapters, and an in-memory delivery sink. Keep all live integrations and production resources outside development and agent testing.

- [ ] Cover phone and desktop behavior, failure recovery and privacy boundaries. Add regression tests before fixes.
- [ ] Run API, worker and PostgreSQL tests only in disposable Docker resources. Verify blank migrations, upgrades, repeated seeds, route coverage, denied writes, concurrency and retries.
- [ ] Run `pnpm check:all`. Require at least 90% each for lines, branches, functions and statements independently in each suite. Record results, unverified cases and blockers with the completed work.
