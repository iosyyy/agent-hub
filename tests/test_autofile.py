"""The hub files a task itself when its agent was asked at the end of its turn and did not (agent_hub.autofile):
only from a high-confidence inbox AI suggestion, 10 minutes after the ask or once the conversation ended, never over
the user's or the agent's own choice, undoable, and marked as AI-filed. Fixtures are fictional."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import agfix as A  # noqa: E402
import datafix as X  # noqa: E402
from agent_hub import autofile as AF  # noqa: E402
from agent_hub import board  # noqa: E402
from agent_hub import collab as CL  # noqa: E402
from agent_hub import inbox_ai  # noqa: E402
from agent_hub.store import Store  # noqa: E402


class AutoFile(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, root = X.make_env(self.tmp.name)
        A.make(self.cfg['paths']['antigravity'], X.NOW, os.path.join(root, 'agcode'))
        board.set_pr_fetcher(lambda url: None)
        self.store = Store(os.path.join(self.tmp.name, 'hub.db'))
        self.b = self.build()
        self.iid = self.issue()['id']
        self.pid = self.store.create_project('Shop assistant')
        self.b = self.build()

    def tearDown(self):
        board.set_pr_fetcher(board.gh_fetch_pr)
        self.store.close()
        self.tmp.cleanup()

    def build(self):
        self.b = board.build(self.cfg, store=self.store, block_prs=True)
        return self.b

    def issue(self, b=None):
        return next(i for i in (b or self.b)['issues'] if any(w['native_id'] == A.LEAD for w in i['workspaces']))

    def nudge(self, at, state='idle'):
        CL.record_beat(self.store, {'session': A.LEAD, 'agent': 'antigravity', 'event': 'Stop', 'state': state,
                                    'ts': at})
        CL.set_nudged(self.store, A.LEAD, at)

    def suggest(self, **a):
        self.store.kv_set(inbox_ai.KEY, {'state': 'done', 'items': {self.iid: {'reason': 'same assistant work', **a}}})

    def test_files_from_a_good_suggestion_after_ten_minutes(self):
        self.suggest(action='project', project_id=self.pid, confidence='high')
        self.nudge(X.NOW - 60)
        self.assertEqual(AF.tick(self.store, self.b, now=X.NOW), [])          # asked a minute ago: wait
        self.assertEqual(AF.tick(self.store, self.b, now=X.NOW + AF.WAIT_S), [self.iid])
        i = self.issue(self.build())
        self.assertEqual(i['project_id'], self.pid)
        self.assertEqual(i['membership']['source'], 'ai')
        self.assertFalse(i['membership']['locked'])
        self.assertIn('Filed by AI', i['membership']['evidence'])
        self.assertIn('same assistant work', i['membership']['evidence'])
        ev = [e for e in self.store.events(20) if e['kind'] == 'ai_filed']
        self.assertEqual([e['ref'] for e in ev], ['issue:' + self.iid])
        self.assertIn('ai_filed', [e['kind'] for e in self.b['events']])
        self.assertEqual(AF.tick(self.store, self.b, now=X.NOW + 2 * AF.WAIT_S), [])   # once

    def test_ended_conversation_is_due_at_once(self):
        self.suggest(action='project', project_id=self.pid, confidence='high')
        self.nudge(X.NOW - 30, state='done')
        self.assertEqual(AF.tick(self.store, self.b, now=X.NOW), [self.iid])

    def test_new_requirement_from_the_suggested_name(self):
        self.suggest(action='new', new_title='Assistant tone', confidence='high')
        self.nudge(X.NOW - AF.WAIT_S)
        AF.tick(self.store, self.b, now=X.NOW)
        i = self.issue(self.build())
        p = next(x for x in self.b['projects'] if x['id'] == i['project_id'])
        self.assertEqual(p['title'], 'Assistant tone')
        self.assertTrue(AF.state(self.store)['filed'][self.iid]['new'])

    def test_weak_or_missing_suggestions_are_not_applied(self):
        self.nudge(X.NOW - AF.WAIT_S)
        for a in ({'action': 'project', 'project_id': self.pid, 'confidence': 'medium'},
                  {'action': 'project', 'project_id': self.pid},                  # an older pass: no confidence
                  {'action': 'archive', 'confidence': 'high'},
                  {'action': 'project', 'project_id': 'p_gone', 'confidence': 'high'}):
            self.suggest(**a)
            self.assertEqual(AF.tick(self.store, self.b, now=X.NOW), [], a)
        self.assertIsNone(self.issue(self.build())['project_id'])

    def test_no_suggestion_starts_one_ai_pass_per_hour(self):
        self.nudge(X.NOW - AF.WAIT_S)
        calls = []
        start = lambda st, b, cfg, binary: calls.append(binary) or (True, '')   # noqa: E731
        AF.tick(self.store, self.b, binary='/bin/claude', now=X.NOW, start=start)
        AF.tick(self.store, self.b, binary='/bin/claude', now=X.NOW + 60, start=start)
        AF.tick(self.store, self.b, binary=None, now=X.NOW + 2 * AF.CLASSIFY_EVERY_S, start=start)
        self.assertEqual(calls, ['/bin/claude'])

    def test_never_without_a_nudge(self):
        self.suggest(action='project', project_id=self.pid, confidence='high')
        CL.record_beat(self.store, {'session': A.LEAD, 'agent': 'antigravity', 'event': 'Stop', 'state': 'idle',
                                    'ts': X.NOW - 3600})
        self.assertEqual(AF.tick(self.store, self.b, now=X.NOW), [])

    def test_hand_placement_and_agent_claims_win(self):
        self.suggest(action='project', project_id=self.pid, confidence='high')
        self.nudge(X.NOW - AF.WAIT_S)
        other = self.store.create_project('Something else')
        self.store.set_issue_project(self.iid, 'inbox')                 # moved back to Unsorted by hand
        self.assertEqual(AF.tick(self.store, self.build(), now=X.NOW), [])
        self.store.set_issue_project(self.iid, None)
        AF.tick(self.store, self.build(), now=X.NOW)                     # filed by the hub
        self.store.set_issue_project(self.iid, other)                    # then the user picks another one
        i = self.issue(self.build())
        self.assertEqual((i['project_id'], i['membership']['source']), (other, 'manual'))
        self.store.set_issue_project(self.iid, None)
        CL.claim(self.store, A.LEAD, requirement='Something else')        # the agent files itself
        i = self.issue(self.build())
        self.assertEqual((i['project_id'], i['membership']['source']), (other, 'agent'))

    def test_undo_returns_it_and_keeps_it_unsorted(self):
        self.suggest(action='project', project_id=self.pid, confidence='high')
        self.nudge(X.NOW - AF.WAIT_S)
        AF.tick(self.store, self.b, now=X.NOW)
        self.assertTrue(AF.undo(self.store, self.iid))
        i = self.issue(self.build())
        self.assertIsNone(i['project_id'])
        self.assertEqual(AF.tick(self.store, self.b, now=X.NOW + AF.WAIT_S), [])
        self.assertFalse(AF.undo(self.store, self.iid))

    def test_stop_nudge_records_when_it_was_sent(self):
        from unittest import mock

        from agent_hub.server import routes_collab as RC
        beat = {'session': A.LEAD, 'agent': 'antigravity', 'event': 'Stop', 'state': 'idle', 'ts': X.NOW}
        with mock.patch.object(RC, '_need_caller'), mock.patch.object(RC.W, 'get_store', return_value=self.store), \
                mock.patch.object(RC, '_board_with', return_value=(self.b, {'issue_id': self.iid})):
            out = RC.hooks_post(None, beat)
            again = RC.hooks_post(None, {**beat, 'ts': X.NOW + 1})
        self.assertIn('link_requirement', out['block'])
        self.assertNotIn('block', again)                                  # once per conversation
        self.assertTrue(CL.beats(self.store)[A.LEAD]['nudged_at'])


if __name__ == '__main__':
    unittest.main()
