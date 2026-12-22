#!/usr/bin/env python3
"""Fake dev server for the workspace tests: listens on 127.0.0.1:$PORT (or $FAKE_DEV_PORT_ENV names the variable)
and answers every GET with 200 and the cwd.
  FAKE_DEV_FAIL=1            exit 4 at once
  FAKE_DEV_DELAY=<s>         sleep before listening (a slow dev server)
  FAKE_DEV_EXIT_AFTER=<s>    sleep, print a message and exit 5 without ever listening
  FAKE_DEV_ENV_OUT=<path>    write HOST / CLAUDECODE / AGENT_HUB_RUN_ID / PORT of its environment there as JSON
  FAKE_DEV_IPV6=1            listen on ::1 instead of 127.0.0.1"""
import http.server
import json
import os
import socket
import socketserver
import sys
import time


class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = ('dev ok ' + os.getcwd()).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/plain')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


class Server(http.server.HTTPServer):
    def server_bind(self):
        # HTTPServer.server_bind looks up the host's DNS name between bind and listen. Where reverse DNS is slow
        # (macOS CI runners) the port is taken but nothing answers. The name is never used here.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


class H6(Server):
    address_family = socket.AF_INET6


if os.environ.get('FAKE_DEV_ENV_OUT'):
    with open(os.environ['FAKE_DEV_ENV_OUT'], 'w') as fh:
        json.dump({k: os.environ.get(k) for k in ('HOST', 'CLAUDECODE', 'AGENT_HUB_RUN_ID', 'PORT')}, fh)
if os.environ.get('FAKE_DEV_FAIL'):
    print('dev script failed on purpose', flush=True)
    sys.exit(4)
if os.environ.get('FAKE_DEV_EXIT_AFTER'):
    time.sleep(float(os.environ['FAKE_DEV_EXIT_AFTER']))
    print('dev crashed while compiling', flush=True)
    sys.exit(5)
if os.environ.get('FAKE_DEV_DELAY'):
    time.sleep(float(os.environ['FAKE_DEV_DELAY']))
port = int(os.environ[os.environ.get('FAKE_DEV_PORT_ENV') or 'PORT'])
print(f'listening on {port}', flush=True)
if os.environ.get('FAKE_DEV_IPV6'):
    H6(('::1', port), H).serve_forever()
else:
    Server(('127.0.0.1', port), H).serve_forever()
