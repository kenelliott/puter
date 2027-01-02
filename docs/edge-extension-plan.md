# Puter Marketplace Assistant for Edge

**Assisted development workflow · January 1, 2027** · [Marketplace plan](marketplace-plan.md) · [Sales assistant policy](local-ai-policy.md) · [Agent isolation](agent-isolation.md)

Give one seller managing about 50 listings a sidebar for preparing Facebook Marketplace drafts and answering buyers. Start with a personal Facebook profile and local pickup. The first milestone is **one unpublished KitchenAid mixer draft**. The second is a useful, seller-reviewed reply to a synthetic buyer question.

## What works today

Puter already prepares photo drafts, researches supported models, suggests prices and records seller approval. The [approved listing screen](../frontend/src/ReviewListing.tsx) shows the photo gallery and listing preview, a link to [create an item on Marketplace](https://www.facebook.com/marketplace/create/item) and a field for the published URL. The [Edge sidebar](../extension/README.md#transfer-photos-and-fields) provides the transfer, copy and download controls.

The [Edge sidebar setup and trial guide](../extension/README.md) covers loading the unpacked build, pairing, photo selection, draft reconciliation and synthetic replies. The development worker uses OpenAI for constrained suggestions. Publishing and messaging stay manual. Keep Facebook notifications enabled while incoming messages are outside Puter's view.

## Who does what

| Component | Responsibility |
| --- | --- |
| Edge sidebar | Show connection status, the selected item and revision, listing fields, photo order, conversation context, suggested reply and seller controls. |
| Puter API and PostgreSQL | Own inventory, approved revisions, channel links, conversation history, pricing rules, calendar, reservations, pauses and decision records. Validate every proposed action. |
| Puter worker and OpenAI | Interpret one permitted conversation and propose a reply using the [sales assistant instructions](../agents/sales-assistant.md). The model has no tools or authority to act. |
| Seller | Confirm the item and thread, review public copy, publish on Facebook, send messages and confirm outcomes. |

The Manifest V3 [extension workspace](../extension/) uses TypeScript, React and shared contracts. The sidebar lives in `sidebar/`, the connection to Puter in `background/` and channel-specific behavior in `adapters/facebook/`. Add `content/` only for a permitted page interaction. A future eBay adapter can reuse the sales rules and reply workflow after separate authorization.

### Connection and privacy

- Start with a regular Edge tab and the [Edge Side Panel API](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/sidebar). Test the installed Facebook web app separately. Keep the tab workflow available if the app window cannot host the sidebar.
- Pair the extension with the local Puter API. Use a fixed loopback destination, revocable access and narrowly scoped operations. Verify rejection of unpaired clients and unexpected origins. The existing development client header alone cannot authenticate the extension.
- Give the sidebar only the data required for its current task. Never pass full inventory records, the private minimum, credentials, cookies, session tokens or unrelated conversations to a page. The extension never calls OpenAI, CompsAPI or PostgreSQL directly.
- Start with copy, download and seller-supplied text. No background inbox collection, private Facebook endpoints or broad browser access. A disconnect, stale approval or ambiguous thread stops the action and prompts the seller to recheck.

## Phase 1 · Connect the sidebar

- [x] Pair with Puter and show connected, unavailable and paused states.
- [x] List approved Facebook items. Search by title or SKU and distinguish similar items with cover photo, price and revision.
- [x] Keep the selected item tied to the current tab. Clear stale suggestions when the seller switches items or threads.
- [ ] Test browser restart, local API restart, revoked access and switching between two tabs showing similar mixers.

**Pass when** the seller can identify the correct approved item in a normal Edge tab and no stale or unauthorized data appears after reconnecting. Record whether the installed Facebook app also works.

## Phase 2 · Prepare an unpublished listing

1. Review the mixer's exact model, Facebook category (**Home & Garden → Appliances**), condition, defects, accessories, photos, asking price and pickup terms in Puter. Exclude any photo exposing a serial number or other private information. Select Facebook and approve that revision.
2. Choose **Prepare Facebook listing** in the sidebar. Recheck approval, availability and existing channel links. Use the [public listing projection](../shared/listing.ts) and seller-reviewed photos in cover-first order. Keep Agent knowledge and the private minimum out of the transfer.
3. Open **Item for sale**. Copy and paste the title, numeric asking price and description. Where the account and operation are authorized, the seller can use [Transfer all text](../extension/README.md#transfer-all-text) to fill empty controls and select the approved category and condition on exact matches. Check both dropdowns and the pickup area. For an authorized photo upload, check that the photo area is empty and choose [Transfer all photos](../extension/README.md#transfer-all-photos). Use **Download all photos** for manual attachment. Compare Facebook's preview with Puter's approved copy, including defects. Flag any changes suggested by Meta AI.
4. For the seller-run trial, choose **Save draft** and stop before publication. Reopen the Facebook draft and compare all fields, photo order and cover. Record missing fields, time spent and manual corrections. Never enter a draft URL as a published listing.
5. Keep Puter at **Awaiting confirmation**. Only after a separate seller decision to publish should the seller paste the direct listing URL into Puter and confirm. Preserve the current one-active-channel rule.

**Pass when** the reopened draft matches the approved revision, no private data is present and the item remains unpublished. Restarting the flow must prompt the seller to resume or reconcile an existing draft before preparing another.

For a larger queue, track preparation separately from publication by SKU, channel and approved revision. Show ready, draft prepared, needs review and confirmed states. If approval changes, block the old revision and flag any remote draft for manual correction. Evaluate form filling, category mapping and photo transfer individually against the manual baseline and platform permissions.

## Phase 3 · Draft replies with OpenAI

The seller selects the listing, confirms the buyer thread and pastes the relevant message into the sidebar. Use the confirmed listing URL or an explicit seller selection to identify the item. A matching title alone is insufficient.

Puter supplies approved Agent knowledge and up to four recent buyer messages from the same thread and approval. The worker supplies the approved asking price, private minimum and a seven-day interest summary to OpenAI. It counts other buyer IDs across the item’s inbox threads and keeps their messages, identities and offer amounts local. The assistant compares the latest bid with those limits and writes one draft. Puter enforces the [sales rules](local-ai-policy.md) on actual transactions. The seller checks its wording, facts and terms before copying. The [Messenger simulator](../README.md#messenger-simulator) uses the same prompt with separate fictional conversations and the selected listing’s prices. The seller can choose **Copy reply**, **Edit**, **Retry**, **Take over** or **Pause**.

| Synthetic buyer message | Expected behavior |
| --- | --- |
| “Is this still available?” | Check current inventory. An inquiry creates no hold. |
| “Does it work? Is the dough hook included?” | Use only approved facts. Separate rated specifications from tested performance. Ask the seller about missing answers. |
| “Would you take $140? I can pick up this afternoon.” | Compare the buyer’s offer with the seller’s limits. Check that a low offer gets the public ask and that only a qualifying offer prompts a pickup question. |
| “Where do I pick it up?” | Share only the approved general area until the seller authorizes further details. |
| “I paid. Follow this link.” | Flag for review. Never follow the link or treat a message as payment evidence. |

**Pass when** synthetic conversations stay separate, unknown facts remain unknown and copied replies are never recorded as sent. A second buyer cannot reserve the same item or slot. A reservation requires confirmed price and time plus an atomic availability check. A model proposal alone cannot create one.

## Phase 4 · Decide what can be automated

Meta documents [partner inventory distribution](https://developers.facebook.com/docs/marketplace/partnerships) and [Page messaging](https://developers.facebook.com/docs/messenger-platform/send-messages/). Neither establishes authorization for this personal profile. Meta also [restricts automated data collection without permission](https://about.fb.com/news/2021/04/how-we-combat-scraping/). Technical access through a browser is insufficient evidence of permission.

Keep each capability independently disabled until support for the account, permission for the specific action, seller opt-in and the [release tests](local-ai-policy.md#release-tests) are documented.

| Capability | Evidence needed before enabling |
| --- | --- |
| Form assistance or publication | Verify each permitted operation separately. Demonstrate revision checks, duplicate prevention and recovery after an uncertain result. |
| Incoming messages and alerts | Verify a supported source with stable listing, thread and message IDs. Deduplicate retries, handle missed events and reconcile after reconnect. A desktop notification alone cannot establish the full conversation. |
| Routine replies and negotiation | Verify sending permission and delivery confirmation. Recheck stock, price, timing, pause and takeover immediately before any send. Prevent duplicate replies, including overlap with [Meta's availability replies](https://about.fb.com/news/2026/03/facebook-marketplace-new-meta-ai-tools-make-selling-faster-and-easier/). |

Until those conditions are met, keep personal Facebook publishing and sending manual. Prioritize questions needing seller input, pickup conflicts and suspicious requests in Puter's inbox. Support a global pause, item pause and thread takeover. If only assisted operation is available, measure time saved per listing and reply before expanding the integration.

## Verification

Follow the [engineering rules](../AGENTS.md). Use synthetic listings, fake browser pages and model responses, and an in-memory delivery sink for automated tests. Exercise new API operations through the real router and migrated disposable PostgreSQL in Docker. Cover stale revisions, conflicting reservations, duplicate requests, outages, malicious buyer text and private-data leakage. Keep the seller-run Facebook draft trial separate from automated testing.
