# Puter

Puter is a local seller dashboard. Browse a photo grid or list, filter by channel or status, search titles and SKUs, and open a listing for pricing and conversations. Messages and Sales show synthetic buyer activity, pickup times and sale amounts. New listing saves an unpublished draft. All examples are local. The app cannot publish, send messages, verify payment or contact a sales channel.

Open an item and choose **Edit listing** to update its title, description, asking price, local status and links. Under **Marketplace links**, choose **Open listing** to open the item in a new tab or **Add link** to enter a direct HTTPS Facebook Marketplace or eBay.com item URL. Clear a field in the editor to remove a link. Puter removes tracking parameters and preserves any separately recorded channels. Demo items start without links.

To permanently delete a listing, open it, select the trash icon (**Delete listing**) and confirm **Delete permanently**. This also works for unfinished photo uploads. Deletion erases local photos, notes, linked conversations and any sale record. Existing eBay and Facebook Marketplace posts stay live. To keep the history, use **Edit listing** and mark it **Removed** instead.

An active item needs an asking price. A local pickup requires an active item without an eBay listing, a confirmed price and a free future half-hour slot. Enter pickup time in the browser's time zone. Details display Central time. Resolve a pending pickup before deletion by recording the sale or confirming an unpaid cancellation. Recording a completed sale requires separate payment and handoff confirmations. Its status and final amount stay fixed when editing listing details.

## Live updates

The dashboard and open listing share one read-only WebSocket at `/api/events` per tab. PostgreSQL sends the API a notification when a listing, photo, conversation or message change commits. The socket carries only a readiness signal and changed SKUs. The browser groups nearby changes and fetches fresh data through the existing HTTP routes. Open editors keep their unsaved fields and original revision.

If the socket disconnects, the tab retries with increasing delays up to 15 seconds and fetches a fresh snapshot on reconnect. Initial HTTP reads and manual saves still work during an outage. Both the Docker gateway and the optional Vite proxy forward WebSocket upgrades.

## Try the photo workflow

With the development stack running, choose **New listing → Try sample photo**. Review the synthetic photo, check the privacy box and select **Generate listing**. Open the item under **Drafts**. To try an ambiguous example, select `frontend/public/products/camera.jpg` from the library. Manual entry is still available below the photo controls.

By default the local worker matches exact synthetic examples. The headphones give a $180 demonstration median and provisional packaging. The camera prompts for model identification. Other images require manual details. The default mode makes no external calls. The gateway is local and unauthenticated. Physical phone access over private HTTPS remains an operator setup task.

Review the public copy, set the minimum, select channels and confirm measurements if shipping. Approval saves a revision. **Simulate eBay post** writes only to an in-memory sink. Copying Facebook text leaves the post unconfirmed. Confirming one direct listing URL marks that channel active locally. See the [implementation checklist and remaining work](docs/listing-pipeline.md).

### Opt in to OpenAI image analysis

