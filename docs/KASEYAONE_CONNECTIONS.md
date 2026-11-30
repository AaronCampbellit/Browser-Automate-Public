# Shared KaseyaOne authentication

The control plane keeps a KaseyaOne **authentication connection** separate from product runtimes. A connection represents one configured company/user identity. RocketCyber and Datto EDR retain their own account bindings, session versions, full inventory collectors, scheduling and health. Datto EDR uses the [Infocyte adapter](INFOCYTE_COLLECTOR.md). Additional Kaseya products need explicit maintained adapters; RMM and BullPhish cannot yet be linked.

## Operator workflow

1. Open **Session Manager → Manage authentication connections → Add KaseyaOne connection**. Enter a label and the expected KaseyaOne company ID and user email from your account records. That immutable identity is encrypted.
2. Use **Session Manager → select the connection → Recovery → Capture signed-in tab** with the approved browser bridge, or upload a plaintext Scrapeyy v1 export containing `https://one.kaseya.com` and, optionally, its related `https://portal-api.one.kaseya.com` origin. The connection verifies the actual user-info response before accepting state. Upload does not enable scheduling. Tokens are never displayed or returned through the API.
3. Enable upkeep under **Session Manager → Policy**, or use **Enable health checks** in connection configuration, after fresh verification. The default is every five minutes (configurable to ten minutes); an isolated browser opens the native KaseyaOne client, retains its native token updates, and checks the configured company and user. A verified check within ten minutes of access-token expiry submits the reviewed native refresh request early; expiry can also cause the website to refresh. The existing policy permits one actual POST per job. The refresh-token deadline remains the admission limit. Cookie dates are never edited.
4. In the supported **RocketCyber/EDR runtime → Overview → Authentication**, select the connection and save the link. Both connection and product administration permissions are required. Linking preserves the existing product session and health.
5. **Reconnect through KaseyaOne** requests a bounded SSO recovery. The shared owner verifies KaseyaOne, opens a temporary context containing KaseyaOne and only the intended product, and follows its reviewed native authorization/callback flow. The resulting product-only state becomes a candidate for that product's complete verifier. RocketCyber checks account/hierarchy/principal/pagination; EDR checks the configured tenant, principal and complete organization/device inventory. A failed replacement preserves previous accepted inventory and login state.

When both connection and product are enabled, a product authentication failure automatically requests one recovery attempt for that product's accepted session lineage. Failed attempts do not loop; inspect Logs before a manual retry. Paused products require a manual request. Pausing/revoking the connection stops its work but does not revoke working product sessions. Pausing/revoking the product cancels its pending recovery. The native login may still require attended sign-in/MFA if the provider rejects refresh or challenges the account.

Connection **Overview**, **Sessions** and **Logs** are separate clickable views. History is limited to the latest 20 rows per category; sanitized phase diagnostics and audit entries expand on click. Diagnostics contain only phase flags, callback classification and bounded blocked-request/error counts. They exclude URLs, bodies and tokens. Product Collections and Logs retain their existing pagination and tabs. Product-only viewers see the linked connection's label and health, without gaining access to its identity, token history or other linked products.

## Ownership and failure handling

Migration 005 adds dedicated `auth_connections`, `auth_sessions`, `auth_jobs`, `auth_links` and `auth_events` tables. A company/user identity cannot have duplicate connections within a tenant. Every connection has one active job; recovery also reserves its target runtime against normal product jobs. Recovery locks the runtime before the connection. Generation, expected-current references, leases, cancellation and link checks fence publication.

The host launcher takes both the connection lock and target product lock during recovery. Each browser job gets a private envelope key and staged encrypted state, never database credentials or the master key. Browser/proxy/container cleanup recognizes authentication leases as well as product leases. The normal worker processes product and authentication queues in turn.

