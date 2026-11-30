# Collection exports and integrations

Accepted collections can be downloaded as JSON or retrieved by middleware through a scoped API credential. Webhooks announce the first accepted collection, meaningful changes, failures and recovery. The **Integrations** workspace manages credentials, subscriptions and delivery history. **Session failure alerts → Configure webhook alerts** opens a failure/recovery preset with all owners selected. Leave the receiver unconfigured until an HTTPS URL is available; creating a webhook then enables delivery. Unsaved webhook forms survive polling/navigation in memory and clear on sign-out or successful creation. Ticket matching and Autotask note/attachment formatting belong in the consuming middleware.

## Collection history

Every accepted full read, including verification and session upkeep that returns inventory, creates an immutable encrypted export. The acceptance transaction registers its snapshot and notification together. Failed or fenced publications create neither. Downloads read stored results without contacting a provider and remain available after a login disconnects.

In **Runtimes → Collections**, use **Download JSON** beside any collection. The history pages through 50 exports at a time. Each document has this envelope, with invented example identifiers:

```json
{
  "schemaVersion": "rba.collection.v1",
  "collectionId": "10000000-0000-4000-8000-000000000001",
  "collectionSequence": "1",
  "runtime": {
    "id": "20000000-0000-4000-8000-000000000002",
    "label": "Example inventory",
    "source": "autodesk",
    "accountRef": "primary"
  },
  "jobId": "30000000-0000-4000-8000-000000000003",
  "dataSchemaVersion": "autodesk_inventory.v1",
  "startedAt": "2026-10-28T12:00:00.000Z",
  "finishedAt": "2026-10-28T12:01:00.000Z",
  "complete": true,
  "changed": true,
  "contentHash": "sha256-of-canonical-collection-data",
  "recordCounts": { "users": 0, "products": 0, "unlistedAssignmentPools": 0 },
  "data": { "schema": 1, "kind": "autodesk_inventory", "complete": true }
}
```

The example abbreviates `data`; real exports contain the adapter's complete explicit projection, including account/organization and record associations. Cookies, session credentials, keys, configuration blobs, provider response bodies and unrecognized source fields are excluded. IDs and exact decimal quantities retain their existing string representation; unknown values remain null, and estimated/delivered/calendar dates retain their separate meanings.

Change detection ignores the collection's `startedAt` and `finishedAt` and the order of arrays of records. It retains scope, provider timestamps such as last check-in/login, record identifiers, quantities and other collected facts. A provider fact changing is a data change even when an operator considers it routine. Existing latest accepted results are seeded into history during rollout. Earlier snapshots without a retained database reference cannot be reconstructed as historical exports. Accepted exports remain immutable within the configured retention window.

## Collection retention

Migration 015 defaults every runtime to **100 accepted collections**. In **Runtimes → Collections**, administrators set **Collections to keep** to an integer from **1 to 10,000**. The displayed saved count covers the whole history, including additional pages. Saving a lower limit immediately removes the oldest excess metadata/downloads. Raising the limit allows future history to grow to that limit; it cannot restore removed snapshots.

Every accepted full read counts, including unchanged data, verification, session upkeep and action verification. When accepting collection 101 at the default limit, collection 1 expires and collections 2–101 remain. Only a successful fenced publication advances the window; failed reads preserve the previous latest data and timestamps. Public IDs are never reused, and sequence numbers continue increasing. Change detection compares against the previous latest collection even at a limit of one.

Pruning and durable file-deletion requests commit together with accepted publication or the policy edit under the runtime lock. The worker removes expired export files and their original result files after commit, in batches of up to 200 files per runtime per maintenance pass. Missing files are safe to acknowledge after an interrupted cleanup; other failures stay queued for retry. Downloads and latest-result reads hold a shared runtime lock through decryption so cleanup cannot remove a file during a read. Files still referenced by the current accepted result, another retained collection or an action result/receipt remain protected. Existing excess history is reconciled by worker maintenance even for paused runtimes.

