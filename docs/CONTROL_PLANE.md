# Control-plane setup

## Deployment

Start on a Linux host with Docker Engine, Compose, Python 3, and a non-root operator with Docker access. The Compose helper uses fixed Docker resource names and ports. Use a separate host for a second installation. The database stores session metadata and settings, and the worker launches isolated browser jobs.

Prepare the pinned PostgreSQL and Playwright images referenced by `scripts/setup-control-plane.py` and `run-isolated.py`. From the repository root, bootstrap a new installation with the default loopback origin.

```sh
python3 scripts/deploy-docker.py \
  --private-dir "$HOME/.local/share/browser-automate/control-plane"
```

The helper installs the locked application dependencies, runs the checks, initializes PostgreSQL, applies migrations, and starts the API and worker. Open **http://127.0.0.1:8787** on the host. Setup writes the administrator login token to `login-token` in the private directory. Read it locally when signing in. Settings, database credentials, keys and session files belong outside the checkout.

For access from another computer, keep the backend listener on loopback and configure the exact HTTPS origin and a trusted TLS reverse proxy. The optional `--lan-address` demo mode sends login credentials and session cookies in cleartext. Use disposable credentials on an isolated demo network if you enable it. [HTTPS configuration](NETWORK_ACCESS.md)

## Connect a runtime

1. Choose the product and supply account identifiers confirmed independently with the provider.
2. Sign in to the intended provider in the approved browser and complete its authentication prompts. In **Session Manager → Recovery**, upload a supported export or choose attended capture where available.
3. Verify the candidate. Review the account and accepted collection before enabling scheduled collection or session upkeep. Each has its own schedule.

A failed check preserves the last accepted result. The dashboard shows its timestamp and any pending recovery. [Session Manager](SESSION_MANAGER.md) · [Supported uploads](SESSION_UPLOADS.md)

## Service status

```sh
docker compose \
  --env-file "$HOME/.local/share/browser-automate/deployment.env" \
  -f compose.control-plane.yml ps
```

Before an upgrade, drain active jobs and back up the database, private settings, keys, and encrypted blob store together. The setup helper requires a new or stopped deployment.
