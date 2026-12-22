import unittest
from agent_hub.board import collapse_codex_oneoffs, ONEOFF_ID


def issue(iid, source='codex', branch='', column='done', project=None, locked=False, last=1.0):
    return {'id': iid, 'title': iid, 'project_id': project, 'column': column, 'kept': False, 'archived': False,
            'membership': {'source': 'inbox', 'evidence': '', 'locked': locked}, 'last_at': last,
            'workspaces': [{'source': source, 'branch': branch, 'last_at': last}]}


class OneOff(unittest.TestCase):
    def test_folds_finished_unfiled_branchless_codex_runs(self):
        a, b = issue('a', last=2), issue('b', last=3)
        keep = [issue('run', column='running'), issue('br', branch='feat/x'), issue('filed', project='p_X'),
                issue('lock', locked=True), issue('desk', source='desktop')]
        out = collapse_codex_oneoffs([a, b] + keep)
        card = next(i for i in out if i['id'] == ONEOFF_ID)
        self.assertEqual(card['collapsed']['count'], 2)
        self.assertEqual(card['title'], 'One-off Codex runs · 2')
        self.assertEqual({i['id'] for i in out} - {ONEOFF_ID}, {i['id'] for i in keep})

    def test_a_single_run_is_left_alone(self):
        a = issue('a')
        self.assertEqual(collapse_codex_oneoffs([a]), [a])


if __name__ == '__main__':
    unittest.main()


class FoldedWrites(unittest.TestCase):
    """PATCH /api/v2/issues/i_codex_oneoff archives (or files) every folded run; other fields are refused."""

    def setUp(self):
        from unittest import mock
        from agent_hub.server import writes as W
        self.W = W
        self.calls = []
        board = {'issues': [{'id': ONEOFF_ID, 'collapsed': {'count': 2, 'issue_ids': ['a', 'b']}}]}
        self.p = [mock.patch.object(W, 'get_board', return_value=board), mock.patch.object(W, 'invalidate'),
                  mock.patch.object(W, 'get_store'), mock.patch.object(W, '_need_issue'),
                  mock.patch.object(W, '_wrap_store', side_effect=lambda fn, iid, *a, **k: self.calls.append((iid, a, k)))]
        for x in self.p:
            x.start()

    def tearDown(self):
        for x in self.p:
            x.stop()

    def test_archive_reaches_every_folded_run(self):
        self.assertEqual(self.W.patch_issue(ONEOFF_ID, {'archived': True}), {'issue_id': ONEOFF_ID, 'count': 2})
        self.assertEqual([c[0] for c in self.calls], ['a', 'b'])
        self.assertTrue(all(c[2] == {'archived': True} for c in self.calls))

    def test_other_fields_are_refused(self):
        with self.assertRaises(self.W.WriteError) as e:
            self.W.patch_issue(ONEOFF_ID, {'title': 'x'})
        self.assertIn('as a whole', str(e.exception.args[-1]) + str(getattr(e.exception, 'msg', '')))
        self.assertEqual(self.calls, [])


class InboxSuggestsArchiving(unittest.TestCase):
    """The folded card is one row of Unsorted with a ready "archive" suggestion (design R2)."""

    def test_the_folded_card_gets_a_high_confidence_archive_suggestion(self):
        import os
        import tempfile

        from agent_hub import board as B
        from agent_hub.model import SessionRecord
        from agent_hub.store import Store
        now = 1_800_000_000.0
        with tempfile.TemporaryDirectory() as d:
            cfg = {'_now': now, 'data_dir': d, 'repos': {}, 'ticket_prefixes': []}
            st = Store(os.path.join(d, 'hub.db'))
            try:
                recs = [SessionRecord(source='codex', native_id=f'c{n}', title=f'Review change {n}', state='done',
                                      state_guessed=True, last_at=now - 3600 * n, root_native_id=f'c{n}')
                        for n in (1, 2, 3)]
                b = B.build(cfg, store=st, records=recs, health=[])
                self.assertEqual([i['id'] for i in b['issues']], [ONEOFF_ID])
                self.assertEqual(b['inbox_suggestions'], [
                    {'issue_id': ONEOFF_ID, 'project_id': '', 'action': 'archive', 'confidence': 'high',
                     'evidence': 'No branch, no follow-up · last 7 days'}])
                one = B.build(cfg, store=st, records=recs[:1], health=[])     # nothing folded: nothing suggested
                self.assertEqual(one['inbox_suggestions'], [])
            finally:
                st.close()
