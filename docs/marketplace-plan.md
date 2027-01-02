# Selling on Facebook Marketplace and eBay

Planning draft · December 30, 2026 · [Sales assistant rules and test cases](local-ai-policy.md) · [Engineering rules](../AGENTS.md) · [Agent isolation](agent-isolation.md)

**Goal** — Photograph an item once, approve the listing, then manage buyer conversations and the sale from one screen. The app should tell you what needs attention even when a marketplace action has to happen elsewhere.

## Decisions so far

| You chose | What the app should do |
| --- | --- |
| Personal Facebook profile, local sales | Prepare the post, help with replies, and track your confirmations. Treat Facebook as assisted until personal account access is verified. |
| eBay fulfillment per item | Choose pickup, shipping, or both where supported before publishing. Keep an undecided draft editable. |
| Minimum buyer offer for the item | Compare the item price alone against a private, inclusive floor. Show fees, shipping, and estimated proceeds separately. |
| Confirmed price and pickup time | A local negotiation becomes pending only after the buyer agrees to both and the app can reserve the item and slot. |
| OpenAI for listings and reply suggestions | The worker sends reviewed listing material or the relevant buyer thread and approved facts. Puter enforces sales decisions. |
| Phone push and an in-app inbox | Save an actionable event first, then send a discreet notification that opens the item. |
| Docker-only API and PostgreSQL | Separate development, test and production resources. Use deterministic synthetic seed data for development and integration tests. |

**Proposed starting scope** — One seller, one physical unit per item, USD, fixed prices with optional offers, and one local server. Allow an item to have drafts for both channels. Start with one active channel per unique item until the seller accepts the remaining risk of simultaneous sales.

## A sale from the seller's perspective

Use the [photo-to-listing implementation checklist](listing-pipeline.md) to track capture, research, pricing, agent knowledge, shipping, approval and publication.

1. **Capture a batch.** On the phone, take or select multiple pictures, reorder them, choose a cover, and tap **Next item** to keep groups separate. Autosave each group. Add short notes such as “battery missing” and an optional private shelf or bin location. Resume failed uploads without duplicating items.
2. **Review a draft.** Show photos beside an editable title, description, category, condition, defects, included parts, suggested price and unanswered questions. Flag uncertain model numbers and claims such as “tested.” Label unsupported price suggestions as estimates. Ask for better photos or manual input when needed.
3. **Approve terms.** Pick channels, review each public preview, set asking price and private minimum, and choose fulfillment. For shipping, confirm weight, dimensions, service, who pays and returns. For pickup, select a general area and available windows. Show estimated proceeds at asking price and at the minimum. Block publishing with missing required facts or a minimum above the asking price.
4. **Publish.** Save the approved revision and a separate result for each channel. Editing approved content or terms invalidates queued actions based on the old version. A copied Facebook post stays **Awaiting confirmation** until you record the live URL or confirm publication. A failed eBay post can be retried independently.
5. **Negotiate.** Open the item to see separate buyer threads, offers and proposed replies. The OpenAI adapter handles routine questions and negotiations within [the rules](local-ai-policy.md). A manual takeover pauses further actions for that thread.
6. **Reserve and alert.** A qualifying local agreement reserves the item and time together. The sale panel shows agreed price, date, time zone, pickup instructions, buyer handle, permitted contact details, available history and any outstanding channel updates. A push opens this panel. No pickup slot is required for a shipped order.
7. **Complete or recover.** Confirm local payment and physical handoff separately. For eBay, reconcile the order, payment and pickup proof or tracking. Show a checklist for ending other listings. A no-show opens a review to reschedule or release. A return, refund or disputed payment also requires review.

## Screens

| Screen | Most important interaction |
| --- | --- |
| Inventory | Search by title, SKU or bin. Filter by draft, active, pending, sold, channel and needs attention. Each row shows cover, ask, best current offer, channel status, last confirmation and next action. Tap for detail. |
| Capture and review | Keep taking pictures while earlier drafts generate. Work through the review queue one item at a time. Approve only the visible revision. |
| Item detail | Keep the gallery, price, availability and next action at the top. Show channel previews and links, buyer threads, offers, pickup or shipping details, and an activity timeline below. |
| Inbox and pickups | Prioritize reservations, questions needing facts, expiring offers, pickup reminders and failed synchronization. Open the relevant item and thread, acknowledge, reschedule or take over. |
| Settings | Configure OpenAI adapter, account connections, pickup windows and buffers, approved meeting points, payment methods, notification devices, backups and a global automation pause. |

## Marketplace connections

### Facebook Marketplace

The [Edge extension plan](edge-extension-plan.md) covers the proposed listing sidebar, an unpublished mixer draft trial, OpenAI reply suggestions and the permissions needed for further automation.

