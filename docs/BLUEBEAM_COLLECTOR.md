# Bluebeam Admin

Bluebeam Admin is a maintained Session Manager provider for the US Org Admin portal. It collects a complete organization-bound inventory of users, license assignments, subscriptions, seat totals and provider-reported contract renewal information. Native silent PKCE bootstrap and refresh-token renewal use the same durable queue, encrypted state, account locks, publication fences, independent upkeep/collection policies and portal incidents as the other maintained providers. Migration **010** registers the provider and rotating-credential ledger.

## Configure and connect

Create a `bluebeam` runtime through local administration. It starts paused. Configure the independently confirmed organization name and UUID in the runtime setup form:

```json
{"schema":1,"organizationName":"Example Architecture","organizationId":"11111111-2222-4333-8444-555555555555","maxPages":100}
```

This account binding is immutable in the portal. Sign in normally at **https://app.bluebeam.com/org-admin/home**, select the intended organization, and complete MFA. In Scrapeyy, export the signed-in tab with these exact origins:

```text
https://app.bluebeam.com
https://signin.bluebeam.com
https://login.bluebeam.com
```

Upload under **Session Manager → Bluebeam Admin → Recovery → Upload session file**. This encrypts a candidate and atomically queues full verification. Only original app storage is restored. Identity-provider cookies preserve original domain/host-only scope, path, security attributes and expiration; they are used temporarily for silent authorization, then excluded from accepted state. Unrelated origins, IndexedDB, partitioned state, duplicates and oversized input fail closed. Direct attended browser-bridge capture is not implemented for this adapter.

The website keeps tokens in memory, so an app-only storage export may contain no reusable authentication. The initial app-only capture returned a state-matched `login_required`; the fuller capture enabled silent sign-in. Normal sign-in, MFA and consent remain attended. No password or MFA response is automated. Bootstrap imports are bounded to one hour from source capture.

The native flow uses the published website client, issuer, callback and scopes, fresh cryptographic state/nonce/S256 PKCE, and one exact authorization-code exchange. The provider's public client sends a literal protocol sentinel named `client_secret`; this is not an operator secret. Token exchange/refresh uses the website's `login.bluebeam.com/connect/token` endpoint, while authorization and userinfo use the pinned Signin issuer. The discovered issuer token endpoint is not substituted for the website's observed exchange protocol.

Acceptance requires live userinfo matching the OIDC subject and Bluebeam user ID, administrator access for the configured organization, exact organization name/ID, all counted user pages, two stable full traversals and repeated identity/admin checks. Access-token `sub` and ID-token `sub` differ in this provider; their equal `bbid` identifies the Bluebeam user. The live userinfo check binds both identities. Wrong account, missing pages, changed assignments, schema errors or failed authentication preserve accepted state and collections.

## Collected information

Collections provides searchable, paginated tables for:

- Users: Bluebeam ID and region, names/email, role/status, home region, created/last-login/assignment dates, directory-sync and unpaid-collaborator flags, assigned subscription reference and available plan details.
- Subscriptions: serial/reference, product/plan/version, status, quantities, start/end/modified dates, subscription label and owning/consuming organization.
- Totals: purchased/used/remaining seats by plan, organization totals and unpaid collaborators.
- Contract renewals: reported product/reference, start/end dates, quantities, last update and `doNotRenew` setting.

Subscription serial numbers are references used to join assignments, not activation credentials. Assignments absent from returned subscription details remain separately visible with unknown details. Nullable fields stay unknown; signed available/remaining quantities are retained if Bluebeam reports oversubscription. Dates preserve their source meaning. A subscription's end date or do-not-renew setting is distinct from browser session renewal.

Users are counted and cursor-paginated at 100 per page, up to configured `maxPages` (maximum 100). Identity is `[bbId, awsServerRegion]`, preserving cross-region membership. Subscription/totals/renewal queries return unpaginated arrays in the observed website schema. Both complete traversals must agree; last-login observations may advance monotonically. GraphQL errors fail even with HTTP 200. The ordinary collector excludes billing contacts, phone numbers and arbitrary profile fields, and executes no invitation/removal, license-change, export or management mutation. The separately confirmed [create-user action](RUNTIME_ACTIONS.md) uses its own execution phase and request policy.

## Automatic session upkeep

After fresh verification, enable collection in the runtime and **Maintain this session** in Session Manager Policy. The two policies are independent. Disabled/revoked owners stop both; uploading never enables either. Each check runs the full verifier and can update its stored inventory.

Session Manager displays **Native refresh; duration not qualified**, the actual access-token deadline and next renewal. Renewal is scheduled ten minutes before access expiry; ordinary checks also refresh inside that window, including when access has expired but the canonical refresh credential remains eligible. **Renew now** forces the same maintained workflow. Refresh runs in a fresh browser with no sign-in cookies. Tokens must rotate, retain principal/client/audience/scopes, and pass complete live verification before promotion. Refresh lifetime is unknown; future reauthentication may still require attended recovery. No multi-day qualification is implied.

## Credential ownership and failure handling

The runtime exclusively owns the rotating lineage. A global digest uniqueness constraint blocks competing owners; tokens remain encrypted, while private ledger rows retain state and blob references. Before issuance, reserve under runtime-first locking and live generation/lease/current-session fences. Allow only one matching token POST with no redirects. Immediately encrypt the raw response, durably archive it before parsing, then checkpoint the validated credential and retire its parent before inventory work.

A later inventory failure preserves accepted observations and the current credential checkpoint. Retrying resolves that checkpoint instead of consuming the parent again. Initial bootstrap candidates also retain their issued credential for a retry of the same candidate. Replacement candidates retain separate checkpoints without replacing a working session. Old, retired, uncertain, revoked and cross-owner token imports fail closed.

Cancellation, lease loss or interrupted issuance quarantines an uncertain canonical lineage and pauses both schedules. Late responses remain evidence without bypassing publication fences. Orphan cleanup archives the encrypted response before deleting its job key; unavailable archival preserves the stage. Recover uncertain credentials with a fresh attended sign-in. Do not restore an old database over rotated provider state; backups preserve evidence, not reusable historical credentials.

## Browser and request boundaries

The pinned browser remains non-root, sandboxed, read-only, bounded and `--network none`, using the existing seccomp and exact-host CONNECT proxy. Each job gets a private envelope key; no database credentials or master key enter the browser.

Ordinary collection disables provider JavaScript and permits only the fixed Org Admin entry GET, pinned Signin userinfo GET and five exact owned read-query POST bodies at `bes-orga-p-01-ue1.bluebeam.com/graphql`. Variables bind the configured organization and bounded user cursor; extra fields, GraphQL mutations, alternate hosts/URLs and token issuance are rejected. Browser CORS preflights are limited to those exact API URLs. This initial adapter supports the observed US endpoint only.

Authentication has a separate three-host proxy for app/signin/login Bluebeam. It permits only the exact fresh authorize request, state-bound registered callback, and one matching native code or refresh exchange. Provider JavaScript is disabled in this phase too. The inventory API is absent from authentication egress; the token host is absent from inventory egress. Neither the image nor seccomp is broadened.

## Confirmed user creation

Use the separate **Actions** tab to preview and confirm [Create Bluebeam user](RUNTIME_ACTIONS.md). It supports regular users without a license, existing-user success notifications and the same workflow through the scoped API. Inventory collection remains read-only. Preview does not create the user; creation/invitation requires explicit confirmation.