Use the same development stack and the confirmed nonproduction project. The [launcher](scripts/dev-vision.mjs) reads the literal `OPENAI_API_KEY` assignment in the approved local source `.env/prd.env` for image analysis. It never sources that file. The [override](docker-compose.vision.yml) grants the [Compose secret](https://docs.docker.com/reference/compose-file/secrets/) and an outbound network to the worker. The browser and API receive only the mode flags.

```powershell
$env:PUTER_IMAGE_ANALYSIS = 'true'
pnpm.cmd stack:up
```

Reload the [dashboard](http://127.0.0.1:5173/). Choose **New listing → Choose from library** and select reviewed test photos of one product. Confirm the OpenAI consent checkbox below the photos and choose **Generate listing**. Look under **Drafts** for the result and **Analysis usage**. The worker sends normalized images and public notes for token counting and generation. Image analysis and rewrites share a [$0.25 estimated limit](docs/image-analysis.md#processing-and-cost-controls) per draft. Original photos remain in local PostgreSQL.

OpenAI handles photo analysis and drafting. With image analysis alone, enter an asking price during review. Enable CompsAPI below for automatic pricing. Shipping rates and publication remain simulated.

### Enable CompsAPI sold prices

The development worker automatically uses the existing Ollama `qwen3:4b` model at `host.docker.internal:11434` for [local match scoring](docs/listing-pipeline.md#3-market-research-and-pricing). It sends one sold title at a time and requests two CPU threads. If the model is unavailable or the draft reaches its scoring limit, the worker continues with rules alone. Each comparable shows which method produced its score. No model download is required to use the rules.

With the additional development switch enabled, the launcher reads the literal `COMPS_API_KEY` assignment from the same approved source as a separate worker-only secret.

```powershell
$env:PUTER_IMAGE_ANALYSIS = 'true'
$env:PUTER_COMPS_API = 'true'
pnpm.cmd stack:up
```

Reload the dashboard, select photos in **New listing** and confirm the disclosure. CompsAPI is the only live pricing provider. The worker starts with the exact model when known. If fewer than three sales qualify, it tries the model family when identifiable and then similar products. Each query uses public product terms and a seven-day cache. A listing can use up to three requests. Review the match badges and linked sales before accepting the price. If too few sales qualify, enter your own price. The private minimum always stays separate. See [pricing research](docs/listing-pipeline.md#3-market-research-and-pricing).

To return to the demo, run the following and reload the browser. Both switches default to off at stack startup. An existing demo capture always stays local. A pending OpenAI capture cannot use a sample result when turned off.

```powershell
$env:PUTER_IMAGE_ANALYSIS = 'false'
$env:PUTER_COMPS_API = 'false'
pnpm.cmd stack:up
```

## Run the development stack

Use Node 26, pnpm 12.31.0 and Docker Desktop with Linux containers on Windows, or a local Linux Docker engine with Compose. Use a dedicated development engine. No credentials or environment files are required.

```sh
pnpm stack:up
```

Open the [dashboard](http://127.0.0.1:5173/), [listings JSON](http://127.0.0.1:5173/api/listings) or [health check](http://127.0.0.1:5173/api/health). The script builds [docker-compose.yml](docker-compose.yml), waits for readiness and leaves the stack running. Use `pnpm.cmd` on Windows if PowerShell blocks the script shim.

- **frontend/** contains React, MUI, TypeScript and Vite. Nginx serves the built UI and routes `/api/` to Fastify. Only the loopback gateway publishes a host port.
- **api/** contains Fastify, Zod validation, PostgreSQL, Prisma migrations and Docker integration tests. The API checks database identity, upgrades the original schema and seeds examples on first use.
- **worker** runs in a separate container on the internal database network. It claims a pending stage for two minutes, releases the database connection during processing and saves only while the same revision and claim are current. Tests always use fakes. The [operator evaluation](docs/image-analysis.md#operator-evaluation) is separate from both stacks.
- **scripts/compose.mjs** pins the local development engine and project, disables implicit environment file loading and isolates each test run. Use this wrapper instead of an unqualified Compose command.

| Command from the repository root | Effect |
| --- | --- |
| `pnpm stack:up` | Start or rebuild after changing code. |
| `pnpm stack:down` | Stop development containers and preserve the PostgreSQL volume. |
| `pnpm install --frozen-lockfile` | Install local dependencies for frontend development and static checks. |
| `pnpm dev` | Optional frontend hot reload at http://127.0.0.1:5174 with the Compose stack running. |
| `pnpm check` | Lint, test, measure coverage, type-check and build the frontend. |
| `pnpm test:api` | Build and test the API inside a unique [Compose test project](docker-compose.test.yml) with temporary PostgreSQL storage and no external service network. |
| `pnpm test:photos` | Prepare a single offline image request from reviewed JPEGs in `Downloads/test images`. See the [image analysis plan](docs/image-analysis.md). No database or model calls. |
| `pnpm test:photos:compare` | Exercise all four mixer photo arrangements with scripted answers. Verify image order and photo citations offline. See [how to read the comparison](docs/image-analysis.md#offline-comparison). |
| `pnpm check:all` | Run both suites, as in CI. Each suite requires 90% lines, branches, statements and functions. |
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
| GET | `/api/listings` | Newest-first seller dashboard, channels, latest message and count per buyer. Excludes the private minimum. |
| GET | `/api/listings/DEMO-5` | Full listing, private minimum, event details and chronological messages grouped by buyer and channel. |
| DELETE | `/api/listings/:sku?revision=1&createdAt=2026-11-12T14%3A00%3A00.000Z` | Use the revision and creation timestamp from listing details. Returns 204 after local deletion, 404 if already gone or 409 for a stale version or pending pickup. No marketplace calls. |
| POST | `/api/captures` | Register a reviewed selection. The UUID, ordered SHA-256 photo digests, public notes and `openai` disclosure identify a retry. Match the current `openai` boolean from `GET /api/listings` or receive 409. Omission means false. Returns the assigned SKU. |
| PUT | `/api/captures/:sku/photos/:digest` | Upload one original as `application/octet-stream`. Accepts JPEG, PNG, WebP or HEIC up to 12 MiB and 10,000 pixels per side, up to 10 distinct files per capture. The last upload queues analysis. |
| GET | `/api/captures/:sku/photos/:digest` | Return a resized JPEG copy with metadata removed. Originals stay in PostgreSQL. |
| PUT | `/api/captures/:sku` | Apply a revision-checked save, approval, failed analysis retry, simulated post or seller confirmation. See [commands](api/src/captures.ts) and [review fields](shared/listing.ts). |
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
  "description": "Minor wear on the top.",
  "askingCents": 12000,
  "minimumCents": 9000
}
```

SKUs use uppercase letters, digits, underscores and hyphens. Prices use positive integer USD cents. A minimum requires an asking price at least as high. For draft replacement at `PUT /api/items/:sku`, supply the current `revision` in place of `sku`. Omitted prices reset to null and an omitted description resets to an empty string. Refresh after a 409 because the draft may be missing, stale or no longer editable.

For `PUT /api/listings/:sku`, send all of `revision`, `title`, `description`, `askingCents`, `status`, `facebookUrl` and `ebayUrl`. Use null for missing links or an unset price. The private minimum stays unchanged. Only include [confirmation](api/src/listing.ts) when recording a pickup, sale or cancellation. Reload the current revision after saving.

## Project guidance

See the [marketplace plan](docs/marketplace-plan.md), [engineering rules](AGENTS.md), [agent isolation](docs/agent-isolation.md), [listing drafter](agents/listing-drafter.md) and [sales assistant](agents/sales-assistant.md).
