# Puter for Edge

This development sidebar assists one seller with Facebook Marketplace pickup listings. The seller controls every Facebook action. Keep Facebook notifications on. Puter has no inbox connection.

## Install and pair

1. At the repository root, install the locked workspace dependencies with `pnpm install --frozen-lockfile`. Run `pnpm build:extension`. On Windows, use `pnpm.cmd` if needed.
2. Rebuild the designated Docker development stack with `pnpm stack:up` after reviewing the [development service selection](../README.md#choose-services-for-this-checkout). Demo mode is sufficient. Startup applies migrations through `0013_messenger_simulator` and starts the separate suggestion worker. No paid provider is required.
3. In an isolated development profile, open `edge://extensions`, enable developer mode and load the unpacked [extension/dist](dist/) directory. Click the Puter toolbar action in a regular tab. Reload the extension after rebuilding it.
4. Open [Puter on loopback](http://127.0.0.1:5173/). Choose **Edge sidebar** next to Refresh. Paste the extension ID shown in the panel, select **Create pairing code**, then paste the one-time code into the panel within five minutes. Use only this dashboard origin for pairing.
5. **Revoke access** or issuing a new code disconnects the previous installation. Sessions last up to eight hours. Pair again after a browser or API restart. Reconnect after an outage and recheck the item and thread.

The service worker accepts only internal panel messages. It uses a fixed destination with cookies omitted and redirects disabled. The bearer stays in browser session storage. The API binds its digest to the issuing process and extension origin. Pairing protects the dedicated sidebar operations. The local seller dashboard still assumes a trusted development machine. Keep the gateway bound to loopback.

## Prepare a draft

1. In Puter, check the exact product, Facebook category, defects, condition, accessories, description, terms and asking price. Select Facebook and **Enable this revision in the Edge sidebar**. Use only a general area for pickup. Clear the checkboxes for any private or serial-number photos. The first remaining photo becomes the cover. Approve the revision. Earlier approvals require explicit reapproval to appear.
2. Search the sidebar by title or SKU. Check the cover, price and revision. **Prepare Facebook listing** records the start in Puter. It leaves approval at **Awaiting confirmation**. **Draft prepared** means local preparation began. It does not verify anything on Facebook.
3. Open **Item for sale**. Check for an existing draft first. If a new tab opens, choose the same SKU and **Resume existing draft** in that tab. Use the [transfer controls](#transfer-photos-and-fields) below. Compare the preview with Puter, including defects and any Meta AI edits. For the trial, choose **Save draft** and stop.
4. Reopen the Facebook draft. Compare all fields, order and cover. Use **Record reopened draft check** for minutes and corrections. Leave the match box clear for any unresolved differences. **Needs review** requires manual correction or removal of the old draft before preparing again. Reapproving a changed revision also triggers this check.
5. Only after a separate decision to publish, confirm the direct live listing URL in Puter. Never submit a draft URL. The extension has no publication or confirmation operation.

## Transfer photos and fields

### Transfer all text

1. In a regular Edge tab, open **Item for sale** and resume the matching revision in the panel. Check the listing before transferring anything.
2. Both transfer buttons start disabled for each selection. Only check the permission box if you have verified and documented that the account supports each action you choose, including permission to upload photos if you use that button. Keep that evidence outside Puter. The checkbox records your choice in memory for this selection. If unsure, use the individual **Copy** buttons and paste into each field.
3. Click **Transfer all text**. On first use, Edge can prompt for optional scripting and site access to `www.facebook.com`. This browser permission can persist until revoked in Edge. It does not establish platform authorization. Puter rechecks approval and the active tab after the prompt. It only targets the top-level `/marketplace/create/item` page on that host.
4. Check the preview. Puter tries the empty **Category** dropdown first, fills **Title**, **Price** and **Description**, then checks **Condition**. Both dropdowns require one exact match for the approved value. Existing entries, even partial ones, are left alone. Check the pickup area and complete any fields flagged for manual review.
5. Check the seller-only **SKU** under **More details**. Puter opens this section when needed and fills the empty SKU field with the full identifier shown on **Review listing**. If the field is missing, ambiguous or too short, Puter leaves it alone. Use **Copy SKU** for manual entry if needed.

The transfer sends the five approved listing values and the selected item's SKU to the form. The SKU stays out of the public title and description. The panel receives field names for changes it could verify. There is no automatic retry, save, advance or publish. Changing tabs or leaving the selection clears the local opt-in. The browser grant alone cannot trigger a transfer.

### Transfer all photos

1. Open the matching **Item for sale** form with an empty photo area. Wait for all the approved thumbnails in Puter. Check the count and cover before sharing. The same per-selection permission checkbox and Edge site access apply as for text.
2. Click **Transfer all photos** once. This hands the numbered JPEGs to the photo picker together, cover first. Facebook can upload them immediately, before you save a draft. Transferring text never initiates this upload.
3. Verify the photos, order and upload progress on Facebook. The panel checks the displayed count, which does not guarantee the upload has finished. Puter leaves existing photos and video alone. If the result is uncertain, inspect Facebook and add only missing images manually. There is no automatic retry.

#### Download fallback

- For a folder of JPEGs, click **Download all photos**. Allow Edge's optional downloads permission when prompted. Puter checks each file and asks Edge to reveal the completed folder under `Downloads/Puter/<SKU>-r<revision>-<batch>/`. In File Explorer, sort by name, verify the count, press **Ctrl+A** and drag the selection starting from `01-cover.jpg` onto **Add photos**. Verify the cover and order in the preview.
- Each batch uses a fresh folder. Interrupted downloads can leave files on disk. Check Edge downloads before retrying. If you decline the permission, click individual thumbnails to download them.

### Manual entry

Click **Copy** and paste each field if Marketplace ignores a text drop. The price omits the currency symbol. Match the approved category and condition in the dropdowns. For older approvals showing a category suggestion, select it manually or edit and reapprove the Facebook category in Puter. Check the pickup area manually. **Buyer reply** collapses during preparation and can be reopened at any time.

Puter rechecks approval before copying or downloading. Dragging uses the most recent catalog check and stops offline or after five seconds without a successful check. Switching tabs, changing selections or losing approval clears the gallery. Downloaded files remain on your computer.

## Try a synthetic reply

For a two-sided test without pairing Edge, open [Messages → Messenger simulator](../README.md#messenger-simulator) in Puter. Choose **OpenAI** with **Puter checks** on. Both paths run the [same conversation engine](../api/src/conversation.ts) with the same model, prompts and sales rules. The simulator keeps a separate synthetic transcript. Neither path treats a proposed reply as a sent message.

Enable the existing [OpenAI development service](../README.md#opt-in-to-openai-image-analysis). Reload the unpacked extension after upgrading. **Suggest reply** and **Retry** explicitly request OpenAI processing. Remove contact details first. Interpretation and wording share a 40-second deadline. Failures go to manual review. The extension never receives the API key.

Choose the item explicitly and use synthetic IDs such as `buyer-1` and `thread-1`. Keep one stable buyer ID across that buyer's threads and a distinct thread ID per conversation. Confirm the item and thread. Try “Is this still available?” and the other [synthetic cases](../docs/edge-extension-plan.md#phase-3--draft-replies-locally). Test a second buyer separately.

- Puter records pasted messages in **Messages**. The panel can show two earlier messages from that thread and approval. OpenAI receives the current question, its source ID, approved Agent knowledge and up to four earlier buyer messages from that thread and approval. Puter limits each earlier message to 400 characters and omits flagged messages. Copied drafts do not count as sent replies.
- For this pilot the worker recognizes explicit approved statements such as “Tested and working.” and “Dough hook included.” Manufacturer ratings alone cannot establish either fact. Unsupported questions and suspicious requests go to seller review.
- The only enabled counter is the public asking price. No discount sequence or automatic time offers are enabled. The seller confirms price and time separately in Puter. The existing pending-pickup transaction enforces stock and slot conflicts.
- OpenAI interprets the message and writes a draft using approved facts and buyer context. Pickup conversations use [Tom Bean and the seller’s regular Central time hours](../shared/pickup.ts), even when the listing has a different public area. The assistant asks for another time during the weekday break from 3 PM to 5 PM. Check the time yourself before agreeing to meet. Puter checks the draft for unsupported commitments and rechecks access, inventory and the current thread before saving.
- For offers, Puter verifies the amount against the current message and applies the private price limits. The wording step receives only instructions about pickup and any authorized public asking price. Check the displayed USD amount when the buyer omits the dollar sign.
- **Copy reply** checks the proposal again. Edits stay local to the panel. Nothing is sent or recorded as sent. **Take over** permanently disables suggestions for that thread. **Pause item** and **Pause all** are reversible. Revocation leaves these controls and prior records intact.

## Verification

`pnpm check` runs the dashboard and sidebar suites with independent coverage. `pnpm test:api` exercises the migrated disposable PostgreSQL database and Fastify routes with synthetic inputs. `pnpm check:all` runs both steps.

| Seller trial | Result |
| --- | --- |
| Regular Edge tab and browser restart | Pending live verification. Automated tests use fake tabs and session storage. |
| Installed Facebook web app | Untested. Use a regular Edge tab if the panel is unavailable. |
| Transfer all text | Passed offline against the [sanitized form](tests/fixtures/item-for-sale.html) and a React-controlled preview. The saved page has no open menu and **More details** is collapsed. Tests simulate category and condition menus and the expanded SKU control. The live category menu still needs a seller trial. |
| Transfer all photos and batch download | Tested offline with simulated files, a photo picker and a separate video picker. Live uploads and final order need a seller trial. |
| Reopened mixer draft, cover and corrections | Pending seller trial. |
| OpenAI response quality and time saved per reply | Pending seller evaluation. |

The [form tests](tests/form.test.ts) and [sidebar transfer tests](tests/form-release.test.tsx) cover the saved field structure, duplicate prevention, seller edits, denied access, changed tabs, stale revisions, partial results and recovery. The [photo tests](tests/photo-transfer.test.ts) cover existing photos, capacity, ambiguous controls and incomplete transfers. The fixture keeps the upload controls, counters and five label structures with synthetic IDs. It omits all scripts, account information, original attributes unrelated to the controls and remote resources. The raw capture is unnecessary for tests and stays outside the build.

Follow the [separate authorization and release checks](../docs/edge-extension-plan.md#phase-4--decide-what-can-be-automated). Inbox collection, notifications from Facebook, publishing, delivery and automatic reservations remain disabled.
