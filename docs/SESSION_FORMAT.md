# Portable session format

The importer accepts Scrapeyy v1 exports. The browser extension is an external capture tool; this repository contains the receiver, source-side MCP capture and isolated verifier. The protocol name remains `scrapeyy-session` for interoperability.

Plaintext exports contain `format: "scrapeyy-session"`, `version: 1`, `createdAt`, browser/locale/timezone metadata, selected HTTPS origins, cookies, per-origin local/session storage and capture warnings. Cookie conversion retains domain versus host-only scope, path, expiry, Secure, HttpOnly and SameSite. This implementation rejects actual partitioned and first-party-isolated cookies. Missing account storage stays empty; storage from another origin is never transplanted.

Encrypted exports use `format: "scrapeyy-session-encrypted"`, `version: 1`, PBKDF2-SHA256 with 600,000 iterations and a fresh 16-byte salt, plus AES-256-GCM with a fresh 12-byte IV, 128-bit tag and authenticated context `scrapeyy-session-encrypted:1`. Ciphertext includes the tag and is base64 encoded. Passphrases are exact UTF-8 bytes without trimming or normalization. The decoder bounds file size and KDF work before decrypting.

The synthetic golden fixtures under `test/fixtures/scrapeyy/` were produced by the extension encoder, so they independently check receiver compatibility. Their public test PIN is `1234`; they contain invented data only.

The Lenovo adapter currently allows these exact selected origins:

```text
https://account.lenovo.com
https://openapi.lenovo.com
https://www.lenovo.com
https://passport.lenovo.com
https://bpsso.lenovo.com
```

Only account, Passport and business-SSO storage is restored. Storefront/API-origin storage is ignored. Related origins may contribute applicable cookies even without open tabs; storage requires open permitted tabs in the same source profile/container.

The imported bundle cannot establish account identity. Configuration supplies the expected identity, import writes only a locally encrypted candidate, and full isolated collection verifies the account before promotion. `accountStorageCaptured` and `renewalCookiesComplete` describe capture completeness, not authentication success.

VM storage uses AES-256-GCM and an RSA-OAEP-SHA256 wrapped random data key with an RSA key of at least 3072 bits. Sessions and observations have distinct authenticated contexts. Source-side MCP capture emits the same session context as the local importer. Private files require owner-only permissions and remain outside the checkout.
