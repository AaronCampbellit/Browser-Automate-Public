# Lenovo device search action

`lenovo.search_devices@1` is a reusable, read-only search of Lenovo Pro US touchscreen ThinkPad and ThinkBook offers. It uses the Lenovo runtime's verified session and records the criteria, observation time, catalog coverage and exact-SKU results in encrypted action history. It does not quote, purchase, add to cart or change a device.

## Run from the manager

Open **Lenovo → Actions → Search devices**. Choose ThinkPad, ThinkBook or both; enter minimum memory/storage, screen-size range and USD price range. Windows 11 Pro is selected by default. Choose **Search devices** once. Results appear in Action history, sorted by observed price. **Search again** creates a fresh observation with the same criteria.

This first version requires a touchscreen and searches the fixed US business-laptop catalog only. It does not search desktops, other brands/regions, non-touch laptops or custom configurator combinations. Display capability comes from each SKU's Display specification, not the model family or storefront filter alone. Unknown required specifications exclude an offer; unknown warranty/shipping remain explicit nulls. Only offers with an explicit purchase flag and USD price qualify. Storage TB is normalized to 1024 GB for filtering; the original text is retained.

Results contain SKU, supplier name, product link, processor, memory, storage, display, OS, warranty, shipping text, observed price/currency and normalized filter values. The supplier name may be an internal catalog description. Prices and shipping are observations, not a firm quote. Warranty is reported, not assumed to match the customer's existing coverage.

## API workflow

Use a runtime-scoped credential with `actions:write`, `actions:read` and the exact workflow grant `lenovo.search_devices@1`. Existing credentials gain no new grants. Browser users retain the existing administrator, tenant, Origin and CSRF checks.

POST `/api/runtimes/:runtimeId/actions`:

```json
{
  "workflow": "lenovo.search_devices@1",
  "input": {
    "touchscreen": true,
    "family": "ThinkPad",
    "minMemoryGB": 32,
    "minStorageGB": 512,
    "minScreenInches": 14,
    "maxScreenInches": 16,
    "minPrice": 0,
    "maxPrice": 3000,
    "windowsPro": true
  },
  "idempotencyKey": "device-search-example-001"
}
```

Poll GET `/api/runtimes/:runtimeId/actions/:actionId` until `succeeded`, `failed` or `cancelled`. This read-only action completes directly; do not call `/confirm`. The shared ledger uses `previewing`/`preview` for its queued read phase, but no confirmation is required or accepted. On success, use `result.devices`, `result.coverage` and `result.observedAt`. A successful empty result is distinct from a failed/incomplete search. Queue HTTP 202 alone does not establish success.

All fields are optional; defaults are touchscreen=true, family=business, minimums=0, maximum screen=20, maximum price=10000 and windowsPro=true. Numeric fields must be finite and nonnegative; screen bounds cannot exceed 20 inches, other bounds cannot exceed 10000, and minimums cannot exceed maximums. Unknown fields and arbitrary URLs/scripts are rejected. Reusing an idempotency key returns the original observation; use a new key for current pricing. `/cancel` uses existing job cancellation. Results remain under the existing scoped action history APIs.

## Execution and boundaries

The canonical worker first performs Lenovo's existing full account/order verification and renewal flow, then lends the verified state to a separate catalog browser. The search uses the normal runtime job queue, host lock, lease/generation fences, cancellation, per-job encryption keys and isolated pinned container. The catalog stage discards its browser state; accepted session/order publication comes from the full verifier. A failed search cannot publish a partial catalog or replace accepted facts.

The catalog browser has an explicit opt-in policy: the fixed storefront page and native product-query GET, existing static/read endpoints and dictionary POST. Renewal and supplier mutation requests are denied in that stage. Ordinary order collection does not gain catalog access. Proxy hosts, image digest and seccomp remain unchanged. Native query parameters are learned from the fixed page; only the page number changes during pagination. The current native envelope is URI-encoded JSON inside URLSearchParams.

The parser requires stable page totals/page size, sequential page numbers, unique SKUs and exact counted coverage. It reads at most 25 pages/2500 offers with a three-minute catalog deadline and bounded response size. Changed schemas, duplicate pages, truncated responses, changing totals or missing required identity fields fail closed. Completeness describes this fixed storefront catalog, not every Lenovo product or a transactionally frozen price list.
