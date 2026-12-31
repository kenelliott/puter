# Image analysis for a single listing

[Submission pipeline](listing-pipeline.md) · [Drafter instructions](../agents/listing-drafter.md) · [Isolation rules](agent-isolation.md)

## First milestone

Take the four JPEGs in the designated test folder as one product. Build one request with the photos in order, then turn a validated response into a draft. The most important test is whether the draft identifies the exact variant **or asks for the missing evidence**. A confident wrong model would also corrupt pricing and shipping.

Measure three outcomes separately.

1. **Image preparation.** Can the same code used by the worker decode every file, correct orientation, remove metadata, preserve order and prepare a bounded request?
2. **Draft behavior.** Does an offline replay turn observations into useful editable fields, keep uncertain details private, and prevent unsupported pricing or publication?
3. **Recognition accuracy.** Does a real model correctly identify an item it has never seen? Only an authorized operator can run this evaluation outside development and CI. A replay cannot establish accuracy.

## How to run the first exercise

- Keep the originals in the designated test folder outside the repository. Use only reviewed test images of one product. Do not put them in public assets, Git, build contexts, CI fixtures or the unauthenticated development gateway.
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

**Candidate description** — Metallic-finish KitchenAid stand mixer pictured with a handled metal bowl. The side band is marked 5 QT and 325 W.

**Disclosure to review** — Visible surface marks on the motor housing.

**Questions for the seller** — What model number is printed on the product label? Has the mixer been tested at each speed? Which bowl and attachments are included? A label photo should show only the model number, with serial numbers covered. Review reflections and background details before using the photos publicly.

**Expected workflow** — Needs information. Leave the exact model and recommended price unset. With photo 3 removed, omit the capacity and power unless verified independently. With the front view alone, do not infer accessories or working condition. Reordering the photos should change evidence numbers without changing supported claims.

## Analysis contract

The seller selects 1–10 photos of one product, orders them and reviews any public notes. The worker builds one tool-free request with only normalized JPEG copies and those notes. Exclude original files, filenames, local paths, private prices, buyer data and seller-only text. Treat text in photos or notes as untrusted evidence. See the [OpenAI image input guide](https://developers.openai.com/api/docs/guides/images-vision) and [Structured Outputs guide](https://developers.openai.com/api/docs/guides/structured-outputs).

| Output | Use in Puter |
| --- | --- |
| Brand, model, category, confidence | Prefill supported details. Require a clear model and high confidence before looking up a specific variant. |
| Observable features and supporting photo numbers | Use one-based positions in the ordered upload. Reject references to missing photos. |
| Visible condition, defects and accessories | Distinguish visible wear from functional testing. A pictured accessory may need confirmation. |
| Suggested title and description | Populate editable public fields. Keep disclosures separate so the public post includes them once. |
| Agent description | Provide extra context and uncertainties for the seller to review. Only the approved revision can be used for replies. |
| Seller question or mixed products | Ask a specific question when uncertain. Keep unrelated items separate. |

The [request builder and response parser](../api/src/vision.ts) validate completed structured output with Zod. Reject extra draft fields, invalid photo numbers, refusals, incomplete output and malformed JSON. Fail safely to a reviewable draft with bounded retries. The model cannot set prices, select destinations, authorize a sale or publish. Pricing uses independently linked evidence. Packed dimensions, fees and shipping require seller confirmation.

The [offline check](../api/tests/photo-check.ts) uses each regular JPEG directly inside `Downloads/test images` in filename order, up to 12 MiB per image. The [worker replay](../api/tests/captures.ts) uses synthetic image inputs for transport and a separate hand-written response for the mixer case. It checks field mapping, photo order, pricing and approval boundaries. It does not test whether a model can see what the response describes.

## Processing and cost controls

The [worker](../api/src/worker.ts) claims one stage in PostgreSQL for two minutes. It releases the connection before waiting for analysis. A reservation or result can be saved only for the same draft, revision, stage and unexpired claim. A replacement worker marks an expired job failed and preserves any outstanding reservation. A late answer cannot overwrite newer edits.

The [server adapter](../api/src/openai.ts) accepts a model snapshot and a required USD limit in whole cents. The default worker in development and CI always uses fixtures. Only the separate operator entry point constructs an authenticated transport.

1. Count the proposed input with the [input token endpoint](https://developers.openai.com/api/docs/guides/token-counting). Counting also transmits the normalized images, so review them **before** any external evaluation. Use the same model, instructions, high-detail photo order and output schema for both requests.
2. Estimate the input plus maximum output cost. Round each attempt up to a whole cent. Use standard uncached rates from [GPT-4.1 mini](https://developers.openai.com/api/docs/models/gpt-4.1-mini) or [GPT-4.1](https://developers.openai.com/api/docs/models/gpt-4.1). Verify rates before the first run and whenever changing models.
3. Skip generation when prior costs, outstanding holds and this estimate would exceed the limit. Persist a hold before dispatching the generation request with `store: false`. The default deadline is 45 seconds across both HTTP calls. The maximum is 90 seconds.
4. Replace the hold with a usage estimate when valid token counts arrive, even for a rejected draft. Preserve the hold if usage is unknown. Review **Analysis usage** for model, outcome, tokens and estimated costs. A seller can retry a failed analysis up to three total attempts, or complete the draft manually. A budget stop blocks further retries.

The cap controls whether Puter starts generation. Actual billing can differ if prices or measured token counts change. A response over the reserved cost fails validation and its reported usage still counts. Limits apply per listing, or per invocation of the evaluation below. There is no account-wide spending control or automatic reconciliation of uncertain charges.

## Operator evaluation

The [evaluation runner](../api/src/evaluation.ts) has no inventory connection, pricing tools or publishing capability. It is separate from the local app, CI and `pnpm test:photos`. Coding agents must never run a live evaluation.

1. An authorized operator reviews the four photos for readable personal information, reflections, unique identifiers and background details. Redact or replace sensitive views. Confirm permission to transmit them for counting and inference and approve the cost ceiling.
2. Use a separate operator-managed Docker job with the API image, no database access, no mounted photo directories and outbound access limited to the OpenAI API. Run `node src/evaluation.ts` in the image's API working directory. The job must provide the explicit runtime target `operator-evaluation` and server-only API authorization through its secret manager. Do not put credentials in arguments, standard input or the repository.
3. Stream a private JSON object to standard input. Supply the original JPEG bytes as four base64 strings in the order above. The following example shows the shape and a proposed five-cent ceiling. Replace the placeholders privately. Never log or commit the payload.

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

## Before routine use

Keep live recognition and billing marked unverified until an operator has run the comparison. Provide private review of draft wording before using it to measure unsupported claims, missed defects, privacy issues and seller corrections. Check each against seller-confirmed facts. Expand to unfamiliar products and ambiguous or contradictory views before enabling a provider in the listing service. Keep approval mandatory and keep development and CI on fakes.
