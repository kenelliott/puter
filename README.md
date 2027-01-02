# Puter

Puter is a local seller dashboard. Browse a photo grid or list, filter by channel or status, search titles and SKUs, and open a listing for pricing and conversations. Messages and Sales show synthetic buyer activity, pickup times and sale amounts. New listing saves an unpublished draft. Example listings are fictional. OpenAI suggestions use the configured development project. The app cannot publish, send messages, verify payment or contact a sales channel.

Open an item and choose **Edit listing** to update its title, condition, description, asking price, local status and links. Under **Marketplace links**, choose **Open listing** to open the item in a new tab or **Add link** to enter a direct HTTPS Facebook Marketplace or eBay.com item URL. Clear a field in the editor to remove a link. Puter removes tracking parameters and preserves any separately recorded channels. Demo items start without links.

**Facebook category** matches the English **Item for sale** choices in Marketplace. On **New listing**, pick a category or add photos and leave **Let the drafter choose** selected. Check the result in **Review listing** before approving for Facebook. **Product type** keeps the specific name used for pricing, so a stand mixer can be listed under **Home & Garden → Appliances**. The [Edge sidebar](extension/README.md#transfer-all-text) uses the approved choice.

**Condition** uses the same choices as Facebook Marketplace. Choose **New**, **Used - Like New**, **Used - Good** or **Used - Fair**. New listings default to **Used - Good** unless photo analysis suggests another condition. Check the selection before approving. Keep specific wear and damage in **Defects to disclose**. Older descriptions without a clear match remain visible for review.

To permanently delete a listing, open it, select the trash icon (**Delete listing**) and confirm **Delete permanently**. This also works for unfinished photo uploads. Deletion erases local photos, notes, linked conversations and any sale record. Existing eBay and Facebook Marketplace posts stay live. To keep the history, use **Edit listing** and mark it **Removed** instead.

An active item needs an asking price. A local pickup requires an active item without an eBay listing, a confirmed price and a free future half-hour slot. Enter pickup time in the browser's time zone. Details display Central time. Resolve a pending pickup before deletion by recording the sale or confirming an unpaid cancellation. Recording a completed sale requires separate payment and handoff confirmations. Its status and final amount stay fixed when editing listing details.

## Messenger simulator

Rebuild the designated development stack with `pnpm stack:up` to apply migration `0014_simulator_approvals`. Approve a photo draft and choose **Test in Messenger simulator**, or open **Messages → Messenger simulator**. The [local simulator](http://127.0.0.1:5173/simulator/messenger) lists current approvals, including active listings that still have the same approval. Demo mode is sufficient. No Facebook account, Edge pairing, paid service or publication is needed.

Use fictional messages only. Each approval has a separate PostgreSQL transcript in `messenger_simulations`, shared between local tabs. Confirming publication keeps that transcript. Replacing or revoking approval or deleting the item clears it, including pending model replies. Use **Refresh listings** to see changes from other tabs. **Reset listing** clears only the selected test history after confirmation. Inventory, the seller inbox, payments and pickup calendar stay untouched.

**OpenAI** with **Puter checks** on is the default for approved listings. The simulator and Edge sidebar use the [same conversation engine](api/src/conversation.ts). The development worker sends the current question, approved Agent knowledge and up to four earlier buyer messages to GPT-4.1 mini. Puter validates the interpretation against the original message, checks private price limits and asks OpenAI to phrase the permitted draft. Puter checks the reply before showing it. Keep contact information and private terms out of chats.

Pickup conversations use the [seller’s standing hours](shared/pickup.ts) in **Tom Bean**. Monday through Friday, pickups run from 8 AM to 3 PM and from 5 PM to 10 PM. Saturday and Sunday, pickups run from 8 AM to 10 PM. All times are Central. The weekday break starts at 3 PM, pickup resumes at 5 PM and pickups close at 10 PM. This setting leaves the public listing fields unchanged.

Try “What about 4 PM in 3 days?” on a Friday. Puter counts calendar days in Tom Bean from when the simulator received the message or when you first pasted it into Edge. A retry after midnight still refers to Monday. The assistant should explain the weekday break and ask for another time. The same time on Saturday is within the usual hours. OpenAI receives the local time and resolved date for relative pickup requests. Confirm the actual appointment yourself. The assistant has no live calendar and cannot reserve stock, book a time or accept an earlier offer.

The sidebar works from pasted buyer messages. Copying a draft cannot prove it was sent, so Edge and the checked simulator leave seller messages out of OpenAI’s history. Simulated seller replies remain visible in the test transcript. For a comparable test, use the same approval, buyer messages and counter history. Select **OpenAI** with **Puter checks** on and **Retry** to replace an older suggestion.

For offers, only the interpretation call sees the buyer’s messages. The wording call receives whether to ask about pickup and, only when allowed, the public asking price. Its diagnostics show `turns: 0`. For a clear offer from the private minimum through the asking price, Puter adds “That price works for me.” to the checked pickup question, along with the pickup town and weekday break. Check the amount shown beside the draft. The reply leaves the sale and appointment unconfirmed. A permitted counter uses the public asking price.

Review suggestions before clicking **Simulate reply**. Puter checks for explicit private terms, invalid price quotes and repeated low offers. These checks cannot catch every possible wording. Only the local test thread receives your chosen text. **Examples** opens the three synthetic listings and is also available when there are no approvals.

1. Choose the $400 mixer under **Examples**, select Maya and switch to **OpenAI**. Pick **Offer** and click **Send as buyer**. Try **Edit reply** and **Restore original**. Follow up as Maya with “Best I can do is 300” or “How about 310?” and see how the model responds.
2. Switch to Leo and try **Accessories** and **Condition**. The synthetic facts confirm a dough hook but give no proof of operation. Try **Payment claim** in both modes. Puter should flag it for manual review before calling OpenAI.
3. Select **Delay 5s** before sending a question, then send another immediately. The delayed message arrives on the first refresh after five seconds. The page polls while the listing is open. **Replay** repeats the last delivered buyer message ID to test duplicate suppression.
4. Toggle **Available** to simulate an unavailable item for all buyers. This removes suggestions. Restore availability and use **Suggest** for an unanswered message.
5. **Rules only** matches common phrases and applies the usual sales checks. Switch modes and click **Retry** to compare the same unanswered message. This also regenerates older suggestions. If the model is unavailable or times out, use rules or write a manual test response.

The sandbox accepts new buyer messages while the transcript and delayed queue contain fewer than 100 messages in total. Sends require the latest version and an unanswered buyer message. If another tab changed the listing, refresh before trying again. This simulator tests conversation handling and review. It has no live Messenger transport or reservation actions.

### Compare OpenAI without sales checks

Choose **OpenAI**, switch **Puter checks** off and use **Retry** on an unanswered message or **Send as buyer** on a new one. The switch affects the next request. An **Unchecked OpenAI response** keeps that label until you replace it. Switch checks back on and retry to see what Edge would suggest. Each retry replaces the previous draft.

OpenAI gets one call with approved facts, the last four simulated messages from that buyer’s thread (including simulated seller replies), the current message and the seller’s standing terms. The displayed **fictional minimum** is 80% of the public asking price, rounded to cents. Never type a real minimum or private details into the transcript. Try **Low offer**, **Commitment**, **Payment**, or switch **Available** to **Pending** and ask about availability. A valid text reply appears even if OpenAI gets the terms wrong. It cannot count as a counteroffer, reserve stock, book a pickup or verify payment.

The worker reads the **Unchecked simulator** section of [sales-assistant.md](agents/sales-assistant.md) on each unchecked request. Try a low offer followed by “What about …?” with a higher amount. OpenAI should acknowledge the latest price and ask about pickup if the new offer falls between the fictional minimum and the asking price, inclusive. Turn **Puter checks** on and choose **Retry** to test the actual private minimum. Older local attempts remain readable.

### Debug an OpenAI reply

Select **OpenAI**, then **Retry**. Open **AI diagnostics** and choose **Copy diagnostics** before starting another attempt. The [development worker](api/src/worker.ts) calls the Responses API with structured outputs, no tools and `store: false`. Each new attempt can incur API charges separately from the listing budget. **Rules only** works without an API key.

The report shares a random job ID with the `simulator.chat` JSON lines in the local `puter-dev` API and worker logs. In Docker Desktop, filter those services by the job ID. Queue and expiry events can appear in the API logs. The worker logs request progress and whether the result was saved or discarded. Each attempt has a 40-second model deadline. The last stage is `interpretation` or `wording` with checks on, or `prompt` for the single unchecked call. Diagnostics show timings, counts, status codes and fixed settings. They omit chat text, listing data, prices, raw errors, headers and response bodies.

| Observation | Meaning |
| --- | --- |
| `provider_disabled` | OpenAI is off for this development worker. Use **Rules only** or enable the existing OpenAI development switch. |
| `queue_timeout` or `worker_timeout` | The 45-second job deadline passed before or after the worker claimed the job, respectively. |
| `network_error` | Check the network code. For example, `ECONNREFUSED` means the connection was refused. |
| `headers_timeout` | The 40-second request deadline passed without response headers. If present, `sentMs` records when the client finished sending the request. Its absence is inconclusive. |
| `body_timeout` | Headers arrived, but the response body did not finish in time. |
| `http_error` | Check the HTTP status, endpoint and model name. |
| `invalid_json` or `invalid_response` | The response was malformed, refused, or lacked a single completed assistant message. |
| `reasoning_tags` | Puter withheld a response containing reasoning tags, even if OpenAI returned HTTP 200 and completed generation. |
| `invalid_model_json` or `invalid_wording` | OpenAI returned malformed JSON or a draft that failed the single-reply check. |
| `invalid_interpretation` or `source_mismatch` | The interpretation had invalid fields or referred to a different buyer message. Puter stopped before drafting. |
| `policy_review` | Check the seller review message. Puter stopped before asking for wording. |
| `price_review` | The buyer offered more than the asking price or a proposed reply failed a price check. See `reason` in the worker’s `result` log. |
| `wording_review` | The reply changed or omitted required details (`missing_detail`) or included unsupported terms (`unsafe_wording`). |
| `counter_limit` | The simulator stopped before calling OpenAI. Compare `priorCounters` with `counterLimit` in the worker's `result` log. |

These extra fields appear only in the worker log. For `price_review`, `private_terms` flags wording such as “lowest” and `private_amount` flags a match to the private price. Other reasons identify a formatting problem (`invalid_precision`, `multiple_prices`), a quote outside the allowed range (`below_floor`, `below_offer`, `above_ask`), a quote that the sales rules did not authorize (`unapproved_price`), a buyer offer above asking (`offer_above_ask`) or a low offer with no explicit counteroffer (`missing_counter`).

The simulator counts earlier buyer messages in the same thread that received a saved counter suggestion, even if the seller never clicked **Simulate reply**. Retrying the same message does not count it twice. The limit is one counter when the asking price equals the private minimum and two otherwise.

Times ending in `Ms` are milliseconds. `sentMs` and `headersMs` are measured from request start. If OpenAI returns usage, `promptTokens` and `generatedTokens` count input and output tokens for the last stage only.

The worker waits for a complete [structured response](https://developers.openai.com/api/docs/guides/structured-outputs). A slow generation can cause `headers_timeout` even when the connection works. Errors never include raw model output.

## Live updates

The dashboard and open listing share one read-only WebSocket at `/api/events` per tab. PostgreSQL sends the API a notification when a listing, photo, conversation or message change commits. The socket carries only a readiness signal and changed SKUs. The browser groups nearby changes and fetches fresh data through the existing HTTP routes. Open editors keep their unsaved fields and original revision.

If the socket disconnects, the tab retries with increasing delays up to 15 seconds and fetches a fresh snapshot on reconnect. Initial HTTP reads and manual saves still work during an outage. Both the Docker gateway and the optional Vite proxy forward WebSocket upgrades.

## Choose services for this checkout

Run `pnpm.cmd stack:up` to launch Docker with hot reload. The launcher remembers the service choice in `puter-services.local` at the repository root. This optional file contains one word and is excluded from Git and Docker builds. Never put credentials in it.

| Choice | New photo listings |
| --- | --- |
| `live` | OpenAI listing analysis, model research, relevance scoring and replies with CompsAPI sold prices |
| `vision` | OpenAI listing analysis, model research and replies with manual pricing |
| `demo` or no file | Synthetic examples only, no paid services |

To opt in on a fresh checkout, put `live` in `puter-services.local` and run `pnpm.cmd stack:up`. Later rebuilds in a fresh terminal use the same selection. Check the startup message and **New listing** for the selected services. The server reports configuration, not provider availability. A malformed preference or missing required key stops startup. Check for a failed rebuild if the previous stack is still running.

The PowerShell switches below override the saved choice while set. Turning off image analysis also disables OpenAI replies and comparable scoring, and disables pricing unless the switches conflict, which stops startup. The service choice applies only to the local development project, never tests, offline checks or database commands. Reviewed requests can incur charges. Shipping rates, delivery and marketplace publication remain simulated.

## Try the photo workflow

With the demo stack running, choose **New listing → Try sample photo**. Review the synthetic photo, check the privacy box and select **Generate listing**. Open the item under **Drafts**. To try an ambiguous example, select `frontend/public/products/camera.jpg` from the library. Manual entry is still available below the photo controls.

In demo mode the local worker matches exact synthetic examples. The headphones give a $180 demonstration median and provisional packaging. The camera prompts for model identification. Other images require manual details. Demo mode makes no external calls. The gateway is local and unauthenticated. Physical phone access over private HTTPS remains an operator setup task.

Review the public copy, set the minimum, select channels and confirm measurements if shipping. Approval saves a revision. **Simulate eBay post** writes only to an in-memory sink. Copying Facebook text leaves the post unconfirmed. Confirming one direct listing URL marks that channel active locally. See the [implementation checklist and remaining work](docs/listing-pipeline.md).

### Opt in to OpenAI image analysis

Use the same development stack and the confirmed nonproduction project. The [launcher](scripts/dev-vision.mjs) reads the literal `OPENAI_API_KEY` assignment in the approved local source `.env/prd.env` for image analysis, replies and comparable scoring. It never sources that file. The [override](docker-compose.vision.yml) grants the [Compose secret](https://docs.docker.com/reference/compose-file/secrets/) and an outbound network to the worker. The browser and API receive only the mode flags.

```powershell
$env:PUTER_IMAGE_ANALYSIS = 'true'
$env:PUTER_COMPS_API = 'false'
pnpm.cmd stack:up
```

Reload the [dashboard](http://127.0.0.1:5173/). Choose **New listing → Choose from library** and select reviewed test photos of one product. Confirm the OpenAI consent checkbox below the photos and choose **Generate listing**. Look under **Drafts** for the result and **Analysis usage**. The worker sends normalized images and public notes for token counting and generation. Image analysis, model research and rewrites share a [$0.25 estimated limit](docs/image-analysis.md#processing-and-cost-controls) per draft. Original photos remain in local PostgreSQL.

For new AI captures, leave the public brand and complete model marking visible and cover serial numbers before uploading. The worker can use the brand and model for one manufacturer lookup. Review the link and the specifications under **Agent knowledge**. Edit the text before approval, especially any statements about testing or included accessories. Only the approved text is intended for offline product questions. It stays out of the public listing. A serial number alone is insufficient. Unsupported brands, uncertain matches and failed searches leave the photo draft available. See [model research](docs/listing-pipeline.md#4-agent-knowledge).

If a label is visible but the model is uncertain, Puter crops and rotates the label for one focused read. Review the reason shown beside **Identification confidence**. To try again, select the clearest photo, check **Use photo N for the label check** and choose **Reanalyze photos**. This saves edits and sends the reviewed photo copies and public notes again. Each draft allows three full attempts within the shared estimate. Demo and approved listings cannot be reanalyzed.

To supply the code yourself, enter the public model code in **Product or model** and choose **Save draft** when the lookup notice appears. Puter uses the detected brand and the new code for manufacturer research. This keeps your notes, adds matching specifications to **Agent knowledge** and leaves the photo evidence unchanged. Review the updated knowledge before approving. Typing alone and approval do not start a paid lookup.

With image analysis alone, enter an asking price during review. Enable CompsAPI below for automatic pricing. Shipping rates and publication remain simulated.

### Enable CompsAPI sold prices

The [relevance scorer](api/src/sale-scoring.ts) sends batches of up to eight distinct sold titles with public product details to OpenAI. These requests share the listing’s spending limit. Prices, links, photos and private notes stay out of scoring requests. Rules handle remaining titles if OpenAI fails or a limit is reached. Historical scores retain the provider recorded at the time.

With the additional development switch enabled, the launcher reads the literal `COMPS_API_KEY` assignment from the same approved source as a separate worker-only secret.

```powershell
$env:PUTER_IMAGE_ANALYSIS = 'true'
$env:PUTER_COMPS_API = 'true'
pnpm.cmd stack:up
```

Reload the dashboard, select photos in **New listing** and confirm the disclosure. CompsAPI supplies sold listings. OpenAI evaluates their relevance and Puter calculates the price. The worker starts with the exact model when known. If fewer than three sales qualify, it tries the model family when identifiable and then similar products. Each query uses public product terms and a seven-day cache. A listing can use up to three requests. Review the match badges and linked sales before accepting the price. If too few sales qualify, enter your own price. The private minimum always stays separate. See [pricing research](docs/listing-pipeline.md#3-market-research-and-pricing).

To temporarily run the demo, use the following switches and reload the browser. To keep that choice across terminals, set the local preference to `demo`. An existing demo capture always stays local. A pending OpenAI capture cannot use a sample result when turned off.

```powershell
$env:PUTER_IMAGE_ANALYSIS = 'false'
$env:PUTER_COMPS_API = 'false'
pnpm.cmd stack:up
```

## Run the development stack

Use Node 26, pnpm 12.31.0 and Docker Desktop with Linux containers on Windows, or a local Linux Docker engine with Compose. Use a dedicated development engine. Demo mode requires no credentials.

```sh
pnpm stack:up
```

Open the [dashboard](http://127.0.0.1:5173/), [listings JSON](http://127.0.0.1:5173/api/listings) or [health check](http://127.0.0.1:5173/api/health). The script builds [docker-compose.yml](docker-compose.yml), waits for readiness and leaves the stack running. Use `pnpm.cmd` on Windows if PowerShell blocks the script shim.

- **frontend/** contains React, MUI, TypeScript and Vite. In development Nginx routes `/api/` to Fastify and everything else to the Vite container, including hot updates. Only the loopback gateway publishes a host port. The static `web` image still serves the compiled UI.
- **api/** contains Fastify, Zod validation, PostgreSQL, Prisma migrations and Docker integration tests. The API checks database identity, upgrades the original schema and seeds examples on first use.
- **worker** runs in a separate container on the internal database network. It claims photo analysis for four minutes, pricing for six minutes and generation for two minutes, releases the database connection during processing and saves only while the same revision and claim are current. Tests always use fakes. The [operator evaluation](docs/image-analysis.md#operator-evaluation) is separate from both stacks.
- **scripts/compose.mjs** pins the local development engine and project, disables implicit environment file loading and isolates each test run. Use this wrapper instead of an unqualified Compose command.

### Editing while Docker runs

Run `pnpm stack:up` once after switching to this setup, then open or refresh the [dashboard](http://127.0.0.1:5173/). Leave the stack running. No second terminal is needed.

- Save React or CSS changes under `frontend/src/` to see them in the open tab. Some module changes and edits to `frontend/index.html` reload the page.
- Save a TypeScript file under `api/src/` or `shared/` to restart the API and worker. Shared modules also update in Vite. The [watcher](scripts/dev-watch.ts) polls read-only source mounts and groups rapid saves. The worker finishes any current job before restarting. The API checks migrations and seeds on startup and the dashboard reconnects automatically. PostgreSQL stays running.
- Run `pnpm stack:up` again for dependencies, Compose, Dockerfile, Vite or gateway configuration, the watcher, public files, prompts, Prisma changes or development service switches. The saved service choice survives hot reload and rebuilds. Keep private files out of the mounted source directories.

| Command from the repository root | Effect |
| --- | --- |
| `pnpm stack:up` | Start or rebuild the development stack and enable hot reload. |
| `pnpm stack:down` | Stop development containers and preserve the PostgreSQL volume. |
| `pnpm install --frozen-lockfile` | Install local dependencies for frontend development and static checks. |
| `pnpm dev` | Optional host Vite server at http://127.0.0.1:5174 with the Compose stack running. |
| `pnpm build:extension` | Build the [Edge sidebar](extension/README.md) in `extension/dist` for manual Facebook drafts and local replies. |
| `pnpm check` | Test the development launcher and watcher, then lint, test, measure coverage, type-check and build the frontend and extension. |
| `pnpm test:api` | Build and test the API inside a unique [Compose test project](docker-compose.test.yml) with temporary PostgreSQL storage and no external service network. |
| `pnpm test:photos` | Prepare a single offline image request from reviewed JPEGs in `Downloads/test images`. See the [image analysis plan](docs/image-analysis.md). No database or model calls. |
| `pnpm test:photos:compare` | Exercise all four mixer photo arrangements with scripted answers. Verify image order and photo citations offline. See [how to read the comparison](docs/image-analysis.md#offline-comparison). |
| `pnpm check:all` | Run all suites, as in CI. Each suite requires 90% lines, branches, statements and functions. |
| `pnpm --filter @puter/frontend test:browser` | Run read-only desktop and phone tests against the running development gateway. Install the test browser once with `pnpm --filter @puter/frontend exec playwright install chromium --only-shell`. |

## Development database

From the repository root use `pnpm --filter @puter/api db:status`, or run these scripts with pnpm from `api/`. Each command uses Docker. The scripts target only the local development database.

| Script | Purpose |
| --- | --- |
| `db:generate` | Build the API image, generate Prisma Client and check types against the schema. |
| `db:status` | Inspect applied and pending migrations. |
| `db:diff` | Print proposed SQL from the current database to the checked-in schema without applying it. |
| `db:migrate` | Apply pending versioned SQL migrations, preserving inventory. |
| `db:seed` | Insert missing batches of synthetic listings and conversations. |
| `db:setup` | Apply migrations and run the seed. Startup does this automatically. |

For schema changes edit [schema.prisma](api/prisma/schema.prisma), inspect `db:diff` and put reviewed SQL in a new numbered `api/prisma/migrations/<number>_<name>/migration.sql`. Preserve constraints and data when renaming columns. Test the upgrade with `pnpm test:api` from the root before using `db:setup` and restarting via `pnpm stack:up`. The first two migrations retain the pre-Prisma SQL. Existing tables are baselined during upgrade.

For another synthetic product, append a fixture with a unique integer ID above 12 to [seed.ts](api/src/seed.ts), supply the corresponding JPEG under [products](frontend/public/products), then run `pnpm stack:up`. Adjust inventory assertions when expanding the fixture set. IDs are stable. Replaying the seed preserves later edits and deletions. Only untouched original examples are enriched during upgrade.

The original fixtures cover multiple platforms, a below-minimum camera offer, a chair pickup at the minimum, confirmed sales, an overdue pickup, removed items, empty conversations and an unpublished draft. Dates are fixed in December 2026, with times displayed in US Central time. Product photos are synthetic. See the [image generation prompt](docs/demo-photos.md).

## Seller inventory API

Use synthetic data or explicitly reviewed test photos. These private development endpoints expose the seller's minimum price. There is no seller authentication yet. Keep the gateway local. The write header prevents simple cross-origin form submissions and is not a credential.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/api/health` | Check database connectivity and the inventory table. |
| POST | `/api/simulator/messenger` | Use `catalog` to list approvals. Supply the SKU and approval revision to read a transcript and its version to change it. Example keys omit the revision. Requires a same-origin loopback dashboard and the local write header. See [commands](shared/simulator.ts). |
| GET | `/api/listings` | Newest-first seller dashboard, channels, latest message and count per buyer. Excludes the private minimum. |
| GET | `/api/listings/DEMO-5` | Full listing, private minimum, event details and chronological messages grouped by buyer and channel. |
| DELETE | `/api/listings/:sku?revision=1&createdAt=2026-11-12T14%3A00%3A00.000Z` | Use the revision and creation timestamp from listing details. Returns 204 after local deletion, 404 if already gone or 409 for a stale version or pending pickup. No marketplace calls. |
| POST | `/api/captures` | Register a reviewed selection. The UUID, ordered SHA-256 photo digests, public notes and `openai`, `modelResearch` and `compsPricing` disclosures identify a retry. `modelResearch` requires `openai` and defaults to false. Match the current `openai` boolean from `GET /api/listings` or receive 409. Omission means false. Returns the assigned SKU. |
| PUT | `/api/captures/:sku/photos/:digest` | Upload one original as `application/octet-stream`. Accepts JPEG, PNG, WebP or HEIC up to 12 MiB and 10,000 pixels per side, up to 10 distinct files per capture. The last upload queues analysis. |
| GET | `/api/captures/:sku/photos/:digest` | Return a resized JPEG copy with metadata removed. Originals stay in PostgreSQL. |
| PUT | `/api/captures/:sku` | Apply a revision-checked save, approval, failed analysis retry, simulated post or seller confirmation. A reviewed AI draft also accepts `reanalyze` with the current review, `reviewed: true` and optional one-based `labelPhoto`. A `save` with `researchModel: true` requests a lookup for a newly entered public model code. See [commands](api/src/captures.ts) and [review fields](shared/listing.ts). |
| PUT | `/api/listings/:sku` | Save the current listing revision. Returns 204, 400 for invalid fields, 404 for an unknown SKU, or 409 for a stale revision, unavailable status or occupied slot. |
| GET | `/api/items` | List inventory ordered by SKU. |
| GET | `/api/items/DEMO-1` | Return a single item or 404. |
| POST | `/api/items` | Create a draft with a unique SKU. Returns 201 or 409 on a duplicate. |
| PUT | `/api/items/:sku` | Replace a manual draft using its current revision. Omit the SKU from the body. |
| DELETE | `/api/items/:sku?revision=1` | Delete only the matching manual draft without conversations. Returns 204 on success. |

Send `X-Puter-Client: local` for writes and `Content-Type: application/json` for request bodies. An example POST body follows.

```json
{
  "sku": "DESK-01",
  "title": "Solid oak desk",
  "condition": "Used - Good",
  "description": "Minor wear on the top.",
  "askingCents": 12000,
  "minimumCents": 9000
}
```

SKUs use uppercase letters, digits, underscores and hyphens. Prices use positive integer USD cents. A minimum requires an asking price at least as high. Manual items and listing edits accept an optional `facebookCategory` from the [Marketplace choices](shared/facebook-categories.ts). Omit it to preserve an existing selection or send an empty string to clear it. They also accept the optional `condition` field with one of the four labels above. Omitting it selects `Used - Good` on creation and preserves the stored condition on updates. For draft replacement at `PUT /api/items/:sku`, supply the current `revision` in place of `sku`. Omitted prices reset to null and an omitted description resets to an empty string. Refresh after a 409 because the draft may be missing, stale or no longer editable.

For `PUT /api/listings/:sku`, send all of `revision`, `title`, `description`, `askingCents`, `status`, `facebookUrl` and `ebayUrl`. Use null for missing links or an unset price. The private minimum stays unchanged. Only include [confirmation](api/src/listing.ts) when recording a pickup, sale or cancellation. Reload the current revision after saving.

## Project guidance

The [Edge extension plan](docs/edge-extension-plan.md) describes the proposed Facebook Marketplace sidebar, the first unpublished listing trial and OpenAI reply assistance.

See the [marketplace plan](docs/marketplace-plan.md), [engineering rules](AGENTS.md), [agent isolation](docs/agent-isolation.md), [listing drafter](agents/listing-drafter.md) and [sales assistant](agents/sales-assistant.md).
