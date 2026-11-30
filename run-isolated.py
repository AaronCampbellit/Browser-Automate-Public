"""One deterministic, bounded collection in a sandboxed network-none container."""
import argparse
import fcntl
import json
import os
import pathlib
import signal
import subprocess
import sys
import time
import uuid
import re
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent
IMAGE = 'mcr.microsoft.com/playwright:v1.64.1-noble@sha256:7852dc5a7d72f5fe458a597d690f6c42fbc8e9e26ddfa95f8e6ef552558d9bbf'


def egress_target(site, config):
    target = config if site == 'infocyte' else config.get('target')
    if site == 'infocyte' or isinstance(target, dict) and target.get('provider') == 'infocyte':
        origin = target.get('origin', '')
        parsed = urllib.parse.urlparse(origin)
        host = parsed.hostname or ''
        if origin != 'https://' + host or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,62}\.infocyte\.com', host):
            raise ValueError('configuration_invalid')
        return [host]
    return []


def safe_directory(path):
    if not path.exists():
        path.mkdir(mode=0o700)
    info = path.lstat()
    if not path.is_dir() or path.is_symlink() or info.st_mode & 0o077 or info.st_uid != os.getuid():
        raise ValueError('unsafe_private_directory')


def open_runtime_lock(parent, runtime_id):
    # A host lock outlives a lost DB lease. A replacement cannot overlap a still
    # running launcher; the stable Docker name also prevents orphan overlap.
    path = parent / ('.runtime-' + runtime_id.hex + '.lock')
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    info = os.fstat(descriptor)
    if info.st_mode & 0o077 or info.st_uid != os.getuid() or info.st_nlink != 1:
        os.close(descriptor)
        raise ValueError('unsafe_private_directory')
    handle = os.fdopen(descriptor, 'w')
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        handle.close()
        raise ValueError('collection_already_running')
    return handle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--private-dir', required=True, type=pathlib.Path)
    parser.add_argument('--site', choices=('lenovo', 'threatlocker', 'rocketcyber', 'infocyte', 'autodesk', 'bluebeam', 'kaseyaone'), default='lenovo')
    parser.add_argument('--mode', choices=('collect', 'renew', 'verify-session', 'recover', 'act', 'native-act', 'action-preflight', 'search', 'quote-read'), default='collect')
    parser.add_argument('--run-id', type=uuid.UUID, help='Orchestrator-owned job ID for crash cleanup')
    parser.add_argument('--runtime-id', type=uuid.UUID, help='Orchestrator account lock and container identity')
    parser.add_argument('--linked-runtime-id', type=uuid.UUID, help='Target product lock during KaseyaOne recovery')
    args = parser.parse_args()
    if args.mode in ('search', 'quote-read', 'native-act') and args.site != 'lenovo':
        raise ValueError('unsupported_workflow')
    if (args.mode == 'act' and args.site not in ('bluebeam', 'autodesk')) or (args.mode == 'action-preflight' and args.site not in ('autodesk', 'lenovo')):
        raise ValueError('unsupported_workflow')
    if args.site not in ('lenovo', 'autodesk', 'bluebeam') and args.mode == 'renew':
        raise ValueError('unsupported_workflow')
    if (args.mode == 'recover') != bool(args.linked_runtime_id) or (args.mode == 'recover' and (args.site != 'kaseyaone' or not args.runtime_id or args.runtime_id == args.linked_runtime_id)):
        raise ValueError('unsupported_workflow')
    private = pathlib.Path(os.path.abspath(args.private_dir))
    # Refuse symbolic ancestors before resolving or mounting private state.
    if os.getuid() == 0 or private == ROOT or ROOT in private.parents or any(p.is_symlink() for p in [private, *private.parents]):
        raise ValueError('unsafe_private_directory')
    safe_directory(private)
    credentials, state, data, egress = [private / name for name in ('credentials', 'state', 'data', 'egress')]
    for path in (credentials, state, data, egress):
        safe_directory(path)
    if not (ROOT / 'node_modules' / 'playwright' / 'package.json').is_file():
        raise ValueError('dependencies_missing_run_npm_ci')
    descriptor = os.open(private / '.collection.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    lock = os.fdopen(descriptor, 'w')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise ValueError('collection_already_running')
    runtime_lock = None
    linked_lock = None
    if args.runtime_id:
        if not args.run_id:
            raise ValueError('unsafe_private_directory')
        safe_directory(private.parent)
        runtime_lock = open_runtime_lock(private.parent, args.runtime_id)
        if args.linked_runtime_id:
            linked_lock = open_runtime_lock(private.parent, args.linked_runtime_id)
    name = 'rba-' + args.site + '-job-' + args.run_id.hex if args.run_id else 'rba-' + args.site + '-collector-' + uuid.uuid4().hex[:12]
    if args.runtime_id:
        name = 'rba-' + args.site + '-runtime-' + args.runtime_id.hex
    proxy = None
    container = None
    socket = egress / 'proxy.sock'
    proxy_ready = False
    try:
        target_args = []
        if args.site in ('infocyte', 'kaseyaone'):
            path = credentials / 'config.json'
            descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
            with os.fdopen(descriptor) as file:
                info = os.fstat(file.fileno())
                if info.st_mode & 0o077 or info.st_uid != os.getuid() or info.st_size > 65536:
                    raise ValueError('configuration_invalid')
                config = json.load(file)
            target_args = egress_target(args.site, config)
        # The short relative socket name avoids Linux's Unix-socket path limit.
        proxy = subprocess.Popen([sys.executable, '-u', str(ROOT / 'egress-proxy.py'), 'proxy.sock', 'lenovo-native-action' if args.mode == 'native-act' else args.site + '-auth' if args.site in ('autodesk', 'bluebeam') and args.mode == 'renew' else args.site + '-action' if args.mode in ('act', 'action-preflight') and args.site != 'lenovo' else args.site, *target_args],
                                 cwd=egress, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        for _ in range(100):
            if proxy.poll() is not None:
                raise ValueError('egress_unavailable')
            if socket.exists():
                proxy_ready = True
                break
            time.sleep(.05)
        if not proxy_ready:
            raise ValueError('egress_unavailable')
        # Consume only the proxy's fixed ready line; never expose request data.
        proxy.stdout.readline()
        command = ['docker', 'run', '--rm', '--init', '--name', name,
                   '--network', 'none', '--user', f'{os.getuid()}:{os.getgid()}',
                   '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
                   '--security-opt', 'seccomp=' + str(ROOT / 'seccomp-profile.json'),
                   '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m,mode=1777',
                   '--shm-size', '512m', '--pids-limit', '256', '--memory', '2g', '--cpus', '2',
                   '--env', 'XDG_CONFIG_HOME=/tmp/pw-config', '--env', 'XDG_CACHE_HOME=/tmp/pw-cache',
                   '--mount', f'type=bind,src={ROOT},dst=/runner,readonly',
                   '--mount', f'type=bind,src={credentials},dst=/credentials,readonly',
                   '--mount', f'type=bind,src={state},dst=/state',
                   '--mount', f'type=bind,src={data},dst=/data',
                   '--mount', f'type=bind,src={egress},dst=/egress,readonly',
                   '--workdir', '/runner', IMAGE, 'xvfb-run', '-a', 'node', 'src/adapters/' + args.site + '-action-cli.ts' if args.mode in ('act', 'native-act', 'action-preflight') else 'src/adapters/lenovo-search-cli.ts' if args.mode == 'search' else 'src/adapters/lenovo-assisted-cli.ts' if args.mode == 'quote-read' else 'src/cli.ts' if args.site == 'lenovo' else 'src/adapters/' + args.site + '-auth-cli.ts' if args.site in ('autodesk', 'bluebeam') and args.mode == 'renew' else 'src/adapters/' + args.site + '-cli.ts', args.mode]
        if args.run_id:
            command[2:2] = ['--label', 'rba.job-id=' + str(args.run_id)]
        container = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        try:
            stdout, _ = container.communicate(timeout=660)
        except subprocess.TimeoutExpired:
            raise ValueError('runner_deadline_exceeded')
        summaries = []
        for line in stdout.splitlines():
            try:
                value = json.loads(line)
                if isinstance(value, dict) and value.get('outcome') in ('success', 'failed'):
                    summaries.append(value)
            except ValueError:
                pass
        for value in summaries:
            print(json.dumps(value), flush=True)
        if not summaries:
            print(json.dumps({'outcome': 'failed', 'code': 'runner_unavailable'}), flush=True)
        return container.returncode or (0 if summaries else 1)
    finally:
        subprocess.run(['docker', 'rm', '-f', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if container and container.poll() is None:
            container.terminate()
            try:
                container.wait(timeout=10)
            except subprocess.TimeoutExpired:
                container.kill()
        if proxy:
            proxy.terminate()
            try:
                proxy.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proxy.kill()
                proxy.wait()
        if proxy_ready:
            socket.unlink(missing_ok=True)
        lock.close()
        if runtime_lock:
            runtime_lock.close()
        if linked_lock:
            linked_lock.close()


def interrupted(_signum, _frame):
    raise KeyboardInterrupt()


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGHUP, interrupted)
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print(json.dumps({'outcome': 'failed', 'code': 'collection_cancelled'}))
        raise SystemExit(130)
    except ValueError as error:
        allowed = {'unsafe_private_directory', 'dependencies_missing_run_npm_ci',
                   'collection_already_running', 'egress_unavailable', 'runner_deadline_exceeded', 'unsupported_workflow'}
        code = str(error) if str(error) in allowed else 'runner_setup_error'
        print(json.dumps({'outcome': 'failed', 'code': code}))
        raise SystemExit(1)
    except Exception:
        # No provider, command, OS exception or private path in operational logs.
        print(json.dumps({'outcome': 'failed', 'code': 'runner_setup_error'}))
        raise SystemExit(1)
