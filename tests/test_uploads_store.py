"""agent_hub.uploads: png / jpg / gif / webp up to 10 MB, magic bytes must match, stored as <id>.<ext>; the routes
POST /api/v2/uploads and GET /api/v2/uploads/<id> (bytes, nosniff)."""
import base64
import os
import tempfile
import unittest

from agent_hub import uploads as UP

from .test_git_routes import RouteCase

PNG = b'\x89PNG\r\n\x1a\n' + b'\x00' * 32
JPG = b'\xff\xd8\xff\xe0' + b'\x00' * 32
GIF = b'GIF89a' + b'\x00' * 32
WEBP = b'RIFF\x24\x00\x00\x00WEBPVP8 ' + b'\x00' * 32


def b64(b):
    return base64.b64encode(b).decode()


class Module(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.join(self.tmp.name, 'uploads')

    def tearDown(self):
        self.tmp.cleanup()

    def test_each_type_is_stored_with_its_extension(self):
        for data, mime, ext in ((PNG, 'image/png', 'png'), (JPG, 'image/jpeg', 'jpg'), (GIF, 'image/gif', 'gif'),
                                (WEBP, 'image/webp', 'webp')):
            res = UP.save(self.root, 'shot.' + ext, mime, b64(data))
            self.assertTrue(res['id'].startswith('up_'))
            self.assertEqual(res['path'], os.path.join(os.path.realpath(self.root), f"{res['id']}.{ext}"))
            self.assertEqual(res['url'], f"/api/v2/uploads/{res['id']}")
            with open(res['path'], 'rb') as fh:
                self.assertEqual(fh.read(), data)
            self.assertEqual(UP.load(self.root, res['id']), (data, mime))

    def test_rejects(self):
        cases = [
            ('a.png', 'image/png', b64(b'not an image at all'), 400),       # magic bytes
            ('a.png', 'image/jpeg', b64(PNG), 400),                        # mime does not match the bytes
            ('a.svg', 'image/svg+xml', b64(b'<svg/>'), 400),               # type not allowed
            ('a.png', 'image/png', '***', 400),                            # not base64
            ('a.png', 'image/png', '', 400),
            ('a.png', 'image/png', b64(PNG + b'\x00' * (UP.MAX_BYTES - len(PNG) + 1)), 413),
        ]
        for name, mime, data, status in cases:
            with self.assertRaises(UP.UploadError) as cm:
                UP.save(self.root, name, mime, data)
            self.assertEqual(cm.exception.status, status, (name, mime))
        self.assertFalse(os.listdir(self.root) if os.path.isdir(self.root) else [])

    def test_base64_with_line_breaks(self):
        wrapped = base64.encodebytes(PNG * 4).decode()
        self.assertIn('\n', wrapped)
        res = UP.save(self.root, 'a.png', 'image/png', wrapped)
        self.assertEqual(UP.load(self.root, res['id'])[0], PNG * 4)

    def test_exactly_max_is_ok(self):
        UP.save(self.root, 'a.png', 'image/png', b64(PNG + b'\x00' * (UP.MAX_BYTES - len(PNG))))

    def test_load_unknown_or_bad_id_is_404(self):
        for uid in ('up_0123456789abcdef', '../hub.db', 'up_../../x', ''):
            with self.assertRaises(UP.UploadError) as cm:
                UP.load(self.root, uid)
            self.assertEqual(cm.exception.status, 404)


class Routes(RouteCase):
    def test_upload_then_serve_bytes(self):
        st, j = self.req('POST', '/api/v2/uploads', {'name': 'shot.png', 'mime': 'image/png', 'data_base64': b64(PNG)})
        self.assertEqual(st, 200, j)
        self.assertTrue(j['path'].startswith(os.path.realpath(os.path.join(self.data.name, 'uploads'))))
        st, body, h = self.req('GET', j['url'], raw=True)
        self.assertEqual((st, body), (200, PNG))
        self.assertEqual(h['Content-Type'], 'image/png')
        self.assertEqual(h['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(self.req('GET', '/api/v2/uploads/up_ffffffffffffffff', raw=True)[0], 404)
        st, j = self.req('POST', '/api/v2/uploads', {'name': 'x.png', 'mime': 'image/png', 'data_base64': b64(b'hello')})
        self.assertEqual(st, 400)
        self.assertEqual(self.req('POST', f"/api/v2/uploads/{'up_' + '0' * 16}", {})[0], 404)
