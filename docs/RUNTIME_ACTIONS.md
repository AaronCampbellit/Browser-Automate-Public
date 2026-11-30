# Repeatable runtime actions

The manager and authenticated API support **Create Bluebeam user** (`bluebeam.create_user@1`) and **Create Autodesk user** (`autodesk.create_user@1`) in each runtime's **Actions** tab. Each creates one regular user in its immutable organization/team with no license or product assignments. No arbitrary scripts, URLs, GraphQL bodies, admin roles, license changes or invitation-resend commands are accepted.

## Preview and confirmation

For Bluebeam, an administrator enters first name, last name and email, then chooses **Preview create user**. A canonical queued job performs a fresh, complete two-pass Bluebeam read using the runtime's current renewable session. The preview shows the organization, exact normalized email/name, regular-user role, no-license setting, US region, English (US) invitation language, whether the user already exists, and possible invitation delivery. A preview performs no user mutation.

Review the preview, then choose **Confirm create user** (or **Confirm existing-user check**). A preview is valid for ten minutes. Confirmation binds its immutable input, organization/configuration and workflow version through the server's stored preview hash. Changing the input requires a new preview. **Preview again** prepares a new run after a completed, failed, cancelled or expired run. Confirmation queues one operation; repeated confirmations return that same operation.

Both preview and execution run through the existing serialized runtime job queue, account host lock, per-job keys, current-session/generation fences, leases, cancellation and full verifier. The action is a one-off workflow, independent of collection scheduling; it can run while collection is paused, but a disabled/revoked/disconnected owner cannot authorize it. Session renewal remains under the canonical runtime before the action phase. No identity-provider credentials are passed to the mutation browser.

The execution worker checks the complete current inventory again. If the email exists, it completes successfully with an **already exists** notification, preserving that user's current name, role, license and status and sending no repeat invitation. This also covers inactive or previously invited users: this action does not reactivate them. If a preview showed an existing user but that user disappears before execution, it fails rather than creating a user that was not previewed.

For an absent Bluebeam user, the action reserves submission durably before entering its separate write-capable browser phase. That browser repeats scope/identity/full membership checks, permits only one exact native `addUserV2` mutation with the confirmed fields, then reads the complete inventory again. Success requires the target email to appear as a regular US-region member without a license. Bluebeam may use existing Bluebeam ID profile details; the receipt preserves the observed name/status rather than inventing them. No activation/password workflow is automated.

Bluebeam's [new-user guide](https://support.bluebeam.com/revu/subscription/manage/org-admin/add-new-subscription-user.html) separates adding a user from assigning a plan. The initial Save can send an invitation; an existing Bluebeam ID can be accepted immediately. The preview explicitly states this effect before confirmation. The exact protocol was also reviewed from the published Org Admin client: `AddUserInputV2` sends account ID, regular `adminType`, region, email, names and preferred language; license assignment is a separate operation which this workflow never sends.

## Autodesk team invitations

Choose **Autodesk Admin → Actions** and enter first name, last name and email. Autodesk adds users through a team invitation. Preview performs a complete current inventory read plus separate reads of the exact team's classification policy, counted internal domains when applicable, its single Everyone group, that group's assignment intents, and seat-pool invitation settings. The preview shows the team, normalized input, invitation effect, expected standard/external classification and any blocker. External classification is separate from administrator role; either classification must remain a regular `user` with zero direct or group product assignments.

Team defaults can grant products even when the invitation selects none. A nonempty Everyone-group assignment response blocks confirmation. Missing/unknown policy evidence or incomplete pagination fails verification; absence is never inferred from omitted fields. Policy is checked again before reserving submission and in the write browser. A changed policy fingerprint requires a new preview. This workflow cannot change defaults, remove assignments or bypass team policies. See Autodesk's [default Flex assignments](https://www.autodesk.com/support/account/admin/flex/overview) and [user classification policy](https://www.autodesk.com/support/account/admin/users/manage-user-role-policy).

The separate action browser permits one exact native `POST /api/v1/apigee/teams/{teamId}/users` with first name, last name, email, Manage return URL, the verified administrator's ID and the website's education-team marketing setting. Autodesk's [add-user workflow](https://www.autodesk.com/support/account/admin/users/add-remove-users) may send an invitation. Product grants, group changes, administrator roles and resending invitations remain unavailable. A native success ID is reconciled against a fresh complete inventory, regular role, expected classification and zero assignments. A duplicate/pending response is completed only after a matching user is found by a full read; no second submission is attempted.

