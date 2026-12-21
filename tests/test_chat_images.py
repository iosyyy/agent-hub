"""Images in chat transcripts: base64 blocks, data URLs and paths written in the transcript become data URLs; nothing
else on disk is read, oversized images are left out."""
import base64
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import chat_images as CI  # noqa: E402

PNG = base64.b64encode(b'\x89PNG\r\n\x1a\n' + b'0' * 32).decode()


class ChatImages(unittest.TestCase):
    def test_claude_base64_block(self):
        b = {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/png', 'data': PNG}}
        self.assertEqual(CI.block_image(b), 'data:image/png;base64,' + PNG)

    def test_codex_input_image_data_url(self):
        self.assertEqual(CI.block_image({'type': 'input_image', 'image_url': 'data:image/jpeg;base64,' + PNG}),
                         'data:image/jpeg;base64,' + PNG)

    def test_only_images_and_never_remote(self):
        self.assertIsNone(CI.block_image({'type': 'image', 'source': {'type': 'base64', 'media_type': 'text/html',
                                                                      'data': PNG}}))
        self.assertIsNone(CI.block_image({'type': 'input_image', 'image_url': 'https://example.com/x.png'}))
        self.assertIsNone(CI.block_image({'type': 'text', 'text': 'hi'}))

    def test_paths_written_in_the_transcript(self):
        with tempfile.TemporaryDirectory() as d:
            png, txt = os.path.join(d, 'shot.png'), os.path.join(d, 'secret.txt')
            with open(png, 'wb') as fh:
                fh.write(base64.b64decode(PNG))
            with open(txt, 'w') as fh:
                fh.write('no')
            self.assertEqual(CI.block_image({'type': 'local_image', 'path': png}), 'data:image/png;base64,' + PNG)
            self.assertIsNone(CI.block_image({'type': 'local_image', 'path': txt}))             # not an image
            self.assertIsNone(CI.block_image({'type': 'local_image', 'path': 'shot.png'}))      # relative
            big = os.path.join(d, 'big.png')
            with open(big, 'wb') as fh:
                fh.write(b'0' * (CI.MAX_BYTES + 1))
            self.assertIsNone(CI.block_image({'type': 'local_image', 'path': big}))             # over the cap

    def test_tool_result_images_and_the_per_message_limit(self):
        img = {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/png', 'data': PNG}}
        content = [{'type': 'tool_result', 'content': [{'type': 'text', 'text': 'read'}, img]}]
        self.assertEqual(CI.images_of(content), ['data:image/png;base64,' + PNG])
        self.assertEqual(len(CI.images_of([img] * 10)), CI.MAX_PER_MESSAGE)

    def test_transcript_lines_carry_images(self):
        from agent_hub import conversation as CV
        conv = CV.Converter('claude')
        img = {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/png', 'data': PNG}}
        ev = conv._claude_transcript({'type': 'user', 'message': {'content': [{'type': 'text', 'text': 'see'}, img]}})
        self.assertEqual(ev, [('user', {'text': 'see', 'images': ['data:image/png;base64,' + PNG]})])
        ev = conv._claude_transcript({'type': 'user', 'message': {'content': [
            {'type': 'tool_result', 'tool_use_id': 't1', 'content': [img]}]}})
        self.assertEqual(ev[0][1]['images'], ['data:image/png;base64,' + PNG])


if __name__ == '__main__':
    unittest.main()
