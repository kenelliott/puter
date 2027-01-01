# Puter for Edge

This development sidebar assists one seller with Facebook Marketplace pickup listings. The seller controls every Facebook action. Keep Facebook notifications on. Puter has no inbox connection.

## Install and pair

1. At the repository root, install the locked workspace dependencies with `pnpm install --frozen-lockfile`. Run `pnpm build:extension`. On Windows, use `pnpm.cmd` if needed.
2. Rebuild the designated Docker development stack with `pnpm stack:up` after reviewing the [development service selection](../README.md#choose-services-for-this-checkout). Demo mode is sufficient. Startup applies migration `0011_edge` and starts the separate suggestion worker. No paid provider is required.
3. In an isolated development profile, open `edge://extensions`, enable developer mode and load the unpacked [extension/dist](dist/) directory. Click the Puter toolbar action in a regular tab. Reload the extension after rebuilding it.
4. Open [Puter on loopback](http://127.0.0.1:5173/). Choose **Edge sidebar** next to Refresh. Paste the extension ID shown in the panel, select **Create pairing code**, then paste the one-time code into the panel within five minutes. Use only this dashboard origin for pairing.
5. **Revoke access** or issuing a new code disconnects the previous installation. Sessions last up to eight hours. Pair again after a browser or API restart. Reconnect after an outage and recheck the item and thread.

The service worker accepts only internal panel messages. It uses a fixed destination with cookies omitted and redirects disabled. The bearer stays in browser session storage. The API binds its digest to the issuing process and extension origin. Pairing protects the dedicated sidebar operations. The local seller dashboard still assumes a trusted development machine. Keep the gateway bound to loopback.

## Prepare a draft

1. In Puter, check the exact product, defects, condition, accessories, description, terms and asking price. Select Facebook and **Enable this revision in the Edge sidebar**. Use only a general area for pickup. Clear the checkboxes for any private or serial-number photos. The first remaining photo becomes the cover. Approve the revision. Earlier approvals require explicit reapproval to appear.
2. Search the sidebar by title or SKU. Check the cover, price and revision. **Prepare Facebook listing** records the start in Puter. It leaves approval at **Awaiting confirmation**. **Draft prepared** means local preparation began. It does not verify anything on Facebook.
3. For a seller-run trial, open **Item for sale**. If a new tab opens, choose the same SKU and **Resume existing draft** in that tab. Check for an existing draft first. Copy the three fields, set the category, condition and pickup area, and attach the numbered JPEGs in order. Compare defects and any AI changes. Choose **Save draft** and stop.
4. Reopen the Facebook draft. Compare all fields, order and cover. Use **Record reopened draft check** for minutes and corrections. Leave the match box clear for any unresolved differences. **Needs review** requires manual correction or removal of the old draft before preparing again. Reapproving a changed revision also triggers this check.
5. Only after a separate decision to publish, confirm the direct live listing URL in Puter. Never submit a draft URL. The extension has no publication or confirmation operation.

## Try a synthetic reply

Use a local Ollama instance with `qwen3:4b` available to Docker Desktop at `host.docker.internal:11434`. Keep the model offline. Only **Suggest reply** and **Retry** request an interpretation. A missing model, invalid response or timeout calls for manual review.

Choose the item explicitly and use synthetic IDs such as `buyer-1` and `thread-1`. Keep one stable buyer ID across that buyer's threads and a distinct thread ID per conversation. Confirm the item and thread. Try “Is this still available?” and the other [synthetic cases](../docs/edge-extension-plan.md#phase-3--draft-replies-locally). Test a second buyer separately.

- Puter records pasted messages in **Messages**. The panel can show two earlier messages from that thread and approval. The model receives only the current question, its source ID, approved Agent knowledge and bounded options.
- For this pilot the worker recognizes explicit approved statements such as “Tested and working.” and “Dough hook included.” Manufacturer ratings alone cannot establish either fact. Unsupported questions and suspicious requests go to seller review.
- The only enabled counter is the public asking price. No discount sequence or automatic time offers are enabled. The seller confirms price and time separately in Puter. The existing pending-pickup transaction enforces stock and slot conflicts.
- **Copy reply** checks the proposal again. Edits stay local to the panel. Nothing is sent or recorded as sent. **Take over** permanently disables suggestions for that thread. **Pause item** and **Pause all** are reversible. Revocation leaves these controls and prior records intact.

## Verification

`pnpm check` runs the dashboard and sidebar suites with independent coverage. `pnpm test:api` exercises the migrated disposable PostgreSQL database and Fastify routes with synthetic inputs. `pnpm check:all` runs both steps.

| Seller trial | Result |
| --- | --- |
| Regular Edge tab and browser restart | Pending live verification. Automated tests use fake tabs and session storage. |
| Installed Facebook web app | Untested. Use a regular Edge tab if the panel is unavailable. |
| Reopened mixer draft, cover and corrections | Pending seller trial. |
| Local Ollama response quality and time saved per reply | Pending local evaluation. |

Form filling, inbox collection, notifications from Facebook, publishing, delivery and automatic reservations remain disabled. Any future integration needs the [separate authorization and release checks](../docs/edge-extension-plan.md#phase-4--decide-what-can-be-automated).
