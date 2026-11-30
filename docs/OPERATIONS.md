# Standalone Lenovo operator guide

## Run once

The host needs Linux, a non-root operator with Docker access, Python 3, and Node 24.19 or newer in the Node 24 series. Install locked service dependencies with npm:

```sh
npm ci
npm run check
python3 run-isolated.py --private-dir /absolute/path/outside-the-checkout/lenovo-private
```

The wrapper runs the official Playwright 1.64.1 image pinned by digest. Chromium runs headed under bundled Xvfb with its sandbox enabled. The non-root container has a read-only root, tmpfs browser files, dropped capabilities, resource/deadline bounds and `--network none`. Its only outbound path is a temporary Unix-socket CONNECT proxy for exact reviewed Lenovo/static hosts on port 443 with public-address validation. Browser policy further restricts API paths and permits only the reviewed dictionary and normal renewal POSTs. No public port, database credential or Docker socket is mounted in the container. A directory lock prevents overlapping collectors; cleanup stops the container and proxy.

The checked-in seccomp profile is the upstream Playwright Docker profile used in the isolated browser, with namespace-local `chroot` additionally permitted so Chromium can start with capabilities dropped. Updating Playwright requires reviewing the matching image, profile and live behavior together.

Provision this private directory from an authorized encrypted capture. Directories require mode 0700 and files 0600, owned by the operator. Never put real configuration or sessions in the checkout:

For a new installation, choose a new absolute path outside the checkout. From the repository root, initialize it with OpenSSL and your usual editor:

```sh
(
set -eu
umask 077
RBA_PRIVATE="$HOME/.local/share/browser-automate/lenovo"
mkdir -p "$(dirname "$RBA_PRIVATE")"
mkdir -m 700 "$RBA_PRIVATE"
mkdir -m 700 "$RBA_PRIVATE/credentials" "$RBA_PRIVATE/state" "$RBA_PRIVATE/data" "$RBA_PRIVATE/egress"
cp config.example.json "$RBA_PRIVATE/credentials/config.json"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$RBA_PRIVATE/credentials/key.pem"
)
```

Run these commands only for a new directory; do not replace an existing key. Edit the private `credentials/config.json` to supply the independently confirmed customer ID and timezone, then use one of the capture/import workflows below. The placeholder is not usable authentication. Keep the key backed up separately from Git.

```text
lenovo-private/
  credentials/                  mounted read-only
    config.json
    key.pem                     RSA private key, at least 3072 bits
    session-import.enc          optional legacy encrypted initial session
  state/session.enc             created after a verified run
  state/session-candidate.enc   attended capture, awaiting VM verification
  data/
    snapshots/<run UUID>.enc    immutable encrypted observations/changes
    runs/<run UUID>.json        redacted attempt metadata
    last-success.json           atomic accepted snapshot pointer
    last-attempt.json           latest redacted attempt
    session-health.json         expiry clocks bound to the saved state digest
    renewal-test-last.json      finite test progress/result, when run
  egress/                       temporary proxy socket
```

The private configuration binds an independently confirmed account, not an identity selected by incoming records. Replace the placeholder:

```json
{
  "schema": 1,
  "customerId": "REPLACE_WITH_CONFIRMED_CUSTOMER_ID",
  "timezone": "America/Chicago",
  "pageSize": 25,
  "maxPages": 100,
  "maxOrders": 1000,
  "timeoutSeconds": 300
}
```

Unknown configuration fields are rejected. Page size is 1–100, pages 1–100, source orders 1–10,000, and timeout 30–600 seconds. There is an additional 660-second process bound. Limits never turn a truncated result into a successful snapshot. No supplier URL or secret is accepted through arguments/environment.

The initial capsule may use the explicitly imported `lenovo-vm-probe:v1` context. Updated sessions use `browser-automate:lenovo:session:v1`; observations use a distinct authenticated context. Both use AES-256-GCM with fresh nonces and RSA-OAEP-SHA256 wrapped data keys. Session plaintext stays in the process and temporary browser filesystem.

## Import a portable Scrapeyy session

A Scrapeyy build with **Borrow session** exports portable PIN/passphrase-encrypted or explicitly selected plaintext JSON. The file can be imported on multiple VMs without a destination public key or browser-control tunnel.

In the signed-in Lenovo order list/detail tab, open Scrapeyy → **Borrow session**.
Include these exact origins for the current collector:

```text
https://account.lenovo.com
https://openapi.lenovo.com
https://www.lenovo.com
https://passport.lenovo.com
https://bpsso.lenovo.com
```

Keep the account order tab open. Related origins contribute cookies even without
an open tab; local/session storage is available only from open permitted tabs
in the same browser profile/container. This collector restores storage only from
the account, passport and business-SSO origins; optional www/openapi storage in
the export is ignored. The importer filters unrelated origins. The extension reports omitted
storage/partitioned cookies and does not guarantee every site's session can
move to another device. No cookie expiration is extended.

A storefront-only (`www.lenovo.com`) export can also be staged: parent-domain
portal cookies may already grant account access. Missing account storage starts
empty, and storefront storage is never relabeled or copied to the account origin.
The importer reports `accountStorageCaptured` and `renewalCookiesComplete` so
successful short-term access is not confused with complete renewal material.

