"""Regression checks for the standalone checkout's private-state boundary."""
import json
import os
import pathlib
import subprocess
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]


@unittest.skipIf(os.getuid() == 0, 'requires a non-root operator')
class CheckoutBoundaryTest(unittest.TestCase):
    def test_wrappers_reject_checkout_state_before_creating_files(self):
        commands = {
            'run-isolated.py': 'unsafe_private_directory',
            'provision-session.py': 'unsafe_private_directory',
            'import-scrapeyy.py': 'unsafe_private_path',
            'run-renewal-test.py': 'invalid_test_configuration',
            'run-refresh.py': 'unsafe_private_directory',
        }
        candidate = ROOT / 'test' / 'must-not-create-private-state'
        self.assertFalse(candidate.exists())
        for command, code in commands.items():
            for private in [ROOT, candidate, ROOT.parent / 'unused' / '..' / ROOT.name / candidate.relative_to(ROOT)]:
                with self.subTest(command=command, private=private):
                    args = [sys.executable, str(ROOT / command), '--private-dir', str(private)]
                    if command == 'import-scrapeyy.py':
                        args += ['--input', str(ROOT / 'test/fixtures/scrapeyy/plaintext.json')]
                    result = subprocess.run(args, capture_output=True, text=True, timeout=10)
                    self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                    field = 'reason' if command in ['run-renewal-test.py', 'run-refresh.py'] else 'code'
                    self.assertEqual(json.loads(result.stdout)[field], code)
                    self.assertEqual(result.stderr, '')
                    self.assertFalse(candidate.exists())
