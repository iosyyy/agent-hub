"""Request checks shared by both ports: Host whitelist and a path join that cannot leave its root."""
from __future__ import annotations

import os


def allowed_hosts(port):
    return {f'127.0.0.1:{port}', f'localhost:{port}'}


def host_ok(headers, port):
    """Only 127.0.0.1:<port> and localhost:<port>. Blocks DNS rebinding and other sites posing as us."""
    return (headers.get('Host') or '').strip().lower() in allowed_hosts(port)


def safe_join(root, rel):
    """Resolve rel under root (symlinks followed). None when the result is outside root.

    Requires the root + os.sep prefix, so a sibling such as <root>-other is refused too.
    """
    root = os.path.realpath(root)
    f = os.path.realpath(os.path.join(root, rel))
    if f == root or f.startswith(root + os.sep):
        return f
    return None

