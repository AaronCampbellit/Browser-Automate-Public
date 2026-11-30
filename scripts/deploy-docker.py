"""Bootstrap a stopped/new control plane and run its API/worker through Docker."""
import argparse
import json
import ipaddress
import os
import pathlib
import shutil
import subprocess
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent.parent
IMAGE = 'browser-automate-control-plane:node24.21.0'


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def private(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if path.is_symlink() or info.st_mode & 0o077 or info.st_uid != os.getuid():
        raise ValueError('unsafe_private_directory')


def write_private(path, text):
    temporary = path.with_name(path.name + '.new')
    with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'w') as file:
        file.write(text)
    temporary.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--private-dir', required=True, type=pathlib.Path)
    parser.add_argument('--origin', default='http://127.0.0.1:8787')
    parser.add_argument('--lan-address', help='Serve the HTTP demo on this private IPv4 address')
    args = parser.parse_args()
    base = args.private_dir.absolute()
    if os.getuid() == 0 or base == ROOT or ROOT in base.parents:
        raise ValueError('private_directory_required')
    if any(p.is_symlink() for p in [base, *base.parents]):
        raise ValueError('unsafe_private_directory')
    parsed = urllib.parse.urlsplit(args.origin)
    if parsed.username or parsed.password or not parsed.hostname or parsed.path or parsed.query or parsed.fragment or '*' in args.origin:
        raise ValueError('invalid_origin')
    if not args.lan_address and parsed.scheme != 'https' and args.origin not in ('http://127.0.0.1:8787', 'http://localhost:8787'):
        raise ValueError('https_origin_required')
    if args.lan_address:
        address = ipaddress.ip_address(args.lan_address)
        networks = ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8')
        if address.version != 4 or not any(address in ipaddress.ip_network(n) for n in networks) or parsed.scheme != 'http' or parsed.hostname != args.lan_address:
            raise ValueError('private_demo_address_required')
    docker = pathlib.Path(shutil.which('docker')).resolve()
    socket = pathlib.Path('/var/run/docker.sock')
    running = subprocess.check_output(['docker', 'ps', '--filter', 'label=com.docker.compose.project=browser-automate', '--format', '{{.Names}}'], text=True).strip()
    if running:
        raise ValueError('stop_this_projects_services_before_bootstrap_or_migration')
    run(['docker', 'compose', 'version'], stdout=subprocess.DEVNULL)
    run(['docker', 'build', '--pull=false', '-t', IMAGE, '-f', str(ROOT / 'Dockerfile.control-plane'), str(ROOT)])
    private(base.parent)
    private(base)
    for name in ('blobs', 'work', 'keys'):
        private(base / name)
    container = [
        'docker', 'run', '--rm', '--pull=never', '--init', '--network', 'host',
        '--user', f'{os.getuid()}:{os.getgid()}', '--group-add', str(socket.stat().st_gid),
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--memory', '1g', '--cpus', '2', '--pids-limit', '256',
        '--mount', f'type=bind,src={ROOT},dst={ROOT}',
        '--mount', f'type=bind,src={base},dst={base}',
        '--mount', 'type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',
        '--mount', f'type=bind,src={docker},dst=/usr/local/bin/docker,readonly',
        '--workdir', str(ROOT), IMAGE,
    ]
    run(container + ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', '/tmp/browser-automate-npm-cache'])
    run(container + ['npm', 'run', 'check'])
    run(container + ['python3', 'scripts/setup-control-plane.py', '--private-dir', str(base)])
    settings_path = base / 'settings.json'
    settings = json.loads(settings_path.read_text())
    settings['origin'] = args.origin
    if args.lan_address:
        settings['port'] = parsed.port or 80
        settings['demoHttp'] = {'bindAddress': args.lan_address}
    write_private(settings_path, json.dumps(settings, indent=2) + '\n')
    values = {
        'BA_CHECKOUT': str(ROOT), 'BA_PRIVATE_DIR': str(base),
        'BA_UID': str(os.getuid()), 'BA_GID': str(os.getgid()),
        'BA_DOCKER_GID': str(socket.stat().st_gid), 'BA_DOCKER_CLI': str(docker),
    }
    if any(any(c in value for c in "\n\r'$") for value in values.values()):
        raise ValueError('unsupported_deployment_path')
    env_file = base.parent / 'deployment.env'
    write_private(env_file, ''.join(f"{name}='{value}'\n" for name, value in values.items()))
    command = ['docker', 'compose', '--project-name', 'browser-automate', '--env-file', str(env_file), '-f', str(ROOT / 'compose.control-plane.yml')]
    run(command + ['config', '--quiet'])
    run(command + ['up', '-d', '--wait', '--wait-timeout', '90'])
    print('docker_control_plane_ready: provider runtimes require fresh configuration and verification')
    print(f'Private login token file: {base / "login-token"}')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('docker_deployment_failed: inspect this projects fixed service status/logs; no credentials are printed')
        raise SystemExit(1)