Transfer the downloaded file outside this checkout to the VM using your usual
private file transfer. Keep the existing private configuration and RSA key (or
provision those on a new VM as above), then run from the repository root:

```sh
chmod 600 /absolute/private/path/scrapeyy-export.json
python3 import-scrapeyy.py \
  --private-dir /absolute/path/outside-the-checkout/lenovo-private \
  --input /absolute/private/path/scrapeyy-export.json
python3 run-isolated.py \
  --private-dir /absolute/path/outside-the-checkout/lenovo-private \
  --mode verify-session
```

Encrypted input prompts for the PIN/passphrase privately in the terminal.
Plaintext input needs no secret. For a controlled automation pipe, the optional
`--passphrase-stdin` reads exact UTF-8 bytes; it does not strip a newline. Never
put the secret in command arguments or an environment variable. The export
secret is independent of the VM's RSA key. Short PINs remain susceptible to
offline guessing; a longer passphrase is preferable.

Import authenticates the encrypted envelope where applicable, checks Lenovo
scope/attributes and writes only an RSA-encrypted `session-candidate.enc` using
this VM's key. It holds the collector lock. An imported bundle's account is
**not yet verified**: configuration supplies the expected identity, and the
existing isolated `verify-session` command checks the live account, complete
90-date scope and accepted history before promotion. Import itself makes no
supplier request. Wrong PIN, malformed scope or unsafe input leaves the prior
candidate, active session and accepted observations unchanged.

Files require owner-only mode 0600; directories use 0700. Input and private
directory must be outside the checkout, without symbolic ancestors. The
reader bounds encoded files to 28 MiB (base64 overhead for Scrapeyy's 20 MiB
plaintext limit); this collector's converted Lenovo state is limited to 2 MiB.
Actual partitioned/first-party-isolated cookies are rejected. Firefox's
`partitionKey: null` represents an ordinary unpartitioned cookie and is accepted.
Host-only
versus domain cookie scope and original expiration are retained. An unspecified
SameSite attribute stays omitted so the destination browser applies its default.
Delete transferred plaintext when no longer needed.

## Attended recovery from Windows Chrome

Keep the private directory's existing key and independently confirmed account configuration. Sign in normally in the intended Lenovo order list/detail tab on the source laptop. In one PowerShell window, start the extension-backed MCP server:

```powershell
npx.cmd -y @playwright/mcp@0.0.83 --extension --shared-browser-context --host 127.0.0.1 --port 8931
```

In a separate window, forward the VM's loopback port to that server, replacing `YOUR_VM_SSH_HOST` with the existing SSH alias/host:

```powershell
ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -R 127.0.0.1:8931:127.0.0.1:8931 YOUR_VM_SSH_HOST
```

Both commands must stay running. `--shared-browser-context` lets connected HTTP clients reuse the approved browser while that shared connection remains active. A new HTTP client without it can request a separate extension connection even if an earlier client still appears connected. The VM client uses `http://localhost:8931/mcp`, matching the MCP server's accepted Host header; changing that URL to `127.0.0.1` can return HTTP 403 even through a working tunnel. The extension can show "No clients" until the VM issues its first browser request. A listening SSH port alone is insufficient if the Windows MCP process is absent; that case can close HTTP connections without returning a response. There is no need to paste extension tokens, cookies or passwords into chat.

If browser connection prompts do not appear, the extension provides a local connection token. Stop the Windows MCP process, use the extension's token copy button, then run these commands in that same PowerShell window. They accept either the bare copied token or its displayed environment assignment without echoing it or storing its value in shell history:

```powershell
$env:PLAYWRIGHT_MCP_EXTENSION_TOKEN = ((Get-Clipboard -Raw) -replace '\s','') -replace '^PLAYWRIGHT_MCP_EXTENSION_TOKEN=',''
npx.cmd -y @playwright/mcp@0.0.83 --extension --shared-browser-context --host 127.0.0.1 --port 8931
```

Keep the intended Lenovo tab open in the Chrome profile containing the extension. This token authorizes the local MCP/extension connection; Lenovo sign-in/MFA remains necessary. A server restart invalidates existing MCP HTTP sessions, so start a new VM provisioning attempt afterward. Never commit the token or request it through chat.

From the repository root on the VM, run:

```sh
npm run provision -- --private-dir /absolute/path/outside-the-checkout/lenovo-private
python3 run-isolated.py --private-dir /absolute/path/outside-the-checkout/lenovo-private --mode verify-session
```

When prompted in Chrome, select the signed-in Lenovo order tab and connect. Provisioning reloads that selected page and confirms a successful order response for the configured account. It exports only Lenovo-scoped cookies and that account origin's local/session storage. AES-GCM encryption and public-key wrapping happen in the source MCP process; only ciphertext is transferred. The private RSA key stays on the VM. No raw storage file, response body or screenshot is written.

The provisioning wrapper holds the collector lock and stages `session-candidate.enc`; it never replaces active credentials or accepted facts. `verify-session` launches the isolated VM browser with that candidate. Only a full successful account/90-date/pagination/history check promotes it to `session.enc`. A failed verification preserves the active session and last success. A new private directory can use this path without a legacy import capsule once its directories, key and account configuration are provisioned. Interactive password/MFA login remains an operator action.
