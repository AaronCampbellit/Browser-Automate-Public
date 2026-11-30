import contextlib
import copy
import datetime as dt
import importlib.util
import io
import pathlib
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('refresh_host', pathlib.Path(__file__).resolve().parents[1] / 'run-refresh.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class RefreshTest(unittest.TestCase):
    def exercise(self, *, expiry_seconds=500, maximum_minutes=10, mutate=False, failure=False):
        start = dt.datetime(2026, 10, 22, 15, tzinfo=dt.timezone.utc)
        elapsed = [0]
        health = {'schema': 1, 'stateDigest': 'initial', 'runId': 'initial',
                  'clocks': {'complete': False, 'limitingExpiryAt': (start + dt.timedelta(seconds=expiry_seconds)).isoformat()}}
        calls, reports = [], []

        def run(private, mode, remaining):
            calls.append((mode, elapsed[0], remaining))
            if failure:
                raise ValueError('collector_failed')
            health.update(stateDigest=str(len(calls)), runId=str(len(calls)))
            # Even renewed cookies must not remove the initial bounded deadline.
            health['clocks']['limitingExpiryAt'] = (start + dt.timedelta(hours=24)).isoformat()
            return {'runId': health['runId'], 'renewal': {'status': 'unknown'}}

        def sleep(seconds):
            elapsed[0] += seconds
            if mutate:
                health['stateDigest'] = 'external-change'

        with patch.object(module.host, 'read_health', side_effect=lambda p: copy.deepcopy(health)), \
             patch.object(module.host, 'run_once', side_effect=run), \
             patch.object(module.host, 'private_report', side_effect=lambda p, v: reports.append(copy.deepcopy(v))), \
             contextlib.redirect_stdout(io.StringIO()):
            result = module.run_refresh(pathlib.Path('/synthetic'), 300, maximum_minutes,
                                        now=lambda: start + dt.timedelta(seconds=elapsed[0]),
                                        monotonic=lambda: elapsed[0], sleep=sleep)
        return result, calls, reports

    def test_partial_session_refresh_is_finite_and_never_claims_renewal(self):
        result, calls, reports = self.exercise()
        self.assertEqual(result, 0)
        self.assertEqual([c[1] for c in calls], [0, 300])
        self.assertEqual(reports[-1]['reason'], 'known_expiry_reached')
        self.assertFalse(reports[-1]['fullRenewalObserved'])
        self.assertFalse(reports[-1]['renewalCookiesComplete'])
        self.assertEqual(reports[-1]['successfulRuns'], 2)

    def test_duration_limit_stops_even_when_session_outlives_it(self):
        result, calls, reports = self.exercise(expiry_seconds=3600, maximum_minutes=1)
        self.assertEqual(result, 0)
        self.assertEqual(len(calls), 1)
        self.assertEqual(reports[-1]['reason'], 'duration_limit')

    def test_external_session_replacement_stops_before_another_request(self):
        result, calls, reports = self.exercise(mutate=True)
        self.assertEqual(result, 1)
        self.assertEqual(len(calls), 1)
        self.assertEqual(reports[-1]['reason'], 'session_changed_during_refresh')

    def test_collection_failure_is_not_retried_forever(self):
        result, calls, reports = self.exercise(failure=True)
        self.assertEqual(result, 1)
        self.assertEqual(len(calls), 1)
        self.assertEqual(reports[-1]['successfulRuns'], 0)
        self.assertEqual(reports[-1]['reason'], 'collector_failed')

    def test_expired_state_is_rejected_before_a_request(self):
        with self.assertRaisesRegex(ValueError, 'fresh_session_required'):
            self.exercise(expiry_seconds=-1)

    def test_unknown_deadline_never_launches_collection(self):
        with patch.object(module.host, 'read_health', return_value={'clocks': {}}), \
             patch.object(module.host, 'run_once') as run:
            with self.assertRaisesRegex(ValueError, 'unknown_authentication_deadline'):
                module.run_refresh(pathlib.Path('/synthetic'), 300, 180)
            run.assert_not_called()