A verified KaseyaOne checkpoint is saved before product SSO. Product failure does not discard rotated root state, and a failed candidate handoff rolls back independently of that checkpoint. Before permitting a refresh POST, the browser durably records issuance intent. Its encrypted response and a separate unverified credential candidate are retained before account verification can fail. Starting another refresh invalidates the old verified checkpoint; only a successful independent identity check accepts the replacement. Lost leases, cancellation during refresh or an uncertain refresh response pause the connection and require current login material; they never automatically replay a potentially consumed token. Retired/uncertain refresh lineages are also rejected on upload. Encrypted versions remain available for audit, without token values in metadata.

The maintained KaseyaOne browser policy permits only reviewed UI assets, identity/preferences reads, one native refresh POST and the selected product’s scoped native SSO flow. Every HTTP redirect hop is checked using Chromium Fetch interception; ordinary Playwright routing skips later hops. The target callback must match its authorization state; the native optional empty `error` field is accepted, while nonempty provider errors are rejected. Blocked optional dashboard assets/API calls after SSO do not substitute for the separate full verifier. Workers, downloads, subframes and unapproved pages are blocked.

For RocketCyber recovery, the proxy permits only `one.kaseya.com`, `portal-api.one.kaseya.com` and `app.rocketcyber.com`; browser policy admits the product host only during recovery. EDR recovery instead permits its exact configured Infocyte tenant plus KaseyaOne. Normal product collection cannot reach KaseyaOne or sibling tenants. RocketCyber collection retains its exact Devices reads with website JavaScript disabled and no shared-login credentials.

Connection and product UUIDs are separate permission scopes in the existing private user's `runtimes` list. A wildcard tenant administrator can create connections; restricted users must be granted the connection UUID explicitly in addition to any product UUID. An authentication link never grants permissions. Local portal authentication and shared OIDC enrollment are separate features.

## API and deployment

Authenticated/CSRF-protected routes:

- `GET/POST /api/connections`: scoped metadata / create configured connection.
- `GET /api/connections/:id`: scoped identity, recent sessions/jobs/audit and permitted linked products.
- `POST /api/connections/:id/session-upload`: candidate import and queued live verification.
- `POST /api/connections/:id/check`, `/state`, `/revoke`: manual check, desired state and local revocation.
- `GET/POST /api/runtimes/:id/authentication`: safe linked status / authorized link or unlink.
- `POST /api/runtimes/:id/reconnect`: authorized recovery request.

## Session Manager integration

See [Session Manager](SESSION_MANAGER.md) for shared connection incidents/acknowledgement, five-to-ten-minute policy, capture reservations, independent product upkeep and retain-all evidence. [Integrations](COLLECTION_INTEGRATIONS.md) adds external failure/recovery subscriptions and scoped status/event APIs alongside portal incidents. Shared-login visibility requires its own owner permission; a failed product recovery can notify a product-scoped consumer without disclosing the root connection's private incident.

A paused product with enabled upkeep can request native recovery automatically; the shared connection must also be enabled and healthy. Capture uses only the selected provider origin; the normal identity verifier still gates root acceptance. Retired refresh tokens cannot be captured/uploaded back into the managed lineage. Source sign-in/MFA remains attended; interactive server-hosted sign-in is not part of this release.

## Datto EDR recovery

Datto EDR uses a code/query callback and a single native product code exchange, separately from RocketCyber’s form-post callback. Recovery binds one configured Infocyte tenant and expected user, retains only product state, and queues the complete EDR verifier. The proxy grants only that configured tenant plus KaseyaOne for this recovery. Product parsing failure preserves a verified root checkpoint. See [EDR scope, fields, policies and tests](INFOCYTE_COLLECTOR.md).

### Global refresh-token ownership

Migration 017 reserves each refresh-token digest to one connection across all tenants and retains ownership for rejected, superseded and revoked history. Upload, attended capture and worker publication cannot move or resurrect retired credentials. Backfill aborts if historical digests have conflicting owners; resolve that conflict explicitly before deployment rather than choosing an owner silently.