An existing user completes with the same successful notification as Bluebeam while preserving their profile, current role and assignments. Unknown submissions retain their encrypted response and resource lock; reconciliation only reads. The ordinary Autodesk collector still permits GET requests only. Its action/preflight proxy uses the same four inventory hosts and excludes identity/token issuance hosts. Migration **012** extends the fixed workflow catalog without changing existing runtime sessions or schedules. Migration **013** adds private per-job encrypted policy receipts, retained before parsing and during orphan cleanup; they are excluded from public action details.

## API for scripts

Scripts can use scoped API credentials after migration **016**. In **Integrations → Create API credential**, select the runtime owners, **View action previews and results** (`actions:read`), **Run runtime actions** (`actions:write`), and the specific **Allowed actions**. For Autodesk, select **Create Autodesk user** (`autodesk.create_user@1`). Bluebeam uses `bluebeam.create_user@1`. New and existing credentials default to no action access; schedule/runtime-creation permissions do not grant it. Workflow grants name exact versions, so adding a new workflow does not expand an existing credential.

For user creation, leave **Create runtime configurations** (`runtimes:write`) unchecked. That permission adds runtime entries and requires **All owners in this tenant**; selecting specific owners automatically clears and disables it. Specific owner selections also remove the all-owners selection, so a scoped credential stays scoped. Missing allowed actions are explained before submission, and form entries survive validation errors and background refreshes until creation succeeds.

Use `Authorization: Bearer <credential>` over the configured trusted HTTPS origin. Bearer requests need no portal login, cookie, Origin or CSRF header. Existing browser sessions retain their administrator and Origin/CSRF requirements for writes; viewers can inspect scoped history. A credential needs the route permission, matching tenant/runtime scope and matching workflow grant on every request, including confirming, cancelling or reconciling an action created by another caller. Lists hide workflows/history outside its grants. Integration credentials cannot submit raw jobs, import/revoke sessions, edit owners or mint credentials.

To provision a credential through the administrator browser API, `POST /api/integrations/tokens` accepts this example body (use a real runtime UUID in `ownerIds`):

```json
{
  "label": "Autodesk onboarding",
  "ownerIds": ["20000000-0000-4000-8000-000000000002"],
  "permissions": ["actions:read", "actions:write"],
  "actionWorkflows": ["autodesk.create_user@1"],
  "expiresInDays": 90
}
```

The secret is returned once; store it privately. Credential listings show the selected workflows without the secret. Action permissions require at least one supported workflow; unknown, duplicate and wildcard workflow grants are rejected. Add `status:read` if the integration also needs owner IDs/health through `GET /api/integrations/status`. Credential expiry/revocation blocks subsequent requests, including confirmation; it does not cancel an already accepted job. Use cancellation through another authorized credential or the portal for queued/running work.

Scripts use the same two-step workflow as the manager. Confirmation is an explicit API request and can be sent by authorized automation after it inspects the returned preview; no dashboard click is required. Action job failures are available through the integration event feed and failure subscriptions. Uncertain outcomes retain read-only reconciliation:

| Request | Credential permission | Purpose |
|---|---|---|
| `GET /api/runtimes/:runtimeId/actions` | `actions:read` | Allowed action catalog and latest 100 scoped runs |
| `POST /api/runtimes/:runtimeId/actions` | `actions:write` | Queue a preview; body below |
| `GET /api/runtimes/:runtimeId/actions/:actionId` | `actions:read` | Durable status, preview, expiry, normalized failure reason and result |
| `POST …/:actionId/confirm` | `actions:write` | Explicit confirmation with `{"previewHash":"returned hash"}` |
| `POST …/:actionId/cancel` | `actions:write` | Cancel a preview/queued/running operation with `{}` |
| `POST …/:actionId/reconcile` | `actions:write` | Read-only verification of an uncertain submission with `{}` |

Example Autodesk preview request to `POST /api/runtimes/:runtimeId/actions` (use `bluebeam.create_user@1` for Bluebeam; the same fields and confirmation endpoints apply):

```json
{
  "workflow":"autodesk.create_user@1",
  "input":{
    "email":"example@example.invalid",
    "firstName":"Example",
    "lastName":"Person",
    "role":"user",
    "license":null
  },
  "idempotencyKey":"onboarding-example-001"
}
```

