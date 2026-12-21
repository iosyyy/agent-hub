"""Images in chat transcripts (pasted by the user, attached to a message, or returned by a tool such as Read on a
.png) as data URLs the chat views can show.

Only what the conversation's own transcript holds is turned into an image: base64 blocks and data URLs as they are,
and a local file path only when that path is written in the transcript block itself, names an existing png / jpg /
gif / webp file and is under the size cap. Nothing else on disk is reachable through it. Images over the cap, or past
the per-message limit, are left out (the text still says [image]).
"""
from __future__ import annotations

import base64
import os

MAX_BYTES = 2 * 1024 * 1024          # one image, decoded
MAX_PER_MESSAGE = 6
MIME = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp'}
OK_MIME = set(MIME.values())


def _data_url(mime, b64):
    if mime not in OK_MIME or not isinstance(b64, str) or not b64:
        return None
    if len(b64) * 3 // 4 > MAX_BYTES:
        return None
    return f'data:{mime};base64,{b64}'


def _file_url(path):
    if not isinstance(path, str) or not path:
        return None
    p = os.path.expanduser(path[7:] if path.startswith('file://') else path)
    mime = MIME.get(os.path.splitext(p)[1].lower())
    if not mime or not os.path.isabs(p) or not os.path.isfile(p):
        return None
    try:
        if os.path.getsize(p) > MAX_BYTES:
            return None
        with open(p, 'rb') as fh:
            return _data_url(mime, base64.b64encode(fh.read()).decode('ascii'))
    except OSError:
        return None


def _from_url(u):
    if not isinstance(u, str):
        return None
    if u.startswith('data:'):
        head, _, b64 = u.partition(',')
        mime = head[5:].split(';')[0]
        return _data_url(mime, b64) if head.endswith(';base64') else None
    return _file_url(u)                # a path written in the transcript; http(s) images are never fetched


def block_image(b):
    """The data URL for one content block, or None: Claude {type: image, source: {base64 | url | file path}},
    Codex {type: input_image, image_url} / {type: local_image, path}."""
    if not isinstance(b, dict):
        return None
    ty = b.get('type')
    if ty == 'image':
        src = b.get('source') if isinstance(b.get('source'), dict) else {}
        if src.get('type') == 'base64':
            return _data_url(src.get('media_type'), src.get('data'))
        return _from_url(src.get('url') or src.get('path'))
    if ty == 'input_image':
        u = b.get('image_url')
        return _from_url(u.get('url') if isinstance(u, dict) else u)
    if ty == 'local_image':
        return _file_url(b.get('path'))
    return None


def images_of(content):
    """Data URLs of the image blocks in a content list (a tool result's content included), at most MAX_PER_MESSAGE."""
    out = []
    for b in content if isinstance(content, list) else []:
        u = block_image(b)
        if u is None and isinstance(b, dict) and b.get('type') == 'tool_result':
            out += images_of(b.get('content'))
            continue
        if u:
            out.append(u)
    return out[:MAX_PER_MESSAGE]
