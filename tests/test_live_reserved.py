"""hub live refuses an upstream on the hub's own ports or a live-proxy port."""
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_hub import live
from agent_hub.server.run import Server


class Reserved(unittest.TestCase):
    def setUp(self):
        cfg = SimpleNamespace(app_port=18800, content_port=18801)
        self.p = [mock.patch('agent_hub.config.get', return_value=cfg),
                  mock.patch('agent_hub.legacy.load', return_value=[{'id': 'a', 'live_port': 18812}, {'id': 'b'}])]
        for x in self.p:
            x.start()

    def tearDown(self):
        for x in self.p:
            x.stop()

    def test_hub_and_proxy_ports_are_refused(self):
        self.assertEqual(live.reserved_upstream(['http://127.0.0.1:18800']), 'http://127.0.0.1:18800')
        self.assertEqual(live.reserved_upstream(['http://127.0.0.1:3000', 'http://localhost:18801/']),
                         'http://localhost:18801/')
        self.assertEqual(live.reserved_upstream(['http://127.0.0.1:18812']), 'http://127.0.0.1:18812')
        self.assertIsNone(live.reserved_upstream(['http://127.0.0.1:3000', 'http://127.0.0.1:13316']))


if __name__ == '__main__':
    unittest.main()


class ProxyRefusesHubPorts(unittest.TestCase):
    """The running proxy never forwards to a reserved port: it shows its Live page not running page instead."""

    def run_proxy(self, reserved):
        import http.server
        import json
        import os
        import shutil
        import subprocess
        import tempfile
        import threading
        import time
        import urllib.request
        from tests.test_legacy_fixture import free_ports
        node = shutil.which('node')
        if not node:
            self.skipTest('no node')
        up_port, live_port = free_ports(2)

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                b = b'UPSTREAM-PAGE'
                self.send_response(200)
                self.send_header('Content-Length', str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def log_message(self, *a):
                pass
        srv = Server(('127.0.0.1', up_port), H)   # binds without the slow host-name lookup
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        tmp = tempfile.mkdtemp()
        d = os.path.join(tmp, 'page')
        os.makedirs(d)
        with open(os.path.join(d, 'live.json'), 'w') as f:
            json.dump({'state': 'running', 'upstream': f'http://127.0.0.1:{up_port}'}, f)
        with open(os.path.join(tmp, 'registry.json'), 'w') as f:
            json.dump([{'id': 'p1', 'dir': d, 'live_port': live_port}], f)
        env = {**os.environ, 'AGENT_HUB_DATA': tmp,
               'AGENT_HUB_RESERVED_PORTS': f'{up_port},1' if reserved else '1,2'}
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        p = subprocess.Popen([node, os.path.join(here, 'proxy', 'live-proxy.cjs')], env=env,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            body = b''
            import urllib.error
            for _ in range(50):
                try:
                    body = urllib.request.urlopen(f'http://127.0.0.1:{live_port}/', timeout=3).read()
                    break
                except urllib.error.HTTPError as e:     # the Live page not running page comes with an error status
                    body = e.read()
                    break
                except Exception:
                    time.sleep(0.1)
            return body.decode('utf-8', 'replace')
        finally:
            p.terminate()
            p.wait(5)
            srv.shutdown()
            shutil.rmtree(tmp, ignore_errors=True)

    def test_normal_upstream_is_forwarded(self):
        self.assertIn('UPSTREAM-PAGE', self.run_proxy(reserved=False))

    def test_reserved_port_is_not_forwarded(self):
        body = self.run_proxy(reserved=True)
        self.assertNotIn('UPSTREAM-PAGE', body)
        self.assertIn('Live page not running', body)
