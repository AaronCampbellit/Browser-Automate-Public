# Datto EDR on Infocyte tenant domains

The `infocyte` adapter maintains a separate Datto EDR product runtime. It links to the existing KaseyaOne connection for native SSO recovery, with its own tenant binding, product-only state, inventory verifier, collection policy and session upkeep. Runtime creation starts paused; enablement requires a fresh complete verifier pass.

## Account and scope

Private configuration contains schema 1, the exact operator-provided `https://TENANT.infocyte.com` origin, expected user email and `maxPages` (1–100). The existing independently configured KaseyaOne email supplies the initial expected user binding. The hostname is never inferred from borrowed cookies or transplanted storage. No wildcard access to sibling tenants is granted. Configuration becomes immutable once saved.

The verifier checks `/api/users/me` for a nonempty principal ID, the configured email and an enabled user. That principal must match the recovered product capsule and remain unchanged through the complete read. Every request uses the configured origin. The accepted session carries only that origin's original storage and tenant-host cookies; parent `.infocyte.com` cookies, other tenant origins, partitioned state and KaseyaOne state are rejected.

`auth-token` and the provider-issued `auth-ttl` are preserved in encrypted session storage. A parseable native TTL supplies the token deadline; a missing/unparseable clock stays unknown. Browser cookie retention is never edited. Ordinary collection issues no token-refresh request and cannot reach KaseyaOne. When the product expires, an enabled healthy shared connection can perform one native recovery attempt for that product lineage, followed by full product verification.

## Complete inventory

The collector uses read-only `/api/organizationDetails`, `/api/agentDetails` and their `/count` endpoints. It requests an explicit field projection, orders by exact ID, fetches 100 rows per page and compares counts before and after traversal. It repeats both organization and device traversals, rejects duplicate/missing/drifting identities or changed device-to-organization scope, and checks the principal before and after. Configured page limits fail closed instead of accepting a truncated inventory.

Only inventory fields are retained: exact device/organization/location IDs, names/hostname, organization name, IP, OS, agent version, status, last-seen timestamp and explicit authorization boolean/unknown. The portal shows the snapshot in Collections, 25 devices per page, with search over the full snapshot. Missing optional values remain unknown. Credentials and unrelated provider fields are not projected into inventory.

Website JavaScript is disabled during collection. Browser policy permits only the exact inventory document and exact constructed GET requests; API mutations, downloads, logout, credential entry and even the token-issuing `refreshAccessToken` GET are blocked. The container remains the existing pinned Playwright 1.64.1 image, non-root and sandboxed, network-none, read-only and resource-bounded. The CONNECT proxy receives exactly one validated tenant host from owner-only private configuration. Recovery adds only that tenant plus the two existing KaseyaOne hosts, never the RocketCyber host or a wildcard. Public-IP validation, per-job encryption keys and both owner host locks remain enforced.

## KaseyaOne recovery

EDR uses its native **Log In with KaseyaOne** flow. Its five-parameter authorization request has a code response and a query callback to the configured origin's `/k1callback`. A dedicated policy binds client, redirect, scope and state, permits one matching KaseyaOne authorization, accepts one matching code callback and permits one native `/api/users/login` exchange containing only code/state/origin `k1`. Password login, alternate callbacks, other tenants and device requests remain blocked in recovery.

The normal EDR application writes its own product token and TTL. The recovery checks the product user, verifies/saves the shared identity checkpoint and exports product-only state. The existing transactional handoff queues the full EDR verifier; SSO success alone cannot accept a session. A malformed product output or failed collector preserves a verified rotated KaseyaOne checkpoint and the previous accepted product observations. A lost or uncertain root refresh retains the existing quarantine behavior.

In **Session Manager**, EDR has the same version/activity/policy controls as other products and **Reconnect through KaseyaOne** in Recovery. It also accepts a plaintext Scrapeyy export containing the configured tenant's `auth-token` in its original session storage. The [shared upload projection](SESSION_UPLOADS.md) removes other domains; the full verifier resolves and pins the configured user's identity before acceptance. Direct attended browser capture is not implemented. Normalized adapter capsules remain importable through the same full verifier. MFA or a rejected root refresh still requires attended recovery of KaseyaOne. General EDR explicit renewal and multi-day qualification are not implied.
