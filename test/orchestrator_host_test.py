import importlib.util
import os
import pathlib
import tempfile
import unittest
import uuid
import json
import socket
import subprocess
import sys

spec = importlib.util.spec_from_file_location('isolated', pathlib.Path(__file__).resolve().parents[1] / 'run-isolated.py')
isolated = importlib.util.module_from_spec(spec)
spec.loader.exec_module(isolated)


class RuntimeLockTest(unittest.TestCase):
    def test_lenovo_mutation_runner_is_disabled_before_launch(self):
        result = subprocess.run([sys.executable, str(pathlib.Path(__file__).resolve().parents[1] / 'run-isolated.py'), '--site', 'lenovo', '--mode', 'act', '--private-dir', '/nonexistent-invented-stage'], capture_output=True, text=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('unsupported_workflow', result.stdout + result.stderr)

    def test_native_commerce_runner_rejects_other_providers_before_launch(self):
        for site in ['bluebeam', 'autodesk', 'threatlocker']:
            result = subprocess.run([sys.executable, str(pathlib.Path(__file__).resolve().parents[1] / 'run-isolated.py'), '--site', site, '--mode', 'native-act', '--private-dir', '/nonexistent-invented-stage'], capture_output=True, text=True, timeout=10)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('unsupported_workflow', result.stdout + result.stderr)

    def test_autodesk_proxy_has_only_four_reviewed_hosts(self):
        with tempfile.TemporaryDirectory() as temp:
            endpoint = pathlib.Path(temp) / 'proxy.sock'
            child = subprocess.Popen([sys.executable, str(pathlib.Path(__file__).resolve().parents[1] / 'egress-proxy.py'), str(endpoint), 'autodesk'], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            try:
                ready = json.loads(child.stdout.readline())
                self.assertEqual(ready['exact_allowed_hosts'], sorted(['manage.autodesk.com', 'user-access.uma.autodesk.com', 'developer.api.autodesk.com', 'cdn-delivery.autodesk.com']))
                for target in ['accounts.autodesk.com', 'viewmodels.autodesk.com', 'cfp-mfe-prd.autodesk.com', '127.0.0.1', '169.254.169.254', 'manage.autodesk.com.evil.invalid']:
                    with socket.socket(socket.AF_UNIX) as client:
                        client.settimeout(5)
                        client.connect(str(endpoint))
                        client.sendall(('CONNECT ' + target + ':443 HTTP/1.1\r\n\r\n').encode())
                        self.assertIn(b'403 Forbidden', client.recv(4096))
            finally:
                child.terminate()
                child.wait(timeout=5)
                child.stdout.close()

    def test_autodesk_auth_proxy_is_separate_from_inventory_egress(self):
        with tempfile.TemporaryDirectory() as temp:
            endpoint = pathlib.Path(temp) / 'proxy.sock'
            child = subprocess.Popen([sys.executable, str(pathlib.Path(__file__).resolve().parents[1] / 'egress-proxy.py'), str(endpoint), 'autodesk-auth'], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            try:
                self.assertEqual(json.loads(child.stdout.readline())['exact_allowed_hosts'], sorted(['manage.autodesk.com', 'developer.api.autodesk.com', 'idp.auth.autodesk.com', 'signin.autodesk.com']))
                for target in ['user-access.uma.autodesk.com', 'authn.autodesk.com', '127.0.0.1', '169.254.169.254']:
                    with socket.socket(socket.AF_UNIX) as client:
                        client.settimeout(5)
                        client.connect(str(endpoint))
                        client.sendall(('CONNECT ' + target + ':443 HTTP/1.1\r\n\r\n').encode())
                        self.assertIn(b'403 Forbidden', client.recv(4096))
            finally:
                child.terminate()
                child.wait(timeout=5)
                child.stdout.close()

    def test_bluebeam_inventory_and_auth_use_separate_exact_hosts(self):
        for site, hosts, denied in [
            ('bluebeam', ['app.bluebeam.com', 'signin.bluebeam.com', 'bes-orga-p-01-ue1.bluebeam.com'], ['login.bluebeam.com', 'bes-orga-p-01-uw2.bluebeam.com']),
            ('bluebeam-auth', ['app.bluebeam.com', 'signin.bluebeam.com', 'login.bluebeam.com'], ['bes-orga-p-01-ue1.bluebeam.com']),
            ('bluebeam-action', ['app.bluebeam.com', 'signin.bluebeam.com', 'bes-orga-p-01-ue1.bluebeam.com'], ['login.bluebeam.com', 'bes-orga-p-01-uw2.bluebeam.com']),
            ('autodesk-action', ['manage.autodesk.com', 'user-access.uma.autodesk.com', 'developer.api.autodesk.com', 'cdn-delivery.autodesk.com'], ['idp.auth.autodesk.com', 'signin.autodesk.com', 'authn.autodesk.com'])
        ]:
            with tempfile.TemporaryDirectory() as temp:
                endpoint = pathlib.Path(temp) / 'proxy.sock'
                child = subprocess.Popen([sys.executable, str(pathlib.Path(__file__).resolve().parents[1] / 'egress-proxy.py'), str(endpoint), site], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
                try:
                    self.assertEqual(json.loads(child.stdout.readline())['exact_allowed_hosts'], sorted(hosts))
                    for target in denied + ['127.0.0.1', '169.254.169.254', 'app.bluebeam.com.evil.invalid']:
                        with socket.socket(socket.AF_UNIX) as client:
                            client.settimeout(5)
                            client.connect(str(endpoint))
                            client.sendall(('CONNECT ' + target + ':443 HTTP/1.1\r\n\r\n').encode())
                            self.assertIn(b'403 Forbidden', client.recv(4096))
                finally:
                    child.terminate()
                    child.wait(timeout=5)
                    child.stdout.close()

    def test_edr_egress_uses_one_configured_tenant_and_rejects_cross_tenant_connect(self):
        host = 'invented-tenant.infocyte.com'
        target = {'origin': 'https://' + host, 'provider': 'infocyte'}
        self.assertEqual(isolated.egress_target('infocyte', target), [host])
        self.assertEqual(isolated.egress_target('kaseyaone', {'target': target}), [host])
        self.assertEqual(isolated.egress_target('kaseyaone', {'target': None}), [])
        for origin in ['http://' + host, 'https://' + host + ':8443', 'https://' + host + '/path', 'https://x.infocyte.com.evil.invalid', 'https://127.0.0.1']:
            with self.assertRaises(ValueError):
                isolated.egress_target('infocyte', {'origin': origin})
        for site in ['infocyte', 'kaseyaone']:
            with tempfile.TemporaryDirectory() as temp:
                endpoint = pathlib.Path(temp) / 'proxy.sock'
                child = subprocess.Popen([sys.executable, str(pathlib.Path(__file__).resolve().parents[1] / 'egress-proxy.py'), str(endpoint), site, host], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
                try:
                    ready = json.loads(child.stdout.readline())
                    self.assertEqual(ready['exact_allowed_hosts'], sorted([host] if site == 'infocyte' else [host, 'one.kaseya.com', 'portal-api.one.kaseya.com']))
                    for target in ['other.infocyte.com', '127.0.0.1', '169.254.169.254', 'app.rocketcyber.com']:
                        with socket.socket(socket.AF_UNIX) as client:
                            client.settimeout(5)
                            client.connect(str(endpoint))
                            client.sendall(('CONNECT ' + target + ':443 HTTP/1.1\r\n\r\n').encode())
                            self.assertIn(b'403 Forbidden', client.recv(512))
                finally:
                    child.terminate()
                    child.wait(timeout=5)
                    child.stdout.close()

    def test_account_lock_blocks_a_second_job_and_releases_on_close(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            runtime = uuid.uuid4()
            first = isolated.open_runtime_lock(root, runtime)
            try:
                with self.assertRaisesRegex(ValueError, 'collection_already_running'):
                    isolated.open_runtime_lock(root, runtime)
                other = isolated.open_runtime_lock(root, uuid.uuid4())
                other.close()
            finally:
                first.close()
            isolated.open_runtime_lock(root, runtime).close()

    def test_lock_rejects_unsafe_permissions_and_symlinks(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            runtime = uuid.uuid4()
            path = root / ('.runtime-' + runtime.hex + '.lock')
            path.touch(mode=0o644)
            with self.assertRaisesRegex(ValueError, 'unsafe_private_directory'):
                isolated.open_runtime_lock(root, runtime)
            path.unlink()
            path.symlink_to(root / 'elsewhere')
            with self.assertRaises(OSError):
                isolated.open_runtime_lock(root, runtime)

    def test_recovery_reserves_connection_and_product_locks(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            connection, product = uuid.uuid4(), uuid.uuid4()
            with isolated.open_runtime_lock(root, connection), isolated.open_runtime_lock(root, product):
                for owner in (connection, product):
                    with self.assertRaisesRegex(ValueError, 'collection_already_running'):
                        isolated.open_runtime_lock(root, owner)
            isolated.open_runtime_lock(root, connection).close()
            isolated.open_runtime_lock(root, product).close()
