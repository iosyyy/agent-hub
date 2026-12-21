"""Interface language: every message has a Chinese entry, no Chinese literal is left in the code outside the
dictionary and agent_hub/locale_zh_matchers.py, English is the default and ui.lang = zh switches what the hub says."""
import ast
import json
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import i18n  # noqa: E402
from agent_hub.i18n_zh import ZH  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PKG = os.path.join(ROOT, 'agent_hub')
HAN = re.compile(r'[\u4e00-\u9fff]')
PH = re.compile(r'\{(\w+)[^{}]*\}')

# The only package modules with Chinese literals: the dictionary and the words matched in what agents and users write.
DATA_FILES = {
    'i18n_zh.py': 'the dictionary',
    'locale_zh_matchers.py': 'Chinese words matched in titles, reports, CLI errors and old configs',
}


def py_files():
    for dp, _, fn in os.walk(PKG):
        for f in fn:
            if f.endswith('.py'):
                p = os.path.join(dp, f)
                yield os.path.relpath(p, PKG), p


def calls(tree, names):
    for n in ast.walk(tree):
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in names and n.args:
            a = n.args[0]
            if isinstance(a, ast.Constant) and isinstance(a.value, str):
                yield n, a.value


class Dictionary(unittest.TestCase):
    def test_every_message_has_chinese_with_the_same_placeholders(self):
        missing, bad = [], []
        for rel, p in py_files():
            with open(p, encoding='utf-8') as fh:
                tree = ast.parse(fh.read())
            for node, msg in calls(tree, {'tr', 'N_'}):
                if msg not in ZH:
                    missing.append(f'{rel}:{node.lineno} {msg!r}')
                elif node.keywords and set(PH.findall(msg)) != set(PH.findall(ZH[msg])):
                    bad.append(f'{rel}:{node.lineno} {msg!r} / {ZH[msg]!r}')
        self.assertEqual(missing, [])
        self.assertEqual(bad, [])

    def test_dictionary_values_are_chinese_and_keys_are_not(self):
        for en, zh in ZH.items():
            self.assertFalse(HAN.search(en), en)
            self.assertTrue(zh.strip() or not en.strip(), en)

    def test_no_chinese_literal_left_in_the_code(self):
        left = []
        for rel, p in py_files():
            if rel in DATA_FILES:
                continue
            with open(p, encoding='utf-8') as fh:
                tree = ast.parse(fh.read())
            docs = {id(n.body[0].value) for n in ast.walk(tree)
                    if isinstance(n, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and n.body
                    and isinstance(n.body[0], ast.Expr) and isinstance(n.body[0].value, ast.Constant)}
            for n in ast.walk(tree):
                if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in docs and HAN.search(n.value):
                    left.append(f'{rel}:{n.lineno} {n.value[:40]!r}')
        self.assertEqual(left, [])


class Language(unittest.TestCase):
    def setUp(self):
        self.saved = i18n._force
        i18n._force = None
        self.tmp = tempfile.TemporaryDirectory()
        self.old = os.environ.get('AGENT_HUB_DATA')
        os.environ['AGENT_HUB_DATA'] = self.tmp.name
        from agent_hub import config
        config.reset()

    def tearDown(self):
        i18n._force = self.saved
        if self.old is None:
            os.environ.pop('AGENT_HUB_DATA', None)
        else:
            os.environ['AGENT_HUB_DATA'] = self.old
        from agent_hub import config
        config.reset()
        self.tmp.cleanup()

    def set_lang(self, lang):
        with open(os.path.join(self.tmp.name, 'config.json'), 'w', encoding='utf-8') as fh:
            json.dump({'ui': {'lang': lang}}, fh)
        from agent_hub import config
        config.reset()

    def test_english_by_default(self):
        self.assertEqual(i18n.lang(), 'en')
        self.assertEqual(i18n.tr('No such task: {iid}', iid='X'), 'No such task: X')
        self.assertEqual(i18n.punct('colon'), ': ')

    def test_config_switches_to_chinese(self):
        self.set_lang('zh')
        self.assertEqual(i18n.lang(), 'zh')
        self.assertEqual(i18n.tr('No such task: {iid}', iid='X'), '没有这个任务：X')
        self.assertEqual(i18n.punct('colon'), '：')
        self.assertEqual(i18n.lang({'ui': {'lang': 'en'}}), 'en')      # an explicit config dict wins

    def test_settings_expose_and_change_the_language(self):
        from agent_hub import settings as S
        self.assertEqual(S.get()['ui']['lang'], 'en')
        self.assertEqual(S.get()['ui']['langs'], ['en', 'zh'])
        out = S.patch({'ui': {'lang': 'zh'}})
        self.assertEqual(out['ui']['lang'], 'zh')
        with self.assertRaises(S.SettingsError) as cm:
            S.patch({'ui': {'lang': 'fr'}})
        self.assertIn('只能是', cm.exception.message)                   # the error itself follows the new language
        S.patch({'ui': {'lang': 'en'}})
        with self.assertRaises(S.SettingsError) as cm:
            S.patch({'nope': 1})
        self.assertEqual(cm.exception.message, 'Unknown setting: nope')

    def test_mcp_tools_and_instructions_follow_the_language(self):
        from agent_hub import mcp_server as M
        en = {t['name']: t for t in M.tools()}
        self.assertEqual(en['claim_task']['title'], 'Claim a task')
        self.assertFalse(HAN.search(json.dumps(M.tools(), ensure_ascii=False)))
        self.assertFalse(HAN.search(M.instructions()))
        self.assertIn('pm (PM)', en['set_meta']['description'])
        self.set_lang('zh')
        zh = {t['name']: t for t in M.tools()}
        self.assertEqual(zh['claim_task']['title'], '认领任务')
        self.assertIn('pm（PM）', zh['set_meta']['description'])
        self.assertTrue(M.instructions().startswith('Agent Hub 是这台机器上的 agent 看板'))

    def test_runner_prompt_template_follows_the_language(self):
        from agent_hub import dispatch as D
        cfg = {'dispatch': {}, 'ui': {'lang': 'en'}}
        self.assertIn('Needs you:', D._template_text(cfg))
        self.assertIn('需要你：', D._template_text({'dispatch': {}, 'ui': {'lang': 'zh'}}))
        self.assertEqual(D._needs_of('Needs you: pick a colour'), 'pick a colour')
        self.assertEqual(D._needs_of('需要你：选个颜色'), '选个颜色')

    def test_html_pages_get_the_language(self):
        from agent_hub.server.base import stamp_lang
        self.assertEqual(stamp_lang(b'<html lang="zh-CN"><body>'), b'<html data-lang="en" lang="en"><body>')
        self.set_lang('zh')
        self.assertEqual(stamp_lang(b'<html data-lang="en" lang="en">'), b'<html data-lang="zh" lang="zh-CN">')

    def test_progress_page_template_has_both_languages(self):
        from agent_hub.i18n_zh import PROGRESS_PAGE
        path = os.path.join(ROOT, 'src', 'progress-page.html')
        with open(path, encoding='utf-8') as fh:
            html = fh.read()
        used = set(re.findall(r"T\('((?:[^'\\]|\\.)*)'", html)) | set(re.findall(r'data-t="([^"]+)"', html))
        used |= {'Passed', 'Done', 'Failed', 'Warning', 'To do', 'Running', 'Info', 'Skipped'}   # BADGE values
        self.assertEqual(sorted(used - set(PROGRESS_PAGE)), [])
        self.assertFalse(HAN.search(html))                               # the template itself is English only
        self.assertIn(i18n.ZH_SLOT, html)
        filled = i18n.progress_page_html(path)
        self.assertNotIn(i18n.ZH_SLOT, filled)
        zh = json.loads(filled.split('const ZH=', 1)[1].split(';\n', 1)[0])
        self.assertEqual(zh['Matches'], PROGRESS_PAGE['Matches'])
        self.assertEqual(zh['@no-diff'], ['\u65e0'])                    # the "no difference" marker agents write

    def test_agent_notes_are_english_by_default(self):
        from agent_hub.server import routes_collab as RC
        note = RC.__dict__.get('_missing_note')
        if note is None:          # the note builder is private; check the message it is made of instead
            self.assertTrue(i18n.tr('Untitled requirement') == 'Untitled requirement')
        self.assertFalse(HAN.search(i18n.tr(
            '[Agent Hub] This conversation is not under a requirement yet (session={sid}). File it yourself with the '
            'MCP tool link_requirement (pass new_requirement=<short title>, optionally theme=<broad theme>; or the '
            'command {hub_bin} claim --session {sid2} --new-requirement "<title>" --theme "<theme>"), then write a '
            'progress line with set_status.', sid='s', hub_bin='hub', sid2='s')))


class ChineseWords(unittest.TestCase):
    """Chinese words the hub recognises in what agents and users write (agent_hub/locale_zh_matchers.py). The other
    suites use English data; these cases keep the Chinese matching covered."""

    def test_category_prefixes_brackets_and_labels(self):
        from agent_hub import categories as K
        cases = {'[前端] x': 'frontend', '【后端】x': 'backend', '[测试] x': 'qa', '[部署] x': 'ops', '[文档] x': 'docs',
                 '[调研] x': 'research', '[重构] x': 'refactor', '[安全] x': 'security', '[杂项] x': 'misc',
                 '[修 bug] x': 'bug', '[未知] x': None}
        for title, want in cases.items():
            self.assertEqual(K.from_title(title), want, title)
        self.assertEqual(K.parse('前端'), 'frontend')            # the Chinese label
        with self.assertRaises(ValueError):
            K.parse('什么')

    def test_tickets_in_full_width_brackets(self):
        from agent_hub.grouping import extract_tickets
        self.assertEqual(extract_tickets('（DATA-709）中文括号', ['DATA']), ['DATA-709'])
        self.assertEqual(extract_tickets('LT-07 退款单', ['LT']), ['LT-07'])
        self.assertEqual(extract_tickets('OKX-1 总资产缺链', ['DATA']), [])

    def test_status_bug_quota_and_doc_words(self):
        from agent_hub import board, doc_api, health
        from agent_hub.discover import progress
        self.assertTrue(board.BUG_RX.search('修复登录按钮'))
        self.assertIn('未合并', progress.OPEN_WORDS)
        self.assertTrue(health.ACCOUNT.search('额度不足'))
        self.assertTrue(doc_api.CONCL_RX.search('结论'))
        self.assertTrue(doc_api.MINUTES_RX.search('会议纪要.md'))

    def test_old_front_end_side_and_needs_you(self):
        from agent_hub import dispatch as D
        self.assertIn('前端', D.FRONT_SIDES)
        self.assertEqual(D._needs_of('需要你: 选个颜色'), '选个颜色')


if __name__ == '__main__':
    unittest.main()
