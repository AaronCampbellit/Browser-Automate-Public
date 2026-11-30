# Session uploads

Scrapeyy can discover many related domains automatically. Upload the normal plaintext export without manually removing those domains. Runtime and Session Manager uploads select the supported cookies and storage for the chosen provider before running its existing session validator. This applies to Lenovo, ThreatLocker, RocketCyber, Datto EDR, Autodesk, Bluebeam and the shared KaseyaOne connection. The standalone Lenovo file importer uses the same projection after decoding plaintext or PIN-encrypted exports.

The export still needs the provider's actual sign-in data. Filtering does not add missing domains, recreate missing cookies, renew expired state or establish account access. For Autodesk and Bluebeam, include their documented identity-provider origins when capturing so native bootstrap can succeed. Uploaded state stays a candidate until the full configured account verifier passes; uploads do not enable schedules automatically.

## Selection and limits

`src/scrapeyy-scope.ts` selects exact declared origins and cookie hosts, with explicitly allowed parent-domain cookies. It preserves retained cookie values, host-only/domain semantics, paths, flags and original deadlines. Unrelated captured state and export metadata are discarded before encrypted candidate storage. No source metadata controls browser requests, account configuration or destination selection.

The shared intake allows up to 512 listed origins, 512 storage rows and 5,000 captured cookies within the existing 10 MiB limit. Adapter limits still apply to the retained state. Missing required state, malformed retained credentials, duplicate retained records and unsupported retained partitioned/IndexedDB state still fail validation. Normalized adapter capsules retain strict validation; broad-capture filtering applies only to Scrapeyy exports.

Datto EDR retains only the independently configured tenant origin and its host cookies. Parent-domain, sibling-tenant and KaseyaOne credentials are discarded. An uploaded EDR candidate has no trusted principal ID yet. The isolated verifier checks the token against `/api/users/me`, requires the configured enabled user, pins that ID across both complete inventory passes and saves a resolved product capsule. Pending identities cannot publish or enter ordinary collection.

## Future adapters

Every production registration in `src/adapters/catalog.ts` declares an `uploadScope` that resolves from trusted configuration. Both runtime import endpoints and attended product capture call `validateCandidate`, which applies that scope before the adapter validator. `null` is reserved for adapters without Scrapeyy support (currently the synthetic test adapter). Adding a new provider requires its strict converter, independent account verifier and explicit scope; automatic discovery never grants new provider access.

Shared KaseyaOne uses the same projection inside its transactional upload/capture path. Its token ownership and retired-token checks remain in force. The common tests enumerate all catalog entries so a future production adapter cannot omit this registration unnoticed.

## Verification

Run `npm run check`, private-settings `RBA_BROWSER_TESTS=1 npm run test:backend`, and `npm run test:infocyte:browser`. The tests exercise broad captures for every provider, encrypted staging and idempotency through both HTTP upload routes, discarded secrets, malformed retained state, original cookie attributes, exact tenant boundaries, unresolved-identity publication rejection and EDR identity changes during the full browser verifier. Real session files remain outside Git and must not be copied into fixtures.
