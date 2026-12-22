"""The hub's servers accept connections right after binding: no DNS lookup in between (it takes ~35 s on some Macs)."""
import socket
import unittest
from http.server import BaseHTTPRequestHandler
from unittest import mock

from agent_hub.server.run import Server


class Bind(unittest.TestCase):
    def test_no_dns_lookup_before_listening(self):
        with mock.patch('socket.getfqdn', side_effect=AssertionError('looked up the host name')):
            srv = Server(('127.0.0.1', 0), BaseHTTPRequestHandler)
        try:
            host, port = srv.server_address[:2]
            self.assertEqual((srv.server_name, srv.server_port), (host, port))
            socket.create_connection((host, port), timeout=2).close()
        finally:
            srv.server_close()


if __name__ == '__main__':
    unittest.main()
