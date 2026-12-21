"""Board build caches: Desktop session files are parsed once per stamp; `claude agents` is cached for a while."""
import json
import os
import tempfile
import time
import unittest
from unittest import mock

from agent_hub.discover import _util as U
from agent_hub.discover import claude_cli


class StampCache(unittest.TestCase):
    def test_parses_once_then_again_after_a_change(self):
        with tempfile.TemporaryDirectory() as d:
            f = os.path.join(d, 'local_x.json')
            with open(f, 'w') as fh:
                json.dump({'title': 'a'}, fh)
            with mock.patch.object(U, 'read_json', wraps=U.read_json) as rj:
                self.assertEqual(U.read_json_cached(f)['title'], 'a')
                self.assertEqual(U.read_json_cached(f)['title'], 'a')
                self.assertEqual(rj.call_count, 1)
                time.sleep(0.01)
                with open(f, 'w') as fh:
                    json.dump({'title': 'bb'}, fh)          # new size and mtime
                self.assertEqual(U.read_json_cached(f)['title'], 'bb')
                self.assertEqual(rj.call_count, 2)
            self.assertIsNone(U.read_json_cached(os.path.join(d, 'gone.json')))


class AgentsCache(unittest.TestCase):
    def setUp(self):
        claude_cli._agents_cache.clear()

    def test_one_subprocess_per_ttl(self):
        cfg = {'paths': {'claude_cmd': 'claude-test-cache'}}
        with mock.patch.object(claude_cli, '_list_agents', return_value=([{'name': 'a'}], None)) as la:
            self.assertEqual(claude_cli.list_agents(cfg)[0], [{'name': 'a'}])
            claude_cli.list_agents(cfg)
            self.assertEqual(la.call_count, 1)
            with mock.patch.object(claude_cli.time, 'time', return_value=time.time() + claude_cli.AGENTS_TTL_S + 1):
                claude_cli.list_agents(cfg)
            self.assertEqual(la.call_count, 2)


if __name__ == '__main__':
    unittest.main()


class SlimDesktopCache(unittest.TestCase):
    def test_keys_cover_every_field_desktop_reads(self):
        import re
        from agent_hub.discover import desktop
        src = open(desktop.__file__, encoding='utf-8').read()
        used = set(re.findall(r"\bd\.get\('([A-Za-z_]+)'", src)) | set(re.findall(r"\bd\['([A-Za-z_]+)'\]", src))
        self.assertEqual(used - set(desktop.KEYS), set(), 'desktop.py reads a key that KEYS would drop')

    def test_cache_keeps_only_the_listed_keys(self):
        with tempfile.TemporaryDirectory() as d:
            f = os.path.join(d, 'local_y.json')
            with open(f, 'w') as fh:
                json.dump({'title': 'a', 'sessionId': 'local_y', 'messages': ['x' * 1000] * 50}, fh)
            got = U.read_json_cached(f, ('title', 'sessionId'))
            self.assertEqual(got, {'title': 'a', 'sessionId': 'local_y'})

    def test_slim_record_gives_the_same_session_record(self):
        from agent_hub.discover import desktop
        now = time.time()
        full = {'recordKind': 'ccd', 'sessionId': 'local_z', 'title': 'T', 'cwd': '/tmp', 'model': 'claude-opus-5-5',
                'createdAt': now * 1000, 'lastActivityAt': now * 1000, 'branch': 'b',
                'prs': [{'url': 'https://github.com/o/r/pull/1', 'prNumber': 1, 'repo': 'o/r', 'state': 'OPEN'}],
                'postTurnSummary': {'status_category': 'blocked', 'needs_action': 'take a look'},
                'transcript': ['big'] * 100, 'uiState': {'x': 1}}
        slim = {k: full[k] for k in desktop.KEYS if k in full}
        cfg = {'now': now}
        a, b = desktop.to_record(full, cfg), desktop.to_record(slim, cfg)
        self.assertIsNotNone(a)
        self.assertEqual(a, b)
