# RocketCyber Devices collector

`rocketcyber-inventory@0.1.0` collects the account-scoped **Devices → Agents** page. It uses the existing managed worker, encrypted session versions, per-job keys, host account lock, fenced publication and inventory endpoint. The dashboard supports immutable account setup, candidate import/verification, complete inventory, search, manual collection and scheduled health reads after enablement.

## Shared authentication

RocketCyber can now link to a separate [KaseyaOne authentication connection](KASEYAONE_CONNECTIONS.md). Native SSO produces a product-only candidate, then this full collector verifies it before acceptance. The read collector and its exact-host/request policy remain unchanged. Product health is independent of shared authentication health; expired shared login does not invalidate an accepted working product session.

## Scope and data

The account ID comes from the operator's Devices URL. That account includes descendants whose **numeric account-path segments** contain the configured root and end at the record's organization ID. Similar-looking IDs and unrelated organizations fail verification. The page's table user ID is a UI configuration parameter; it is not treated as the authenticated user's identity. The authenticated page's separate user fingerprint and organization scope must remain stable across all pages and both passes. Neither fingerprint nor portal API keys are published.

The collector projects these fields from the page's structured table metadata and matching rendered rows:

| Fields | Meaning |
|---|---|
| Device ID, hostname | Exact source device identity and name |
| Organization ID/name, account path | Device ownership and verified hierarchy |
| IPv4 address, MAC address | Page-reported addresses, with nulls preserved |
| OS, platform, family, version, edition, architecture, build, release | Separate source OS fields |
| Agent version | Source version string, preserved without parsing |
| Status, last seen | Page-reported connectivity and last-connected time |
| Created | Device record's creation date, kept separate from last seen |
| Comments | Matching row's plain text; blank becomes null |

Arbitrary `details`, hidden credentials, tracking metadata and raw HTML are excluded. Unknown source values remain null; no absent date, IP or OS component is invented. Status and last-seen represent the server-rendered page snapshot. The browser's subsequent heartbeat polling is not included, and these observations do not prove endpoint enforcement.

The collector does not visit device Details/Inventory/Logs tabs or execute actions. Those separate views need explicit contracts if added later.

## Completeness and isolation

Each pass requests pages 1 through the server-reported final page at exactly 100 rows per page. It checks current page, total count, page count, row count, organization scope, row/comment identity and globally unique device IDs. It repeats the full traversal and requires the same inventory and fields. Connectivity/last-seen may advance between passes; the second pass is retained. Count changes, missing/repeated pages, changed inventory, principal/scope changes, limits or cancellation prevent publication. Empty fleets currently fail closed because this contract requires device ownership evidence.

Website JavaScript is disabled. The actual browser request policy permits only HTTPS `GET /devices` with the five exact configured query parameters. It blocks assets, heartbeat APIs, SSO, exports and action requests. The dedicated egress proxy permits only `app.rocketcyber.com:443`. The pinned image, non-root sandbox, network-none container, seccomp profile and resource/deadline limits match the existing runner. No database credential or control-plane master key enters the container.

## Setup and use

Open the RocketCyber Main runtime. For a new installation, enter the expected **accountId** and **userId** from the Devices URL. This immutable binding is stored encrypted. A session import cannot choose another account. Setup leaves Main paused and explicit renewal unverified.

1. Borrow a current session from a signed-in `https://app.rocketcyber.com` tab.
2. Choose **Upload session** with the plaintext Scrapeyy v1 JSON. The GUI automatically queues full verification and displays reconnect progress; import-only/manual candidate verification also remains available.
3. A complete verified inventory enables **Enable**. Enabled manual collections and health jobs use the same full contract.

The read-only API is `GET /api/runtimes/:id/inventory`, under the normal login and tenant/runtime permissions. It returns `{snapshot:null}` before first acceptance, then only the projected inventory. Search in the dashboard supports hostname, organization, IP/MAC substrings and exact device ID. Provider strings, including comments, are escaped before rendering.

Failures preserve the previous accepted inventory/session. Expired authentication reports `authentication_required`; no read retry submits login/MFA. Authentication expiry remains unknown, and `renewalStatus` is `not_attempted`. This collector does not qualify renewal or inherit KaseyaOne refresh credentials.
