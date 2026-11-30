# Network access and certificate trust

Browser Automate has no preconfigured remote dashboard, office network, VPN, shared proxy or certificate authority. Set up these resources for your own installation. Provider sessions, login tokens and keys belong to that installation.

## Local access

After [control-plane setup](CONTROL_PLANE.md#deployment), open **http://127.0.0.1:8787** on the installation host. The API binds to loopback; PostgreSQL defaults to `127.0.0.1:15433`. Use a separate host or configure available ports before running alongside another installation.

Setup writes the login token to:

```text
$HOME/.local/share/browser-automate/control-plane/login-token
```

Read it privately as the installation's operator and enter it in the sign-in form. Never paste tokens into chat, Git, screenshots or command arguments. The dashboard does not store them in browser local storage.

## Remote HTTPS access

Choose a hostname reachable by your intended clients, a TLS certificate trusted by those clients and explicit network access rules. The examples below use `automation.example.invalid` as a placeholder; replace it with your own hostname.

Set the private control-plane `settings.json` origin to the exact browser origin, while keeping the API port on loopback:

```json
{ "origin": "https://automation.example.invalid", "port": 8787 }
```

For a Caddy reverse proxy running on the same host, the corresponding site block is:

```caddyfile
https://automation.example.invalid {
    reverse_proxy 127.0.0.1:8787
}
```

Provision a trusted certificate for your hostname. With an internal certificate authority, install only its public root certificate on authorized clients after independently verifying its source. Keep the private CA key outside the checkout and client devices. Do not disable certificate validation or reuse another application's private proxy configuration or CA files.

Validate the proxy configuration, then reload your own proxy and restart this installation's API after changing settings:

```sh
systemctl --user restart browser-automate-control-api.service
```

The configured origin must exactly match the browser address, including any nondefault port. The API rejects mismatched Host/Origin values and does not trust forwarded headers to bypass those checks. HTTPS origins produce Secure, HttpOnly, SameSite session cookies; mutating browser requests also require the CSRF token.

Permit the HTTPS endpoint only from your approved network/client addresses. Keep API and database ports on loopback. Network permissions are separate from the dashboard's application login, tenant permissions and provider authentication.

## Diagnose connectivity

If the browser cannot connect, first verify the chosen hostname resolves to this installation, the client can reach its HTTPS port and the certificate matches the hostname. Inspect your own proxy/service logs and network rules before changing access. A new client address needs its own reviewed rule or membership in a deliberately approved network.

If the API returns `invalid_host` or `invalid_origin`, compare the browser URL, private `origin` setting and proxy host preservation. A random localhost forwarding port is rejected unless it is the configured origin. Service restart expires dashboard logins while retaining runtime and provider-session state.