This bounds collection snapshots, rather than all stored evidence. Session versions, rotating-token checkpoints/responses, action evidence, job summaries, incidents, event journals, webhook attempts and historical unreferenced files remain retained. These stores can still grow and require their own retention design. Backup copies are also independent of the online collection window.

Collection reads return `404 collection_not_found` for expired IDs. Webhooks and event-feed entries retain the original immutable ID and may outlive its download. Consumers should retrieve and keep required exports within the retention window, or recover using the latest collection. At a five-minute cadence, 100 collection-only reads cover roughly eight hours; upkeep and manual reads shorten that window.

`Control.create` and `POST /api/runtimes` accept optional `collectionRetentionLimit` (default 100). Creation responses include it, and collection-list responses include `retentionLimit` and `retainedCount`. An authenticated administrator browser session can use `POST /api/runtimes/{id}/collection-retention` with `{"limit":100}`; it requires the usual Origin/CSRF checks and returns `{"limit":100,"removed":0}`. Scoped integration credentials cannot edit existing retention policies; schedule-write permission only controls cadence. Changes are audited as `collection_retention_changed`.

## Collection schedules

Set **Collection interval (minutes)** in **Runtimes → Collections** or **Session Manager → Policy**. The supported interval is 5–1440 minutes. Saving an interval updates the next collection clock for an enabled runtime; it does not enable a paused runtime or change session upkeep, renewal deadlines, failure backoff, or the 15-minute verification freshness window. A long cadence can legitimately show stale verification between reads. Complete session-upkeep reads can also save updated inventory independently of the collection cadence.

Code using `Control.create` accepts `collectionIntervalSeconds`. The authenticated creation API accepts the same field. New runtimes start paused and require their normal independently bound account configuration and full session verification. Changing an interval during an unattended access trial is refused; trials retain their fixed five-minute cadence. Scheduling is interval based, rather than a wall-clock or cron schedule. When clocks overlap, due native renewal runs first; otherwise due collection takes precedence over upkeep. A collection keeps its collection pause/failure semantics even when upkeep is enabled. Dispatch advances only its own clock; a successful full read satisfies both read schedules and resets their intervals from completion. Pausing either schedule leaves the other independently eligible. Eligible runtime jobs are claimed by oldest queue time, with a stable tie-breaker, while locked owners are skipped.

## API access

Tenant administrators create credentials in **Integrations → Create API credential**, selecting owners, permissions and an expiry of 1–365 days. The default permissions are read-only. Credentials are displayed once, stored only as a hash, and can be revoked immediately. Owner scopes cover runtime IDs and shared authentication-connection IDs independently; a linked product does not confer access to its shared login. Tenant-wide scopes also include control-plane health events.

Send `Authorization: Bearer <credential>` over the existing trusted HTTPS origin. Keep credentials out of URLs, logs and source control. Browser login retains its existing Origin/CSRF checks. Integration credentials are accepted only on the routes listed below. Runtime actions require separate explicit `actions:read`/`actions:write` permissions and an exact `actionWorkflows` grant after migration 016; schedule/runtime-creation permissions do not grant action access. Credentials cannot import sessions, submit raw jobs or modify other application settings.

