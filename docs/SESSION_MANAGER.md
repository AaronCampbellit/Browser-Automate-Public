# Session Manager

## Use the portal

Open **Session Manager** beside **Runtimes**. Search by owner/provider/recovery source or filter to shared logins, products or owners needing attention. Each owner has five sections:

- **Overview:** current health, upkeep and collection schedules, verification time, provider deadlines, renewal capability, recovery source and active work.
- **Versions:** encrypted version metadata and parent lineage, with 20 rows per page. The latest 100 versions are available; retained evidence is not deleted by this display limit.
- **Activity:** separately expandable incidents, jobs and audit history. Open sections/results and the selected tab survive polling. Incidents open once per unresolved reason; a successful verifier resolves them. Acknowledgement records the operator without claiming recovery.
- **Recovery:** native KaseyaOne recovery for linked RocketCyber/EDR products, supported attended capture from the approved browser, candidate verification and file upload. Capture receipts link to the normal verification job and distinguish capture completion from accepted authentication.
- **Policy:** independently enable session upkeep and choose its cadence. Administrators can also change collection cadence. Session and recovery evidence retention is **retain all**. Collection snapshots have a separate limit, defaulting to the latest 100 per runtime and adjustable in Collections after migration 015. Portal incidents/recovery events are always available; configure external failure/recovery subscriptions in [Integrations](COLLECTION_INTEGRATIONS.md).

**Manage authentication connections** expands the connection creation and configuration controls. Product links are configured in **Runtimes → the supported RocketCyber/EDR product → Overview → Authentication**. A product link does not grant access to its shared connection. Both permission scopes are required for recovery or link changes.

## Upkeep and collection

Collection remains governed by the product's existing enabled/paused/disabled state. Session upkeep has its own enabled flag, interval and next-check clock. A paused product can continue session checks when upkeep is enabled. Disabling the product or revoking its accepted session stops both. Pausing upkeep cancels its scheduled jobs and fences running publications; it does not turn off enabled product collection. The UI labels both settings explicitly.

`Verify access now` is a bounded one-off check that can run while collection and upkeep are paused. It does not enable either schedule. Disabled owners, known expired state and confirmed login/MFA requirements still block dispatch. An administrator enables upkeep only after fresh account verification, with an accepted unexpired session.

Product checks run the existing complete collector, including account, scope, pagination and accepted-history validation. They can update stored inventory/order observations even when scheduled collection is paused. A single successful read advances both eligible next-check clocks; overlapping schedules do not create competing work. Product session upkeep is 5–60 minutes; KaseyaOne upkeep is 5–10 minutes. Product collection has its own 5–1440 minute interval. A cadence longer than the 15-minute verification freshness window can legitimately show stale status between reads.

Authentication failures stop checks and require recovery. Product transport failures retain accepted facts, back off for 15 minutes and stop both automatic schedules after three consecutive failures. Lost product workers also pause both schedules. An uncertain KaseyaOne rotation quarantines that root lineage and requires a current attended sign-in; replaying an old refresh token is unsafe. Continuity trials retain their fixed five-minute cadence and cannot be edited through session policy; ending a trial stops its supervision as well as collection.

Session checks are not a promise that every provider supports explicit renewal. KaseyaOne retains native refresh and independently verified identity each cycle. Product `renew` admission requires a qualified adapter or the separately identified Autodesk/Bluebeam native-refresh capability; neither implies a completed duration trial. Unknown server expiry remains unknown; copied browser cookie dates are never extended. Multi-day qualification, RMM/BullPhish adapters and device actions remain separate work. Typed Autodesk/Bluebeam user actions have their own [preview/confirmation workflow](RUNTIME_ACTIONS.md).

## Attended recovery without exporting a file

Normal sign-in and MFA stay with the operator. Capture supports the selected signed-in Lenovo order page, ThreatLocker portal, RocketCyber application or KaseyaOne dashboard. It reads only that provider's scoped cookies and the selected tab's original-origin storage. Lenovo retains the source account-response check. Other providers' candidates are checked by their existing full account verifier. Source capture alone does not establish account authentication.

The control-plane host needs this optional setting in its existing owner-only settings JSON outside Git:

