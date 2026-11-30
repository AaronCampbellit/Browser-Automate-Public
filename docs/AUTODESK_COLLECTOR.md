# Autodesk Admin

Autodesk Admin is a maintained Session Manager product with complete team-bound user, assignment and license/service-pool collection, native refresh-token renewal and attended file recovery. It uses the existing durable queue, encrypted versions, account lock, per-job keys, publication fences, independent upkeep/collection policies and portal incidents. Migrations **008** and **009** register the provider and add its rotating-credential ledger.

## Configure and connect

Create an `autodesk` runtime through local administration. It starts paused. Configure the independently confirmed team name and numeric team ID in the setup form:

```json
{"schema":1,"teamName":"Example Architecture","teamId":"1002","maxPages":100}
```

The binding is immutable in the portal. In the intended browser profile, sign in normally at **https://manage.autodesk.com** and complete MFA. Keep its signed-in tab selected. In Scrapeyy, export a plaintext session containing these exact origins:

```text
https://manage.autodesk.com
https://idp.auth.autodesk.com
https://signin.autodesk.com
https://authn.autodesk.com
https://accounts.autodesk.com
```

Related origins contribute cookies even without open tabs; warnings about omitted storage there are expected. Broad Scrapeyy exports can include additional discovered domains: the [shared upload projection](SESSION_UPLOADS.md) discards unsupported domains and cookies automatically. The collector restores only Manage storage. Identity-provider cookies are used temporarily for the native silent sign-in bootstrap, then removed from accepted product state. Retained IndexedDB, partitioned state, duplicate cookie/storage identities and oversized state fail closed. Cookie host-only/domain scope, paths, security flags and original expiration are preserved. No full browser profile is transferred.

Choose **Session Manager → Autodesk Admin → Recovery → Upload session file**. Upload creates an encrypted candidate and atomically queues verification. Silent PKCE sign-in uses the existing website public client, scopes, registered callback and fresh state/nonce/challenge; only one matching code exchange is allowed. Normal sign-in, MFA and consent remain attended. A challenge or `login_required` requires a fresh signed-in capture. Direct capture through the browser bridge is not implemented for Autodesk.

A Manage-only file remains supported for temporary read access. If it contains no refresh token or identity-provider cookies, acceptance does not enable renewal; its known access deadline remains the admission limit. Upload never enables schedules automatically.

Acceptance requires the live profile to match the token principal, exact configured team ID/context/name, primary- or secondary-admin membership, complete counted user pagination, two stable user/assignment/pool traversals and repeated profile/team verification. Failed imports preserve the previous accepted session and inventory.

## Collection and session upkeep

After fresh full verification, enable collection in the runtime and **Maintain this session** under Session Manager's **Policy**. These policies remain independent; a paused collection can retain enabled upkeep. Disabling or revoking the owner stops both. Both kinds of check run the full verifier, and either may update stored collections.

With an accepted refresh token, the manager shows **Native refresh; duration not qualified**, the actual access-token deadline and the next renewal time. It schedules renewal ten minutes before the access deadline. Any ordinary check also refreshes when within that window, and can refresh an expired access token using a still-eligible canonical refresh credential. **Renew now** on the enabled runtime forces the same maintained workflow. **Verify access now** is a bounded one-off check and does not enable schedules.

Refresh-token lifetime is unknown because the provider did not supply a verified deadline. The access-token clock remains visible; it is not treated as the end of all authentication when a renewable credential exists. A rejected grant, uncertain issuance, future provider reauthentication or MFA can still require attended recovery. No multi-day duration pass is implied.

Collections provides searchable, paginated users with direct/group assignments, license/service pools with exact purchased/assigned seats, and expandable subscription IDs, seat quantities, start/end/hard-end dates and disabled state. Unknown quantities remain unknown. Assignment pools absent from the pool response are retained separately with unavailable details; names, quantities and omission reasons are not invented. Purchase/contact/serial fields and unrelated profile data are excluded. License assignment changes, invitations/removal and billing operations are not implemented.

