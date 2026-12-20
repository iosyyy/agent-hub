"""Codex-drawn space logos are checked before they are served (2026-12-20)."""
import unittest

from agent_hub import logo_gen as L

OK = '<svg viewBox="0 0 64 64" width="64" height="64"><rect width="64" height="64" rx="14" fill="#3b82f6"/><path d="M20 44 32 18l12 26z" fill="#fff"/></svg>'


class CleanSvg(unittest.TestCase):
    def test_takes_the_svg_out_of_a_reply_and_adds_xmlns(self):
        out = L.clean_svg('Here it is:\n```svg\n' + OK + '\n```')
        self.assertTrue(out.startswith('<svg xmlns="http://www.w3.org/2000/svg"'))

    def test_refuses_scripts_handlers_and_external_refs(self):
        for bad in ('<svg><script>alert(1)</script></svg>', '<svg onload="x()"></svg>',
                    '<svg><image href="https://x/y.png"/></svg>', '<svg><a href="javascript:x"/></svg>',
                    '<svg><foreignObject/></svg>', '<svg><style>@import "x"</style></svg>', 'no svg here'):
            self.assertIsNone(L.clean_svg(bad), bad)

    def test_allows_internal_references(self):
        self.assertIsNotNone(L.clean_svg('<svg><defs><path id="p"/></defs><use href="#p"/></svg>'))

    def test_tests_never_start_codex(self):
        self.assertFalse(L.ensure_async('ZZTEST', 'x'))


if __name__ == '__main__':
    unittest.main()


class QuietRun(unittest.TestCase):
    def test_hooks_ignore_the_hubs_own_runs(self):
        import os

        from agent_hub import hooks
        os.environ['AGENT_HUB_QUIET_RUN'] = '1'
        try:
            self.assertEqual(hooks.run('codex', 'SessionStart', '{"session_id": "x"}', port=1), '')
        finally:
            del os.environ['AGENT_HUB_QUIET_RUN']
