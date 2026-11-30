"""Bounded periodic collection using the existing isolated browser and renewal flow."""
import argparse
import datetime as dt
import fcntl
import importlib.util
import json
import os
import pathlib
import signal
import stat
import time

ROOT = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('renewal_host', ROOT / 'run-renewal-test.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
UTC = dt.timezone.utc


def run_refresh(private, interval, maximum_minutes, *, now=lambda: dt.datetime.now(UTC),
                monotonic=time.monotonic, sleep=time.sleep):
    initial = host.read_health(private)
    expiry = initial['clocks'].get('limitingExpiryAt')
    if not expiry:
        raise ValueError('unknown_authentication_deadline')
    expiry = host.timestamp(expiry)
    started = now()
    if expiry <= started:
        raise ValueError('fresh_session_required')
    # Keep this run finite even if the website issues newer cookies.
    stop_at = min(expiry, started + dt.timedelta(minutes=maximum_minutes))
    deadline = monotonic() + (stop_at - started).total_seconds()
    expected = initial['stateDigest']
    report = {'schema': 1, 'stage': 'starting', 'startedAt': started.isoformat(),
              'stopAt': stop_at.isoformat(), 'intervalSeconds': interval, 'successfulRuns': 0,
              'renewalCookiesComplete': initial['clocks']['complete'],
              'fullRenewalObserved': False}
    destination = private / 'data/refresh-last.json'

    def remaining():
        return min(deadline - monotonic(), (stop_at - now()).total_seconds())

    def save():
        host.private_report(destination, report)

    def check_state():
        if host.read_health(private)['stateDigest'] != expected:
            raise ValueError('session_changed_during_refresh')

    save()
    exit_code = 0
    try:
        while remaining() > 0:
            check_state()
            report.update(stage='collecting', nextRunAt=None)
            save()
            result = host.run_once(private, 'collect', remaining())
            current = host.read_health(private)
            if current.get('runId') != result.get('runId'):
                raise ValueError('session_changed_during_refresh')
            expected = current['stateDigest']
            report.update(successfulRuns=report['successfulRuns'] + 1,
                          lastRunId=result['runId'], lastSuccessAt=now().isoformat(),
                          lastRenewalStatus=result['renewal']['status'],
                          fullRenewalObserved=report['fullRenewalObserved'] or result['renewal']['status'] == 'full')
            report.update(stage='waiting', nextRunAt=(now() + dt.timedelta(seconds=min(interval, max(0, remaining())))).isoformat())
            save()
            wake = monotonic() + interval
            while remaining() > 0 and monotonic() < wake:
                sleep(min(15, wake - monotonic(), remaining()))
                check_state()
        report.update(stage='stopped', reason='known_expiry_reached' if stop_at == expiry else 'duration_limit')
    except KeyboardInterrupt:
        report.update(stage='stopped', reason='cancelled')
        exit_code = 130
    except Exception as error:
        allowed = {'collector_failed', 'session_changed_during_refresh', 'session_health_mismatch', 'session_health_missing'}
        reason = str(error) if str(error) in allowed else 'refresh_failed'
        if remaining() <= 0:
            reason = 'known_expiry_reached' if stop_at == expiry else 'duration_limit'
        report.update(stage='stopped', reason=reason)
        exit_code = 1
    save()
    print(json.dumps(report), flush=True)
    return exit_code


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--private-dir', type=pathlib.Path, required=True)
    parser.add_argument('--interval-seconds', type=int, default=300)
    parser.add_argument('--max-minutes', type=int, default=180)
    args = parser.parse_args()
    private = pathlib.Path(os.path.abspath(args.private_dir))
    if not 60 <= args.interval_seconds <= 3600 or not 1 <= args.max_minutes <= 360:
        raise ValueError('invalid_refresh_configuration')
    if os.getuid() == 0 or private == ROOT or ROOT in private.parents or any(p.is_symlink() for p in [private, *private.parents]):
        raise ValueError('unsafe_private_directory')
    for directory in [private, private / 'state', private / 'data']:
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('unsafe_private_directory')
    descriptor = os.open(private / '.refresh.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, 'w') as lock:
        info = os.fstat(lock.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('unsafe_private_directory')
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError('refresh_already_running') from None
        return run_refresh(private, args.interval_seconds, args.max_minutes)


def interrupted(_signum, _frame):
    raise KeyboardInterrupt()


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGHUP, interrupted)
    try:
        raise SystemExit(main())
    except (Exception, KeyboardInterrupt) as error:
        allowed = {'invalid_refresh_configuration', 'unsafe_private_directory', 'refresh_already_running',
                   'unknown_authentication_deadline', 'fresh_session_required', 'session_health_mismatch', 'session_health_missing'}
        print(json.dumps({'outcome': 'not_started', 'reason': str(error) if str(error) in allowed else 'refresh_configuration_failed'}))
        raise SystemExit(1)
