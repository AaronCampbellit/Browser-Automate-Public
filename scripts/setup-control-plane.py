"""Provision a loopback-only control plane without placing secrets in the checkout."""
import argparse
import hashlib
import json
import os
import pathlib
import secrets
import shutil
import subprocess
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
IMAGE = 'postgres:17-alpine@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24'


def run(args, **kwargs):
    return subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kwargs)


def private(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if path.is_symlink() or info.st_mode & 0o077 or info.st_uid != os.getuid():
        raise ValueError('unsafe_directory')


def write(path, value):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'w') as file:
        file.write(value)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--private-dir', type=pathlib.Path, required=True)
    parser.add_argument('--lenovo-private', type=pathlib.Path)
    parser.add_argument('--install-services', action='store_true')
    args = parser.parse_args()
    base = args.private_dir.absolute()
    if os.getuid() == 0 or base == ROOT or ROOT in base.parents:
        raise ValueError('private_directory_required')
    for parent in (base, *base.parents):
        if parent.is_symlink():
            raise ValueError('unsafe_directory')
    if args.lenovo_private:
        active = subprocess.run(['systemctl', '--user', 'is-active', '--quiet', 'browser-automate-lenovo-refresh.service']).returncode == 0
        if active:
            raise ValueError('stop_existing_writer_before_cutover')
    private(base)
    for name in ('blobs', 'work', 'keys'):
        private(base / name)
    settings_file = base / 'settings.json'
    if not settings_file.exists():
        token = secrets.token_hex(32)
        password = secrets.token_hex(32)
        write(base / 'login-token', token + '\n')
        write(base / 'postgres.env', f'POSTGRES_USER=rba\nPOSTGRES_DB=rba\nPOSTGRES_PASSWORD={password}\n')
        key = base / 'keys' / 'store.pem'
        run(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:3072', '-out', str(key)])
        key.chmod(0o600)
        value = {'databaseUrl': f'postgresql://rba:{password}@127.0.0.1:15433/rba',
                 'blobDir': str(base / 'blobs'), 'workDir': str(base / 'work'), 'keyFile': str(key), 'keyId': 'local-2026-01',
                 'port': 8787, 'origin': 'http://127.0.0.1:8787', 'allowSynthetic': False,
                 'users': [{'id': 'local-admin', 'role': 'admin', 'tenant': 'default', 'runtimes': '*',
                            'tokenHash': hashlib.sha256(token.encode()).hexdigest()}]}
        write(settings_file, json.dumps(value, indent=2))
    exists = subprocess.run(['docker', 'container', 'inspect', 'browser-automate-control-postgres'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    if not exists:
        run(['docker', 'run', '-d', '--name', 'browser-automate-control-postgres', '--restart', 'unless-stopped',
             '--label', 'app=browser-automate', '--env-file', str(base / 'postgres.env'),
             '--publish', '127.0.0.1:15433:5432', '--mount', 'type=volume,src=browser-automate-control-postgres,dst=/var/lib/postgresql/data',
             '--memory', '512m', '--cpus', '1', '--pids-limit', '128', IMAGE])
    else:
        run(['docker', 'start', 'browser-automate-control-postgres'])
    for attempt in range(30):
        ready = subprocess.run(['docker', 'exec', 'browser-automate-control-postgres', 'pg_isready', '-U', 'rba', '-d', 'rba'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
        if ready:
            break
        time.sleep(1)
    else:
        raise ValueError('database_not_ready')
    env = {**os.environ, 'RBA_SETTINGS': str(settings_file)}
    admin = [shutil.which('node'), str(ROOT / 'src/orchestrator/admin.ts')]
    if args.lenovo_private:
        admin += ['--lenovo-private', str(args.lenovo_private)]
    run(admin, cwd=ROOT, env=env)
    if args.install_services:
        services = pathlib.Path.home() / '.config/systemd/user'
        services.mkdir(parents=True, exist_ok=True)
        for name, script in [('api', 'src/api/server.ts'), ('worker', 'src/orchestrator/worker.ts')]:
            # Quote paths for systemd, not the shell. This deployment uses local paths without line breaks.
            def quote(value):
                return '"' + str(value).replace('\\', '\\\\').replace('"', '\\"').replace('%', '%%') + '"'
            if any(c in str(base) + str(ROOT) for c in '\n\r'):
                raise ValueError('invalid_path')
            restrict = '\nInaccessiblePaths=/var/run/docker.sock /run/docker.sock' if name == 'api' else ''
            content = f'''[Unit]
Description=Browser Automate {name}
After=network.target

[Service]
Type=simple
WorkingDirectory={str(ROOT).replace("%", "%%")}
Environment={quote('RBA_SETTINGS=' + str(settings_file))}
ExecStart={quote(shutil.which('node'))} {quote(ROOT / script)}
Restart=on-failure
RestartSec=5
TimeoutStopSec=45
KillMode=control-group
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths={quote(base)}{restrict}

[Install]
WantedBy=default.target
'''
            target = services / f'browser-automate-control-{name}.service'
            target.write_text(content)
        run(['systemctl', '--user', 'daemon-reload'])
        run(['systemctl', '--user', 'enable', '--now', 'browser-automate-control-api.service', 'browser-automate-control-worker.service'])
    print('Control plane ready at http://127.0.0.1:8787')
    print(f'Private login token: {base / "login-token"}')
    print('New main runtimes start paused; renewal requires qualification.')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('setup_failed: check private paths, database availability and existing writer status')
        raise SystemExit(1)