```json
{"attendedCapture":{"endpoint":"http://localhost:8931/mcp"}}
```

Merge that property into the existing settings; do not replace the database, paths or users. Restart the API and worker between jobs. The endpoint accepts only HTTP loopback with exact `/mcp`, no credentials, query or fragment. It is never accepted from a browser/API request. The source laptop runs the existing approved Playwright MCP extension bridge and SSH reverse tunnel; see [source setup](OPERATIONS.md#attended-recovery-from-windows-chrome) and the portal's **Browser bridge setup and troubleshooting** link. There is no browser-debug port or arbitrary script interface in the portal.

1. Sign in normally to the intended provider and complete MFA. Select its signed-in tab. For Lenovo use the account order list/detail page.
2. Choose **Recovery → Capture signed-in tab** and approve the extension/browser connection. Keep the source bridge and SSH tunnel running. Only one attended capture uses the shared bridge at a time.
3. Observe the capture and following verifier in Recovery/Activity. The five-minute capture request has a 30-second lease with five-second heartbeats. It reserves the canonical owner against import, collection and refresh races.
4. A fresh per-request RSA key wraps source-generated AES-GCM state encryption. Only ciphertext leaves the source browser bridge. The private request key stays in server memory; candidate state is stored in the existing encrypted blob store. Passwords/MFA codes and raw browser errors are not captured or persisted.
5. The normal owner verifier accepts the candidate under lease/generation/current-session fencing. Failed capture/verification preserves the previous accepted session and collection. Capturing a retired KaseyaOne refresh token fails; complete a fresh sign-in instead. Capture/upload does not automatically enable schedules.

An unavailable bridge produces an actionable capture failure and leaves scheduled native continuity alone. Cancel, disable, revoke, missed heartbeat or deadline fences late handoffs. Captures do not retry unattended, and the server never signs in or answers MFA for the operator. This release provides attended capture from the approved source browser; an interactive server-hosted sign-in screen remains future work. It is not required for continued KaseyaOne refresh or native recovery of linked RocketCyber/EDR products.

## API and persistence

Existing runtime/connection URLs remain supported. New metadata/typed-command endpoints:

| Endpoint | Permission / behavior |
| --- | --- |
| `GET /api/session-manager` | Scoped owners, clocks, open-incident counts, policy and recovery summaries; no credential values |
| `GET /api/session-manager/{runtime\|connection}/{id}` | Scoped versions, jobs, incidents, events and capture receipts |
| `POST …/policy` | Admin; `enabled`, `intervalSeconds`, optional product `collectionIntervalSeconds` |
| `POST …/check` | Operator; one-off full access check |
| `POST …/capture` | Admin; attended capture through the preconfigured bridge |
| `POST …/cancel-capture` | Admin; `captureId` belonging to that owner |
| `POST …/cancel` | Operator; `jobId` belonging to that owner |
| `POST …/acknowledge` | Operator; `incidentId` belonging to that owner |

All mutations retain exact Origin, CSRF and tenant/owner role checks. Provider account configuration remains independently bound and encrypted. No cookies, tokens, private keys, blob references, arbitrary endpoints or executable commands are returned.

Additive migration **006** adds product upkeep policy/clocks, job purpose, shared health cadence, connection incidents and capture reservations. Existing sessions, current pointers, observations and trials carry forward. The migration leaves product upkeep off by default; rollout explicitly enables it for freshly verified Main products. Connection scheduling retains its existing enabled/paused state.

Runtime-first locking still governs product operations; recovery takes product then root. Captures lock their existing owner before their reservation. One active canonical job/reservation per owner prevents duplicate writers; handoff and acceptance use transactions and immutable objects. Browser collector containers keep the same pinned image, sandbox, read-only mounts, per-job keys, reviewed egress and host locks. Capture uses the existing attended loopback bridge and passes no master key or database credentials to a browser.

Back up the private database and encrypted blob/key store together before deployment. Apply the idempotent migration, restart workers between jobs, then verify existing pointers/health and policies. Do not restore a pre-rotation KaseyaOne database snapshot over current credentials: use current verified state or attended recovery. Retention does not imply an old token is reusable.
