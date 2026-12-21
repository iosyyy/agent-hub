"""Image uploads for prompts (docs/api-v3.md § G): png / jpg / gif / webp, at most 10 MB, checked by their first
bytes (the declared mime must agree), stored as <data>/uploads/<id>.<ext>. Read back by id only.
"""
from __future__ import annotations

import base64
import binascii
import os
import re
import secrets

from .i18n import tr

MAX_BYTES = 10 * 1024 * 1024
TYPES = {'png': 'image/png', 'jpg': 'image/jpeg', 'gif': 'image/gif', 'webp': 'image/webp'}
MIME_ALIASES = {'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg'}
ID_RX = re.compile(r'^up_[0-9a-f]{16}$')


class UploadError(Exception):
    def __init__(self, status, msg):
        super().__init__(msg)
        self.status = status
        self.msg = msg


def sniff(data):
    """The extension the bytes really are, or None."""
    if data.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'png'
    if data.startswith(b'\xff\xd8\xff'):
        return 'jpg'
    if data[:6] in (b'GIF87a', b'GIF89a'):
        return 'gif'
    if len(data) >= 12 and data[:4] == b'RIFF' and data[8:12] == b'WEBP':
        return 'webp'
    return None


def save(root, name, mime, data_base64):
    if not isinstance(data_base64, str) or not data_base64.strip():
        raise UploadError(400, tr('No image content (data_base64)'))
    mime = MIME_ALIASES.get((mime or '').strip().lower(), (mime or '').strip().lower())
    if mime and mime not in TYPES.values():
        raise UploadError(400, tr('Only png / jpg / gif / webp images are supported'))
    if len(data_base64) > (MAX_BYTES * 4) // 3 + 8:
        raise UploadError(413, tr('Image too large (at most 10 MB)'))
    s = data_base64.strip()
    if s.startswith('data:') and ',' in s:          # a pasted data: URL
        s = s.split(',', 1)[1]
    s = ''.join(s.split())                          # line-wrapped base64 (MIME style)
    try:
        data = base64.b64decode(s, validate=True)
    except (binascii.Error, ValueError):
        raise UploadError(400, tr('The image content is not valid base64'))
    if len(data) > MAX_BYTES:
        raise UploadError(413, tr('Image too large (at most 10 MB)'))
    ext = sniff(data)
    if not ext:
        raise UploadError(400, tr('The file content is not a png / jpg / gif / webp image'))
    if mime and TYPES[ext] != mime:
        raise UploadError(400, tr('The file content is {ext}, not the declared type {mime}', ext=ext, mime=mime))
    root = os.path.realpath(root)
    os.makedirs(root, exist_ok=True)
    uid = 'up_' + secrets.token_hex(8)
    path = os.path.join(root, f'{uid}.{ext}')
    tmp = path + '.part'
    with open(tmp, 'wb') as fh:
        fh.write(data)
    os.replace(tmp, path)
    return {'id': uid, 'path': path, 'url': f'/api/v2/uploads/{uid}', 'mime': TYPES[ext], 'size': len(data),
            'name': os.path.basename(name)[:200] if isinstance(name, str) else ''}


def load(root, uid):
    """(bytes, mime) for an upload id; 404 for an unknown or malformed id."""
    if not isinstance(uid, str) or not ID_RX.match(uid):
        raise UploadError(404, tr('No such image'))
    root = os.path.realpath(root)
    for ext, mime in TYPES.items():
        p = os.path.join(root, f'{uid}.{ext}')
        if os.path.isfile(p) and not os.path.islink(p):
            with open(p, 'rb') as fh:
                return fh.read(), mime
    raise UploadError(404, tr('No such image'))
