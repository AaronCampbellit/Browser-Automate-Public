# Assisted Lenovo quotes

Use **Prepare assisted quote** beside a completed device-search result. Enter a quantity, quote name and description, then choose **Prepare quote details**. A canonical read-only job rechecks the account and original catalog filters, selects the exact SKU and stores its current specifications and price.

The completed handoff means **Ready for your Lenovo steps**, not that a quote has been saved. It contains:

1. **Open laptop in Lenovo**, a fixed product link opening in your normal browser. Sign in there normally if needed.
2. The exact SKU, quantity, quote name, description, specifications and observed estimate, with **Copy quote details** and a selectable text box.
3. Instructions to add the laptop, review the current cart and save the quote yourself.
4. **Saved quote link or number** and **Verify saved quote**, which retrieves and checks the manually saved quote without changing it.

Automation does not click Add to Cart or Save Quote, submit a cart form, transfer cookies into the user's browser, enter credentials or defeat a challenge. No browser extension/bookmarklet or injected storefront script is needed. A prepared estimate can change; review Lenovo's actual total before saving. Opening the product does not establish account access.

## Read-only verification

The reader accepts an exact saved-quote detail link on `https://account.lenovo.com/us/lenovopro/en/account/quote/detail.html?id=...`, a numeric internal ID, or a quote number such as `QTEST12345`. It never fetches an arbitrary supplied URL. Quote-number lookup uses the observed native filtered list route, requires one exact match with complete bounded results, then reads that ID through the fixed quote detail endpoint.

The result distinguishes successful retrieval from a verified match. It checks quote identity, selected SKU, quantity, memory/storage capacity, screen size, touchscreen, operating system, quote name and description. Unknown or different specifications are reported as differences. Extra top-level items or included subitems require review. The result displays the saved total against the prepared estimate, flags price changes and reports Lenovo's status and expiry. A matching configuration is not an order, price approval or eligibility guarantee.

No quote creation is inferred from a prepared packet, an empty cart, a similar name or the user merely pressing Verify. A missing/mismatched ID, denial or incomplete result fails the read. Mismatched contents produce a completed read with `verified:false` and explicit differences. Verification can be repeated read-only after the user updates a quote manually.

## API

Both workflows use the existing scoped Actions API. They complete without a confirmation call because they are read-only. Preparing an action requires administrator/write-route permission in our control plane; this does not grant a provider mutation.

```json
{"workflow":"lenovo.prepare_quote_handoff@1","input":{"searchActionId":"10000000-0000-4000-8000-000000000001","sku":"21TEST0001","quantity":1,"quoteName":"Device replacement","quoteDescription":"Requested business laptop"},"idempotencyKey":"ticket-handoff-001"}
```

The successful search must belong to this runtime/configuration and include the SKU. Quantity is an integer from 1–10, name is required and at most 50 characters, description at most 200. The search is rerun before preparing the handoff; an unavailable SKU fails instead of silently substituting another configuration. `result.status` is `awaiting_manual_save`; `result.device`, `result.input`, `result.estimatedTotal`, `result.copyText` and `result.observedAt` contain the handoff.

```json
{"workflow":"lenovo.verify_saved_quote@1","input":{"handoffActionId":"10000000-0000-4000-8000-000000000002","quoteReference":"QTEST12345"},"idempotencyKey":"ticket-quote-check-001"}
```

The handoff must be successful on this runtime/configuration. A workflow-scoped credential needs access to the requested action and its source workflow. Use all three current Lenovo workflows for the complete search/handoff/verify sequence. Poll `GET /api/runtimes/:runtimeId/actions/:actionId` to completion and inspect `result.verified` for a quote check. Reusing an idempotency key returns the original operation; use a fresh key for a new observation.

Canonical runtime jobs, private per-job encryption keys, verified account sessions, exact hosts, isolated non-root containers, cancellation/lease fences and encrypted results remain in effect. The dedicated `quote-read` browser allows only GETs to the fixed page and constrained quote list/detail routes. It has no cart/save mutation branch and rejects redirects. The preceding canonical account verifier retains its existing normal session-upkeep behavior.
