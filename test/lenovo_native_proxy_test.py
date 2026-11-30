import asyncio
import importlib.util
import pathlib
import socket
import sys
import unittest
from unittest.mock import AsyncMock, patch


class NativeProxyTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        spec = importlib.util.spec_from_file_location('native_proxy', pathlib.Path(__file__).resolve().parents[1] / 'egress-proxy.py')
        self.proxy = importlib.util.module_from_spec(spec)
        with patch.object(sys, 'argv', ['egress-proxy.py', 'unused.sock', 'lenovo-native-action']):
            spec.loader.exec_module(self.proxy)
        self.upstreams = 0

        async def echo(reader, writer):
            self.upstreams += 1
            try:
                data = await reader.read(100)
                writer.write(data)
                await writer.drain()
            finally:
                writer.close()

        self.upstream = await asyncio.start_server(echo, '127.0.0.1', 0)
        self.server = await asyncio.start_server(self.proxy.handle, '127.0.0.1', 0)
        self.connect = asyncio.open_connection
        port = self.upstream.sockets[0].getsockname()[1]

        async def synthetic_upstream(*args, **kwargs):
            return await self.connect('127.0.0.1', port)

        self.open_patch = patch.object(self.proxy.asyncio, 'open_connection', side_effect=synthetic_upstream)
        self.open_patch.start()
        loop = asyncio.get_running_loop()
        self.dns_patch = patch.object(loop, 'getaddrinfo', AsyncMock(return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('1.1.1.1', 443))]))
        self.dns_patch.start()

    async def asyncTearDown(self):
        self.open_patch.stop()
        self.dns_patch.stop()
        self.server.close()
        self.upstream.close()
        await self.server.wait_closed()
        await self.upstream.wait_closed()

    async def tunnel(self, host='openapi.lenovo.com'):
        reader, writer = await self.connect('127.0.0.1', self.server.sockets[0].getsockname()[1])
        writer.write(('CONNECT ' + host + ':443 HTTP/1.1\r\n\r\n').encode())
        await writer.drain()
        header = await reader.readuntil(b'\r\n\r\n')
        if b'200 Connection Established' in header:
            writer.write(b'invented')
            await writer.drain()
            self.assertEqual(await reader.readexactly(8), b'invented')
        writer.close()
        await writer.wait_closed()
        return header

    async def test_only_one_api_tunnel_survives_close_and_concurrent_retry(self):
        self.assertEqual(self.proxy.HOSTS, {'www.lenovo.com', 'openapi.lenovo.com',
                                          'ap-ss.static.pub', 'ap-img.static.pub',
                                          'p1-ofp.static.pub', 'p2-ofp.static.pub',
                                          'p3-ofp.static.pub', 'p4-ofp.static.pub'})
        first, second = await asyncio.gather(self.tunnel(), self.tunnel())
        self.assertEqual(sum(b'200 Connection Established' in h for h in [first, second]), 1)
        self.assertIn(b'403 Forbidden', await self.tunnel())
        self.assertEqual(self.upstreams, 1)

    async def test_failed_first_connect_consumes_permit_and_other_hosts_remain_denied(self):
        for host in ['account.lenovo.com', 'passport.lenovo.com', 'evil.invalid', '127.0.0.1']:
            self.assertIn(b'403 Forbidden', await self.tunnel(host))
        self.assertEqual(self.proxy.NATIVE_API_TUNNELS, 0)
        with patch.object(self.proxy.asyncio, 'open_connection', side_effect=OSError('invented')):
            self.assertIn(b'502 Bad Gateway', await self.tunnel())
        self.assertIn(b'403 Forbidden', await self.tunnel())
        self.assertEqual(self.upstreams, 0)