Retain the returned action ID. Poll its status until `ready`, review its preview, then submit its exact returned `previewHash` to confirm. Reusing a preview idempotency key with identical normalized input returns the original operation; changed input with that key is rejected. A fresh intentional repeat uses a new key. Existing-user success returns `already_exists` with a persistent notification, including the observed user record. Scripts must inspect the action's final state, not treat queue HTTP 202 as completion.

For an external onboarding flow:

1. Submit the preview above with a stable ticket/request idempotency key; HTTP 202 returns `id`, `jobId`, `state: "previewing"` and the normalized input.
2. Poll `GET /api/runtimes/:runtimeId/actions/:actionId`. Continue only when `state` is `ready` and the returned team, email, role and product-assignment settings match the intended request. Autodesk also requires `preview.canExecute` to be true; Bluebeam previews do not have that field. Failed/blocked/expired previews cannot authorize creation.
3. POST `{"previewHash":"the exact returned previewHash"}` to the action's `/confirm` endpoint. Repeated confirmation returns the same queued or completed operation. Input/role/license overrides are rejected.
4. Poll the same status endpoint until `succeeded`, `failed`, `cancelled`, `expired` or `uncertain`. On success, `result.outcome` is `created`, `already_exists`, or `present` after reconciliation; `result.message` and `result.users` contain the normalized receipt. `reason` reports the current job's normalized failure code.
5. If submission is `uncertain`, keep the action ID and POST `{}` to `/reconcile` when ready to check. This verifies presence without another invitation. Recreating or confirming the uncertain submission cannot bypass its resource lock.

Out-of-scope owners return 404; missing route/workflow grants return 403; expired/revoked credentials return 401; invalid fields return 400; preview/idempotency/resource conflicts return 409. Polling never contacts Autodesk directly. A paused collection schedule still permits one-off actions; a disabled owner or missing verified session does not.

## Uncertain submissions and recovery

Migration **011** adds the action ledger/job associations and the `action` job kind. Inputs, previews, raw provider responses and detailed receipts use immutable encrypted blobs; private metadata records their references, input/resource hashes, workflow version, confirmation and submission reservation. Only projected input/preview/result information is exposed to scoped portal users. Raw responses, tokens, keys and internal blob references are excluded.

One unresolved operation locks a runtime/email resource. The database submission reservation commits before the browser starts; the browser also checks a short permit bounded by the active job lease before its one mutation. Mutation redirects and automatic mutation retries are forbidden. Raw responses are encrypted immediately and archived by the host before further parsing/publication. Orphan cleanup retains that response before deleting its per-job key; unavailable archival leaves the stage intact.

A lost response, worker loss, late cancellation or failed postcondition after reservation leaves **uncertain**, preserving the accepted inventory and blocking another write for that resource. A reserved attempt may have stopped before actually submitting; its timestamp is a conservative reservation, not proof of provider execution. **Check submission result** performs only a full read. If the user is now present with the intended role/no license, the receipt reports verified presence while retaining uncertainty about attribution to the original request. An absent or mismatched result stays uncertain; this first version provides no automatic replay or force-unlock. Investigate before any further write. Cancellation after reservation cannot promise to undo a request already received by the provider.

The normal inventory container continues to deny every mutation. The action phase has its own fixed entry point/proxy mode with app/signin/US GraphQL hosts, no token host, disabled provider JavaScript, an exact owned mutation body and fixed account/input. The existing pinned image, non-root sandbox, seccomp, network-none isolation and resource bounds are unchanged. Provider errors become normalized failure codes; their raw text remains encrypted.

### Uncertain-submission alerts

Migration 018 ties each uncertain-submission incident to its action and restores alerts that older successful reads may have closed. Collection, health checks and other previews cannot resolve them. Only successful completion/reconciliation of the associated action resolves that alert; acknowledgement remains separate.

### Browsing open actions and history

The Actions tab keeps open previews, active jobs and uncertain submissions in a separate **Open actions** section, with completed/cancelled/expired/failed runs under **Action history**. Each section has independent pagination, preserved during polling. An older uncertain submission keeps its **Check submission result** control even after more than 100 newer terminal runs.

`GET /api/runtimes/{id}/actions` accepts `state=all|open|closed` (default `all`) and a `before` cursor. Responses contain up to 100 actions, `nextCursor`, and scoped `counts` for open, closed and total records. Follow the cursor until null; workflow and tenant/owner restrictions apply to both rows and counts. Pagination does not remove evidence or weaken uncertain-submission resource locks.
