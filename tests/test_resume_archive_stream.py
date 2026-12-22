"""Resume command, automatic archive of finished requirements, the board's change stream."""
import io
import os
import sys
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
from agent_hub import board as B  # noqa: E402
from agent_hub.model import SessionRecord  # noqa: E402
from agent_hub.server import routes_board_stream as RS  # noqa: E402
from tests.test_writes_board import Base  # noqa: E402

SID = '0f2e6b1a-1111-4222-8333-444455556666'
DAY = 86400


def rec(source, native=SID, cwd='/work/my repo', worktree='', **extra):
    return SessionRecord(source=source, native_id=native, title='t', cwd=cwd, worktree=worktree, extra=extra)


class ResumeTest(unittest.TestCase):
    def test_command_per_source(self):
        self.assertEqual(B.resume_command(rec('claude-cli')), f"cd '/work/my repo' && claude --resume {SID}")
        self.assertEqual(B.resume_command(rec('codex', worktree='/w/a')), f'cd /w/a && codex resume {SID}')
        run = {'session_id': SID, 'executor': 'claude'}
        self.assertEqual(B.resume_command(rec('hub-run', native='r_1', cwd='/w', run=run)), f'cd /w && claude --resume {SID}')

    def test_no_command(self):
        self.assertEqual(B.resume_command(rec('desktop', native='local_1')), '')
        self.assertEqual(B.resume_command(rec('antigravity')), '')
        self.assertEqual(B.resume_command(rec('hub-run', native='r_1', run={'executor': 'claude'})), '')
        self.assertEqual(B.resume_command(rec('codex', native='$(touch x)')), '')       # an id is never shell text


class ArchiveRuleTest(unittest.TestCase):
    def test_rule(self):
        now = 1_800_000_000
        p = {'status': 'done', 'issue_count': 2, 'last_at': now - 8 * DAY, 'pinned': False}
        self.assertTrue(B.auto_archived(p, False, now))
        for change in ({'status': 'running'}, {'issue_count': 0}, {'last_at': now - 6 * DAY}, {'last_at': 0}):
            self.assertFalse(B.auto_archived({**p, **change}, False, now), change)
        self.assertFalse(B.auto_archived(p, True, now))
        self.assertTrue(B.auto_archived({**p, 'pinned': True}, False, now))     # the hub pins every new requirement


class ArchiveBoardTest(Base):
    def project(self, pid):
        return next(p for p in self.build()['projects'] if p['id'] == pid)

    def test_archived_after_a_week_and_kept_once_taken_back(self):
        p = next(p for p in self.build()['projects'] if p['issue_count'] and not p['pinned'])
        pid = p['id']
        self.store.db.execute("UPDATE project SET status='done' WHERE id=?", (pid,))
        self.store._bump()
        real = time.time
        self.assertFalse(self.project(pid)['archived_auto'])
        with mock.patch.object(B, 'ARCHIVE_DONE_S', real() - p['last_at'] - 60):
            got = self.project(pid)
            self.assertEqual((got['archived'], got['archived_auto']), (True, True))
            self.store.set_project(pid, archived=False)
            got = self.project(pid)
            self.assertEqual((got['archived'], got['archived_auto']), (False, False))
            self.store.set_project(pid, archived=True)
            got = self.project(pid)
            self.assertEqual((got['archived'], got['archived_auto']), (True, False))

    def test_a_pin_by_hand_keeps_it_the_hubs_own_pin_does_not(self):
        pid = self.store.create_project('Made in the hub')
        self.assertEqual([self.store.project_manual()[pid][k] for k in ('pinned', 'kept')], [True, False])
        for pin in (True, False):
            self.store.set_project(pid, pinned=pin)
            self.assertEqual([self.store.project_manual()[pid][k] for k in ('pinned', 'kept')], [pin, pin])


class FakeHandler:
    def __init__(self):
        self.wfile, self.headers = io.BytesIO(), {}

    def send_response(self, code):
        self.code = code

    send_header = end_headers = lambda self, *a: None


class StreamTest(unittest.TestCase):
    def test_what_counts_as_a_change(self):
        def tag(now, note, ok=True, issues=()):
            return RS.tag_of({'now': now, 'issues': list(issues), 'health': [{'source': 'github', 'ok': ok, 'note': note}]})
        one = tag(1, 'PRs read 4 s ago')
        self.assertEqual(one, tag(2, 'PRs read 6 s ago'))
        self.assertNotEqual(one, tag(1, 'PRs read 4 s ago', issues=[1]))
        self.assertNotEqual(tag(1, 'gh is missing', ok=False), tag(1, 'gh is signed out', ok=False))

    def test_an_event_per_change_not_per_look(self):
        a, b = {'now': 1, 'issues': []}, {'now': 2, 'issues': [1]}
        looks = [a, a, {'now': 9, 'issues': []}, b]            # the third differs only in the clock
        h = FakeHandler()
        with mock.patch.object(RS.W, 'get_board', side_effect=looks + [BrokenPipeError()]), mock.patch.object(RS, 'LOOK_S', 0):
            RS.stream(h, None, {})
        out = h.wfile.getvalue().decode()
        self.assertEqual((h.code, out.count('event: board')), (200, 2))


if __name__ == '__main__':
    unittest.main()
