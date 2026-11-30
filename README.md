# Browser Automate

Browser Automate runs scheduled collections using an operator-approved browser session. An isolated browser verifies the configured account and checks that the collected records are complete before it replaces a saved result. Operators can inspect results in the dashboard, download JSON, or subscribe to signed webhook events.

## Supported products

| Product | Collection |
| --- | --- |
| Lenovo Pro US | Orders, line items, shipments, and tracking. The Actions tab also supports device search and assisted quote preparation. |
| ThreatLocker | Organization-scoped device inventory and device search |
| RocketCyber | Device inventory within a configured account hierarchy |
| Datto EDR | Organization and device inventory for a configured Infocyte tenant |
| Autodesk Admin | Team users, assignments, and license pools |
| Bluebeam Admin | Users, subscriptions, assignments, seats, and renewal records |

KaseyaOne can provide a shared sign-in connection for RocketCyber and Datto EDR. Each product verifies its own account before accepting a recovered session.

## Getting started

The control plane runs on Linux and opens on loopback by default. Setup creates a private directory for keys, settings, and encrypted data. Supply the account configuration for your own installation, sign in with the provider, and verify the session before enabling a schedule. [Control-plane setup](docs/CONTROL_PLANE.md) · [Network access](docs/NETWORK_ACCESS.md)

## Operator guides

- [Session Manager](docs/SESSION_MANAGER.md), [session uploads](docs/SESSION_UPLOADS.md), and [portable session format](docs/SESSION_FORMAT.md)
- [Lenovo standalone collector](docs/OPERATIONS.md), [device search](docs/LENOVO_DEVICE_SEARCH.md), and [assisted quotes](docs/LENOVO_ASSISTED_QUOTES.md)
- [RocketCyber](docs/ROCKETCYBER_COLLECTOR.md), [Datto EDR](docs/INFOCYTE_COLLECTOR.md), and [KaseyaOne connections](docs/KASEYAONE_CONNECTIONS.md)
- [Autodesk Admin](docs/AUTODESK_COLLECTOR.md) and [Bluebeam Admin](docs/BLUEBEAM_COLLECTOR.md)
- [Runtime actions and confirmations](docs/RUNTIME_ACTIONS.md) and [collection exports, API credentials, and webhooks](docs/COLLECTION_INTEGRATIONS.md)

## Development

Use Node 24 at the version in `.node-version`, npm, and Python 3. From the repository root, run the following commands to typecheck and run the unit and host tests.

```sh
npm ci
npm run check
```

The backend suite creates a disposable PostgreSQL database using the connection in `RBA_SETTINGS`. The provider browser fixtures use the pinned Playwright container. Use invented sessions and account data for tests.