Meta documents [partner inventory distribution](https://developers.facebook.com/docs/marketplace/partnerships) and [Page conversations](https://developers.facebook.com/docs/graph-api/reference/page/conversations). Neither establishes access to this personal profile's listings or Messenger threads. Meta also offers its own [Seller app](https://about.fb.com/news/2026/07/introducing-seller-app-facebook-marketplace/), which does not establish third-party access.

Provide ordered photos, per-field copy buttons, an open-Marketplace action, and a place to save the listing link. Paste a buyer message or record the confirmed terms, review a suggested reply, then send it in Messenger. Confirm pending, sold or removed on Facebook as a separate task. **The app cannot alert on an unseen Facebook message.** Keep native notifications on and avoid two auto-responders. Only replace a manual step when an authorized integration supports that specific action.

### eBay

Agents work against synthetic fixtures and fake services. The operator can separately verify the integration with a developer test account and seller authorization. Verify local pickup, shipping, item specifics, seller policies, categories, applicable fees and Best Offer eligibility before enabling each capability.

| Capability | Proposed integration and check |
| --- | --- |
| Photos and listings | Upload selected copies through [Media](https://developer.ebay.com/develop/api/commerce/media_api/image/createImageFromFile). Test [Listing](https://developer.ebay.com/develop/api/sell/listing) for validation, creation, revision and ending with a stable SKU. Record the listing ID and the API that created it. [Inventory](https://developer.ebay.com/api-docs/sell/inventory/overview.html) has separate revision constraints. |
| Offers and messages | Use [Offer](https://developer.ebay.com/develop/api/sell/sell_offer) for formal buyer offers and [Message](https://developer.ebay.com/develop/api/sell/message_api) for threads. A chat promise cannot accept an eBay offer. Keep negotiations and checkout on eBay and respect its [contact rules](https://www.ebay.com/help/policies/payment-policies/offers-buy-sell-outside-ebay-policy?id=4272). |
| Orders | Reconcile [Fulfillment orders](https://developer.ebay.com/develop/api/sell/fulfillment_api/order/getOrders), including direct purchases that bypass negotiation. An [accepted offer](https://www.ebay.com/help/selling/listings/using-best-offer?id=4144) may leave the item purchasable until payment. Show **Awaiting payment** and the actual listing state. Use [eBay pickup confirmation](https://www.ebay.com/help/selling/shipping-items/setting-shipping-options/local-pickup?id=4181) where applicable. |
| Production access | Plan for a public HTTPS receiver for [account deletion notices](https://developer.ebay.com/develop/guides/sell/marketplace-user-account-deletion) since the app will store eBay data. Verify notifications and relay only required events to the private server. Treat access to an API, permission for unattended actions and permission to process data with AI as separate checks under the [API license](https://developer.ebay.com/join/api-license-agreement) and [user agreement](https://www.ebay.com/help/policies/member-behaviour-policies/user-agreement?id=4259). |

## Proposed stack

| Layer | Choice and rationale |
| --- | --- |
| Phone and desktop | Extend the existing pnpm, React, TypeScript and Vite app as an installable web app. React Router gives each item and thread a link. TanStack Query handles refreshes. Use the phone camera or gallery via a file input. |
| Local server | Run the Node.js and TypeScript API with Fastify and shared Zod validation in Docker. Use a worker container for background jobs with a PostgreSQL-backed queue. Keep UI, API and worker in the same repo. |
| Storage | PostgreSQL in Docker with versioned Prisma migrations. Use repeatable synthetic seeds for development and disposable test databases. Only synthetic demo images belong in Git. Store seller originals and resized copies outside the web root and Git. Use Sharp to orient and strip metadata from outgoing copies. Preview photos for visible addresses, faces and labels. Back up the database and photo folders together and test a restore. |
| Draft generation | Server-side [OpenAI Responses API with multiple images](https://developers.openai.com/api/docs/guides/images-vision) and [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs). Send approved photos and public notes only. Set a per-item image budget, allow manual drafts, and review [data controls](https://developers.openai.com/api/docs/guides/your-data). [API billing is separate from ChatGPT](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform). |
| Reply and relevance inference | Use GPT-4.1 mini via the worker’s OpenAI Responses API transport. Only the sales assistant receives the private minimum. Review drafts before sharing them with buyers. |
| Notifications | Persist inbox entries and delivery jobs together. Use [Web Push over HTTPS](https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe) with a service worker and a test-notification button. On [iPhone and iPad](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/), plan for Home Screen installation and permission. Retry delivery without duplicating inbox entries. |
| Access and uptime | Use the dedicated Windows desktop as the initial host. Keep secrets server-side in the OS credential store. Display the last successful sync and whether the OpenAI adapter is available. |
| Verification | Vitest with a 90% minimum for each coverage metric. Every HTTP method and route gets a Docker integration test against migrated PostgreSQL. Playwright covers capture, review, mobile layout and recovery. Agents use fake notifications. The seller checks real delivery separately. |

## Hosting on the dedicated desktop

Keep the dedicated desktop as the host. Run the API, worker and PostgreSQL in their own Docker containers. Use separate Compose projects for development, disposable tests and production, with the production Docker daemon inaccessible to agents. A separate VM or Linux host can provide that boundary. Keep the OpenAI adapter independent so a model swap leaves inventory and manual workflows available. The frontend can use host Vite during development. Serve its built files privately in production.

- **Phone access.** Use [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) for private HTTPS access from the phone. Publish only the app gateway to host loopback. Keep PostgreSQL internal. Restrict model access to the authorized app service. The operator tests cellular access. Keep the future public eBay notification receiver separate.
- **Availability.** Let the display turn off and keep the desktop awake while selling. If it sleeps or loses connectivity, sync and new push alerts pause. Configure automatic startup and recovery for the app and [unattended access for Tailscale](https://tailscale.com/docs/how-to/run-unattended). Test whether the chosen model server starts before Windows sign-in. Keep AI actions paused until it is ready.
- **Operator restart test.** Reboot without signing in. Verify Docker, phone access, saved inventory, worker recovery and a test alert. Reconcile orders and queued actions before resuming automation. Verify a model restart alone leaves the app usable.
- **Optional Linux box.** Consider it for a separate Docker host or encrypted, versioned backups of PostgreSQL and photos. The operator tests restoring a complete item outside the agent environments.

## Records and consistency

- **Item** owns the SKU, photos, facts, storage location, private price rule and availability. Each **channel listing** tracks its own approved revision, price, fulfillment, external ID, URL, last confirmed state, timestamp and outstanding work.
- **Thread** belongs to one listing and one platform buyer ID. Store permitted messages, structured offers, expiry and source evidence for each agreed term. Avoid merging people by display name. Show only permitted feedback or prior interactions with this seller, with source and date. If missing, display **History unavailable**. A buyer's full purchase history is outside the baseline.
- **Reservation** holds one item and a time slot. **Order** tracks platform reference, amount, payment, fulfillment and exceptions. Separate availability, external publication, payment and fulfillment so a local hold never implies remote removal or payment.
- **Action log, job queue and inbox** connect an event to the applicable revision, rule, action, result and alert. Deduplicate incoming events and job attempts. After a timeout, check the remote outcome before repeating any side effect. Keep sensitive content out of logs and push previews.

**Preventing double sales** — A database transaction can stop two local reservations. It cannot stop a simultaneous eBay checkout. Before confirming a local deal for an item also on eBay, lock it locally, verify the listing has ended and check for orders or outstanding commitments. If uncertain, pause and alert. On an eBay sale, block local promises and flag any Facebook listing for manual removal. Never assume a remote update succeeded.

## Build order

| Phase | Deliverable | Ready when |
| --- | --- | --- |
| 0. Isolation and test infrastructure | Docker projects, PostgreSQL migrations and synthetic seeds, fake adapters and endpoint test runner | Prove isolated dev and test data, rejected production targets, no real delivery, repeatable seeding and route coverage before the first endpoint ships. |
| 1. Capture and review | Mobile capture, persistent inventory, photo drafts, edit and approve, detail view, Facebook handoff | Photograph three items back to back, reload, correct a draft, and post one manually without exposing private notes or the floor. |
| 2. Local selling | Thread entry, configurable model in suggestion mode, rule checks, pickup calendar, pending panel, inbox and push | Paste a negotiation, confirm qualifying terms, receive one alert, and resolve a pickup or no-show. A competing buyer cannot get the same hold. |
| 3. eBay testing | Validate seller access, listing lifecycle, order sync, offers, messages and deletion handling | Recreate pickup and shipping examples using sandbox or fixtures. Test payment delay, direct checkout, revoked access, duplicate events and recovery. Verify live permissions separately before enabling writes. |
| 4. Supervised release | Owner-approved live actions, then opt-in automation by action and channel | Pass the [policy tests](local-ai-policy.md#release-tests), demonstrate takeover and recovery, and confirm results on a low-risk item. Enable simultaneous cross-posting only by explicit choice. |

## Decisions before launch

1. Which separate device or storage service will hold backups, and how often should they run?
2. What pickup windows, buffer, meeting points, payment methods and no-show grace period are acceptable?
3. Which categories or values should always require your approval? Should each channel have its own asking price or minimum?
4. What costs should the proceeds estimate include, and which shipping and return options do you want to offer?
5. How long should contact details, messages and photos remain available? Define deletion and backup expiry before storing real buyer data. Keep a separate export of amounts, fees, shipping and original cost for your records.
