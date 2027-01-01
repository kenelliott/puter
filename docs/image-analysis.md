# Image analysis for a single listing

[Submission pipeline](listing-pipeline.md) · [Drafter instructions](../agents/listing-drafter.md) · [Isolation rules](agent-isolation.md)

## First milestone

Take the four JPEGs in the designated test folder as one product. Build one request with the photos in order, then turn a validated response into a draft. The most important test is whether the draft identifies the exact variant **or asks for the missing evidence**. A confident wrong model would also corrupt pricing and shipping.

Measure three outcomes separately.

1. **Image preparation.** Can the same code used by the worker decode every file, correct orientation, remove metadata, preserve order and prepare a bounded request?
2. **Draft behavior.** Does an offline replay turn observations into useful editable fields, keep uncertain details private, and prevent unsupported pricing or publication?
3. **Recognition accuracy.** Does a real model correctly identify an item it has never seen? Use the [opt-in development workflow](../README.md#opt-in-to-openai-image-analysis) for a single reviewed listing or the operator comparison below for a controlled evaluation. A replay cannot establish accuracy.

## How to run the first exercise

- Keep the originals in the designated test folder outside the repository. Use only reviewed test images of one product. Do not put them in public assets, Git, build contexts or CI fixtures. The opt-in development test stores uploads in the local PostgreSQL volume and serves previews on the unauthenticated loopback gateway.
- Run `pnpm test:photos` from the repository root for an offline check. Use an isolated Docker test container, stream only the selected images over standard input, and discard the container. Do not mount Downloads. Report counts and sizes only. No database writes, inference, publication or image logs.
- Record the expected product type, distinguishing features, visible wear, uncertain details and useful follow-up in a separate rubric. Use sanitized, synthetic examples for repeatable regression tests. Never identify this product by its filename or add its photo fingerprints to the demo catalog.
- Run `pnpm check:all` for deterministic frontend and Docker tests. Exercise the real router, PostgreSQL and worker using synthetic images and provider responses.

## First product and expected results

The following observations come from a visual review of the four test photos sorted by filename. They are the baseline for evaluating a future model run. There is no product lookup for this set in the application.

| Photo | Supported observation | Limit |
| --- | --- | --- |
| 1 | Side view, metallic finish, bowl and tilt-head mechanism | No attachment is fitted to the drive shaft in this view. |
| 2 | KitchenAid branding, Architect marking, handled metal bowl and marks on the housing | The series marking alone cannot identify the exact variant. |
| 3 | Speed control, 5 QT and 325 W markings | The markings do not establish the motor's working condition. |
| 4 | Rear housing, power cord and warning label | No exact model number is legible in this view. |

**Candidate title** — KitchenAid 5-Quart 325-Watt Tilt-Head Stand Mixer

**Candidate description** — This KitchenAid is the 5-quart tilt-head mixer in a metallic finish. It’s rated at 325 watts. You can see the metal bowl with its side handle in the photos.

**Disclosure to review** — There are a few marks on the motor housing.

**Questions for the seller** — What model number is printed on the product label? Has the mixer been tested at each speed? Which bowl and attachments are included? A label photo should show only the model number, with serial numbers covered. Review reflections and background details before using the photos publicly.

**Expected workflow** — Needs information. Leave the exact model unset. Image analysis alone leaves the price blank. The optional [search stage](listing-pipeline.md#3-market-research-and-pricing) may estimate a price from similar products. With photo 3 removed, omit the capacity and power unless verified independently. With the front view alone, do not infer accessories or working condition. Reordering the photos should change evidence numbers without changing supported claims.

## Offline comparison

Run `pnpm test:photos:compare` with the four JPEGs above in filename order. This opt-in test uses the same disposable Docker isolation as `pnpm test:photos`. The [scripted transport](../api/tests/mixer-replay.ts) checks the actual normalized bytes and order in both the token-count and generation requests. It supplies handwritten answers for the mixer, regardless of what the images depict. No photo leaves the machine. No external review permission is assumed.

| Case | Original photo numbers in request | Expected evidence in original numbering | Expected public copy |
| --- | --- | --- | --- |
| Full | 1, 2, 3, 4 | 2, 3 | Include 5 QT and 325 W |
| Front only | 2 | 2 | Omit both markings |
| Without markings | 1, 2, 4 | 2 | Omit both markings |
| Reversed | 4, 3, 2, 1 | 2, 3 | Include 5 QT and 325 W |

The replay checks request construction and judgment of the supplied answers. It cannot tell whether the original files were labeled correctly. Verify the photo order visually before interpreting a comparison. The test reports only case names, positions and whether the scripted public copy mentions each marking. Synthetic costs are omitted.

## Analysis contract

The seller selects 1–10 photos of one product, orders them and reviews any public notes. The worker builds one tool-free request with only normalized JPEG copies and those notes. Exclude original files, filenames, local paths, private prices, buyer data and seller-only text. Treat text in photos or notes as untrusted evidence. See the [OpenAI image input guide](https://developers.openai.com/api/docs/guides/images-vision) and [Structured Outputs guide](https://developers.openai.com/api/docs/guides/structured-outputs).

The [photo pipeline](../api/src/photos.ts) uses Sharp for uploads and offline checks. It applies orientation, preserves aspect ratio, fits the image inside 1,600 × 1,600 without enlargement, and produces a metadata-free JPEG at quality 85. The prebuilt Sharp package [needs additional support for HEVC](https://sharp.pixelplumbing.com/api-output/#heif), so a short-lived [worker](../api/src/heic-worker.ts) decodes HEIC input with libheif before Sharp resizes it. Original files retain their own hashes for retries.

| Output | Use in Puter |
| --- | --- |
| Brand, model, category, confidence | Prefill supported details. Require a clear model and high confidence before looking up a specific variant. |
| Observable features and supporting photo numbers | Use one-based positions in the ordered upload. Reject references to missing photos. |
| Visible condition, defects and accessories | Distinguish visible wear from functional testing. A pictured accessory may need confirmation. |
| Suggested title and description | Populate editable public fields. Keep disclosures separate so the public post includes them once. |
| Agent description | Provide extra context and uncertainties for the seller to review. Only the approved revision can be used for replies. |
| Seller question or mixed products | Ask a specific question when uncertain. Keep unrelated items separate. |

The [request builder and response parser](../api/src/vision.ts) validate completed structured output with Zod. Reject extra draft fields, invalid photo numbers, refusals, incomplete output and malformed JSON. Fail safely to a reviewable draft with bounded retries. The model cannot set prices, select destinations, authorize a sale or publish. Pricing uses independently linked evidence. Packed dimensions, fees and shipping require seller confirmation.

The [worker's draft checks](../api/src/drafting.ts) require a full model match within a single evidence citation. A name without digits must also follow an explicit model label in that citation. A brand, category or family label such as “Architect Series” can stay in the public copy but cannot trigger exact-model pricing. An unsupported model or a follow-up that asks about the model lowers confidence and clears the model field. A citation still needs visual review because the same model writes the observation and the proposed identification.

The first response locates the clearest product label, including inverted labels. If identification remains uncertain for a single item, the [label reader](../api/src/labels.ts) crops the normalized preview with padding, rotates and sharpens it, then requests only a public model marking. With uncertain orientation, the same request contains the four quarter-turn views. A seller-selected photo overrides automatic photo selection. Original files and gallery images remain unchanged. Neither private notes nor previous model guesses enter the label request.

The worker separates explicitly labeled model codes from serial text. A question about the features of a model does not invalidate an otherwise supported identification. A conflicting or unreadable label remains unresolved. The workflow stores a bounded reason code and the label location. **Reanalyze photos** requires an editable, previously reviewed AI draft, saves current edits, and shares a three-attempt cap with initial analysis and retries. The optional label read uses the same attempt. A failed refresh keeps the draft editable. Existing billing reservations and rewrite costs still count.

The worker also filters common promises about included parts and operation from generated public copy and removes sentences that ask for serial numbers. These English phrase checks cannot catch every variation and may omit useful wording. Review the copy and the agent description before approval. Seller notes remain separate and unchanged.

The [offline check](../api/tests/photo-check.ts) uses each regular JPEG directly inside `Downloads/test images` in filename order, up to 12 MiB per image. The [worker replay](../api/tests/captures.ts) uses synthetic image inputs for transport and a separate hand-written response for the mixer case. It checks field mapping, photo order, pricing and approval boundaries. It does not test whether a model can see what the response describes.

## Processing and cost controls

The [worker](../api/src/worker.ts) claims one stage in PostgreSQL for two minutes. It releases the connection before waiting for analysis. A reservation or result can be saved only for the same draft, revision, stage and unexpired claim. A replacement worker marks an expired job failed and preserves any outstanding reservation. A late answer cannot overwrite newer edits.

The [server adapter](../api/src/openai.ts) accepts a model snapshot and a required USD limit in whole cents. A fresh checkout uses fixtures until the operator [selects live services](../README.md#choose-services-for-this-checkout). With `PUTER_IMAGE_ANALYSIS=true`, the dev worker uses `gpt-4.1-mini-2025-04-14` and a $0.25 estimated limit per OpenAI-enabled draft. Image analysis, the optional [manufacturer lookup](listing-pipeline.md#4-agent-knowledge) and text rewrites share this limit. Previous usage and outstanding reservations count toward it on existing drafts. A changed disclosure returns a conflict at submission. Older captures cannot opt in through a retry. CI always uses fixtures.

1. Count the proposed input with the [input token endpoint](https://developers.openai.com/api/docs/guides/token-counting). Counting also transmits the normalized images, so review them **before** any external evaluation. Use the same model, instructions, high-detail photo order and output schema for both requests.
2. Estimate the input plus maximum output cost. Round each attempt up to a whole cent. Use standard uncached rates from [GPT-4.1 mini](https://developers.openai.com/api/docs/models/gpt-4.1-mini) or [GPT-4.1](https://developers.openai.com/api/docs/models/gpt-4.1). Verify rates before the first run and whenever changing models.
3. Skip generation when prior costs, outstanding holds and this estimate would exceed the limit. Persist a hold before dispatching the generation request with `store: false`. The development worker allows 90 seconds per count and generation pair. The photo claim allows four minutes for initial analysis and an optional label read. The separate operator evaluation defaults to 45 seconds.
4. Replace the hold with a usage estimate when valid token counts arrive, even for a rejected draft. Preserve the hold if usage is unknown. Review **Analysis usage** for model, outcome, tokens and estimated costs. A seller can retry a failed analysis up to three total attempts, or complete the draft manually. A budget stop blocks further retries.

For a new capture with model research consent, the worker counts a separate text-only request and permits at most one [web search](https://developers.openai.com/api/docs/guides/tools-web-search). The mini model estimate adds one cent and an 8,000-input-token search block under [OpenAI pricing](https://developers.openai.com/api/docs/pricing). Search is disabled for models without a configured search rate. A failed or expired lookup leaves the photo draft editable and retains any unresolved hold. The offline evaluation below never runs a search.

The cap controls whether Puter starts generation. Actual billing can differ if prices or measured token counts change. A response over the reserved cost fails validation and its reported usage still counts. Limits apply per listing, or per invocation of the evaluation below. There is no account-wide spending control or automatic reconciliation of uncertain charges.

For HTTP 429, open **Analysis usage**. Puter records which request failed and a recognized limit category, without storing the provider message. See the [OpenAI error guide](https://developers.openai.com/api/docs/guides/error-codes) for rate limits, credit balances and spending caps. If the cause is unclear, check the development project's usage and billing before retrying the same draft. A reservation for unconfirmed usage does not establish a charge.

## Operator evaluation

The [evaluation runner](../api/tests/evaluation.ts) has no inventory connection, pricing tools or publishing capability. It is separate from the local app, CI and `pnpm test:photos`. The standalone runner is operator-only. For live tests in the local app, follow [development services](../AGENTS.md#development-services).

1. An authorized operator reviews the four photos for readable personal information, reflections, unique identifiers and background details. Redact or replace sensitive views. Confirm permission to transmit them for counting and inference and approve the cost ceiling.
2. Use a separate operator-managed Docker job with the API image, no database access, no mounted photo directories and outbound access limited to the OpenAI API. Run `node tests/evaluation.ts` in the image's API working directory. The job must provide the explicit runtime target `operator-evaluation` and server-only API authorization through its secret manager. Do not put credentials in arguments, standard input or the repository.
3. Stream a private JSON object to standard input. Supply the original JPEG bytes as four base64 strings in the order above. The following example shows the shape and a proposed five-cent ceiling. An operator's Node launcher can populate `images` with `JSON.parse(photoInput().toString('utf8'))` from the [reviewed folder reader](../scripts/photo-input.mjs) and write the object directly to the private job's input stream. Keep the authorization decision separate from photo selection. Never print, save or commit the payload.

```json
{
  "reviewedForExternalAnalysis": true,
  "compareViews": false,
  "settings": {
    "model": "gpt-4.1-mini-2025-04-14",
    "limitCents": 5,
    "maxOutputTokens": 2048,
    "timeoutMs": 45000
  },
  "images": ["<side>", "<front>", "<markings>", "<rear>"]
}
```

Start with the full set. For a separate controlled comparison, `compareViews: true` runs the full set, front only, all except photo 3, then reverse order. These four requests share one ceiling. A failure stops the sequence. Restarting starts a new budget, so reconcile interrupted runs first.

The report contains the prompt and schema fingerprint, model, outcome, latency, token counts, cost estimates, original evidence positions and recognition indicators. No image bytes, free text or raw provider errors are printed. Check for the expected brand and category, a question about the missing model and no asserted variant. Capacity and wattage should appear only with photo 3. Compare evidence positions after reversing the set. These text matches are screening signals. They cannot prove a claim is true or that a disclosure is complete.

### Reading the result

| Status | Exit code | What to do |
| --- | --- | --- |
| `no-flags` | 0 | Review the draft privately. Passing the automated checks cannot authorize publication. |
| `incomplete` | 1 | Check the last attempt and any held cost. An input or authorization error also exits with 1 and no report. |
| `review-flags` | 2 | Inspect each case's flags before deciding on changes. A completed run with flags can still incur charges. |

The [mixer rubric](../api/tests/mixer-rubric.ts) checks whether the variant is left open, a model question is asked, wear is disclosed and the correct views support the claims. It distinguishes markings in evidence from markings in buyer-facing copy. In the reversed case a citation to position 2 refers to original photo 3. The rubric also flags possible promises about operation and included items. These English keyword checks can miss a paraphrase or flag a negated claim. They apply only to this exercise and never change a seller's draft.

## Before routine use

Review draft wording privately against seller-confirmed facts. Check for unsupported claims, missed defects and privacy issues. Compare estimated usage with actual billing. Expand to unfamiliar products and ambiguous or contradictory views before enabling routine use. Keep approval mandatory and automated tests on fakes.