## Rotating credentials and failure handling

The canonical Autodesk runtime is the sole managed owner of each refresh-token lineage. A global token digest prevents two runtimes from reserving the same rotating credential. Tokens remain in encrypted blobs; digests, attempt state and immutable blob references form the private ledger. They are not exposed through portal APIs.

Before issuance, the current token is reserved under the runtime-first lock and live job generation/lease/current-session fence. The browser permits one exact token POST and no issuance redirects. It immediately encrypts the raw response. The host durably archives that response before parsing it, validates principal/client/unchanged scopes and provider deadlines, then saves a new encrypted credential checkpoint and retires the previous token. An ID token returned by the silent bootstrap must also match its nonce and audience.

The browser-side token request has a shorter timeout than the page waiting for it. Its receipt task is tracked independently and drained before outcome classification and browser teardown, so page cancellation cannot discard a response still being archived. The network task stays within the overall authentication deadline. A page-delivery failure after successful encryption does not invalidate the receipt. Diagnostics distinguish an attempted POST, a received response and a saved encrypted response; an incomplete or missing response remains uncertain and cannot authorize replay.

Full inventory verification follows this checkpoint and alone promotes the product session/result. If inventory subsequently fails, the accepted facts remain and the next eligible job resolves the saved rotating credential. It never retries the consumed parent. A failed replacement candidate keeps its separate checkpoint without replacing the working accepted owner.

Cancellation, lease loss or interruption before a trustworthy checkpoint quarantines an uncertain canonical lineage and pauses both schedules. Old/retired/uncertain/revoked token imports are rejected. A late response may be retained as evidence but cannot publish through a cancelled fence. Orphan cleanup archives an encrypted response before deleting its job key; unavailable archival leaves the stage intact. A new attended sign-in is required when issuance is uncertain. Revocation retires local usable credentials and fences late jobs. Restoring an old database over rotated credentials is unsafe; retain backups as evidence and recover using current state or a fresh sign-in.

## Browser and request boundaries

The pinned, non-root sandboxed browser keeps the existing seccomp, read-only root, resource/deadline limits, `--network none` and temporary exact-host CONNECT proxy. Containers receive a private job envelope key, never database credentials or the control-plane master key.

Ordinary inventory execution disables provider JavaScript and permits only:

- `manage.autodesk.com`: the fixed `/uma/user-list/users` entry document.
- `developer.api.autodesk.com`: the current-user profile GET.
- `user-access.uma.autodesk.com`: the token principal's paginated team list and configured team's user/seat-pool GETs. Pagination URLs from responses are never followed.
- `cdn-delivery.autodesk.com`: the fixed production item catalog, without credentials or bearer token.

Authentication is a separate bounded container phase with a separate four-host proxy: Manage, developer API, `idp.auth.autodesk.com` and `signin.autodesk.com`. Refresh uses an empty browser context without sign-in cookies or storage and permits only the exact refresh endpoint/form. Bootstrap temporarily enables Signin's native scripts, follows only the current state-bound authorize/flow/resume URLs and registered callback, and checks every redirect hop explicitly. No API inventory host is available in that authentication phase. Ordinary collection cannot reach identity hosts or token issuance. The pinned image and seccomp profile were unchanged.

Saved product state retains only Manage/parent cookies and original Manage storage. API load-balancer and identity-provider cookies are excluded. Individual storage strings may reach 1 MiB because Autodesk stores product catalogs; total product state remains bounded to 4 MiB. Cached catalogs are not used as collected facts.

## Confirmed user action

[Create Autodesk user](RUNTIME_ACTIONS.md#autodesk-team-invitations), workflow `autodesk.create_user@1`, is available separately in the manager and authenticated API. It preserves this collector's immutable team binding and GET-only inventory policy. Fresh preview/confirmation, team-default assignment checks, policy-change checks, one-shot submission receipts and full postcondition verification gate invitations. Existing users remain unchanged. A live preview is separate evidence from a live invitation; do not infer creation success from inventory or synthetic tests.