| Method and path | Permission and response |
| --- | --- |
| `GET /api/runtimes/{id}/collections` | `collections:read`; 50 metadata rows, newest first; follow `nextCursor` with `?before=` |
| `GET /api/runtimes/{id}/collections/latest` | `collections:read`; latest saved export, or 404 when none exists |
| `GET /api/runtimes/{id}/collections/{collectionId}` | `collections:read`; exact immutable export; add `?download=1` for an attachment |
| `GET /api/integrations/events` | `events:read`; forward journal with `after`, `limit` (1–100), optional `ownerId` and `type`; `recent=1` returns newest first for inspection |
| `GET /api/integrations/events/{eventId}` | `events:read`; exact event |
| `GET /api/integrations/status` | `status:read`; scoped owners, health, verification age, schedules, latest collection IDs and worker availability |
| `GET /api/integrations/incidents` | `status:read`; scoped incident history, acknowledgement and resolution; follow `nextCursor` with `?before=` |
| `POST /api/runtimes/{id}/schedule` | Explicit `schedules:write`; body `{"intervalSeconds":1800}` |
| `POST /api/runtimes` | Explicit tenant-wide `runtimes:write`; fields `site`, `accountRef`, `label`, optional `tier`, typed `config`, `collectionIntervalSeconds`, and `collectionRetentionLimit` |
| `GET /api/runtimes/{id}/actions` | Explicit `actions:read` plus workflow grants; allowed catalog and 100 runs per page; `state=all|open|closed`, `nextCursor` with `?before=`, and scoped counts |
| `GET /api/runtimes/{id}/actions/{actionId}` | Explicit `actions:read` plus the action workflow grant; durable status, preview and result |
| `POST /api/runtimes/{id}/actions` | Explicit `actions:write` plus the submitted workflow grant; queue a typed preview |
| `POST /api/runtimes/{id}/actions/{actionId}/{confirm,cancel,reconcile}` | Explicit `actions:write` plus the stored workflow grant; [request bodies and lifecycle](RUNTIME_ACTIONS.md#api-for-scripts) |

Read routes also accept existing scoped browser sessions; schedule and creation writes require an administrator session with CSRF protection. The integration-management routes are for tenant administrators using browser sessions:

- `GET/POST /api/integrations/tokens`; create with `label`, `ownerIds` (null for all tenant owners), optional `permissions`, `expiresInDays`, and `actionWorkflows` (required for action permissions). Lists support `state=all|active|revoked|expired` (API default `all`), return 100 rows per page with `nextCursor` for `?before=`, and include counts for each state. The portal starts with active credentials and provides filters and previous/more controls. Revoked history cannot hide an active key. The response includes the available `actionCatalog`; credential rows include their selected workflow IDs and status. Action grants and workflow selections are off by default in the UI and API.
- `POST /api/integrations/tokens/{id}/revoke` with `{}`.
- `GET/POST /api/integrations/webhooks`; create with `label`, HTTPS `url`, `ownerIds`, optional `eventTypes`.
- `POST /api/integrations/webhooks/{id}` with `enabled` and optional replacement `eventTypes`.
- `GET /api/integrations/webhooks/{id}/deliveries`; 50 rows and per-attempt history, with `?before=` pagination.
- `POST /api/integrations/deliveries/{id}/resend` with `{}` for a delivered or exhausted delivery on an enabled endpoint.
- `GET /api/integrations/audit`; recent configuration changes, including credential creation/revocation and webhook edits/resends.

The credential form clears and disables **Create runtime configurations** when specific owners are selected. Adding runtime entries requires a tenant-wide credential; running Autodesk/Bluebeam user actions uses the separate action permissions. Mixed all-owner/specific-owner selections resolve to the specific owners. Form drafts survive validation errors and polling, and a missing allowed-action selection is explained before sending the request. The API still rejects `runtimes:write` with a non-null owner scope as `runtime_creation_requires_tenant_scope`.

Configuration audit entries contain actor/resource metadata without credential values. Replacing a receiver URL, owner scope or signing key uses a new subscription; disable the old endpoint and copy the newly generated secret into the receiver.

## Event subscriptions

`collection.changed` fires for the first accepted result and subsequent changes to collected facts. `collection.completed` is an optional subscription for every accepted read. Completion and change events reference the exact collection ID and authenticated API path, keeping large inventories out of the notification body.

Failure subscriptions run independently of data changes. Every failed attempt has a unique event ID. Repeated failures with the same owner and reason share an `incidentId` where an owner-visible incident exists; `incident.resolved` announces verified recovery. A product-scoped recovery failure does not disclose the shared login's private incident. Middleware should use event IDs to deduplicate deliveries and available incident IDs to update an existing ticket. Operator cancellations do not generate failed-operation events. A successful replacement read does not erase earlier failure events.

| Event types | Trigger |
| --- | --- |
| `collection.changed`, `collection.completed` | Accepted complete snapshot |
| `collection.failed` | Collection job failure, including queue deadline, changed admission and worker loss |
| `session.check_failed`, `session.renewal_failed`, `session.verification_failed`, `session.recovery_failed` | Corresponding product/session or shared-login operation failure |
| `session.capture_failed`, `session.expired` | Failed/deadline-expired attended capture or observed provider expiry |
| `job.failed` | Optional common event for any failed product/shared-login job |
| `action.failed` | Failed action job; uncertain actions retain their existing reconciliation requirements |
| `runtime.failed`, `connection.failed` | Owner enters degraded or needs-login health |
| `runtime.health_changed`, `runtime.state_changed`, `connection.health_changed`, `connection.state_changed` | Owner health or dispatch transition, including automatic pause and recovery |
| `incident.opened`, `incident.resolved` | Incident transition; acknowledgement alone does not establish recovery |
| `worker.failed`, `worker.recovered`, `scheduler.failed`, `scheduler.recovered` | Control-plane health transition, once per transition and tenant |
| `webhook.delivery_failed` | Delivery exhausts its retry budget; its failed endpoint is excluded from this notification |

Session-upkeep failures use `session.check_failed` even though the underlying full collector can produce inventory. Shared KaseyaOne upkeep failures also use that event because its combined check may fail before a native refresh is attempted. Product jobs explicitly dispatched as renewal use `session.renewal_failed`. Subscribing to all default failure events covers both cases without claiming a refresh was attempted when it was not.

System health events require a tenant-wide owner subscription/credential. The API process monitors the browser worker and dispatches webhooks, so a stopped worker can still produce an external notification. A complete host, API or database outage requires an external uptime monitor; events cannot be saved or delivered while their storage or sender is unavailable.

## Receiving and verifying webhooks

Events have schema `rba.event.v1`, with `id`, journal `cursor` (a decimal string), `type`, `createdAt`, `owner` and `data`. A subscription receives future matching events; use the API feed to recover earlier events. Existing accepted collections do not emit another first-success notification when a receiver is added: seed middleware from the latest-export API, then consume the feed/webhooks with deduplication. An optional completion subscription can announce the next unchanged full read. Save each successfully processed cursor and fetch forward using `after`. Journal insertion is serialized per tenant so forward cursors cannot skip an earlier uncommitted event. Consumers must tolerate webhook reordering and repeated delivery.

Webhook requests use the [Standard Webhooks signing format](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md):

- `webhook-id`: the event UUID, stable across retries and manual resend.
- `webhook-timestamp`: the current delivery attempt time in Unix seconds.
- `webhook-signature`: `v1,<base64 HMAC-SHA256>` over `id.timestamp.rawBody`.

Decode the base64 part after `whsec_` to obtain the signing key. Verify the signature against the original request bytes with a constant-time comparison, check timestamp freshness, and durably deduplicate by event ID before applying side effects. Return a 2xx response after safely accepting the event into your processing queue. A webhook acknowledgement means receipt, rather than completion of the ticket update.

Delivery occurs outside browser containers and the collection transaction. It uses up to eight attempts per delivery cycle, exponential backoff with jitter, a ten-second HTTPS request deadline, and a durable 30-second lease. Every attempt is retained. Any non-2xx response, including redirects, is a failure. An interrupted sender may have reached the receiver; retry retains the event ID. Disabling a subscription stops new matching notifications and pauses queued deliveries; a request already in flight may complete. Manual resend starts a new retry cycle and keeps its attempt history and event ID.

Signing secrets and complete callback URLs are encrypted. URL queries are redacted in listings; provider responses and receiver response bodies are never logged or exported. Public destinations are resolved and checked against reserved/private address ranges on every attempt, with the validated address pinned to the HTTPS connection. Redirects are never followed, and normal TLS verification remains enabled.

For a private middleware receiver, explicitly configure its exact HTTPS origin in private settings, for example:

```json
{"webhookPrivateOrigins":["https://middleware.internal.example:9443"]}
```

Restart the API after changing this setting. The certificate must be trusted by Node; there is no insecure TLS bypass. This setting authorizes only webhook delivery.
