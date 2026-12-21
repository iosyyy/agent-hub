"""The project is written in English: no CJK character in any tracked file outside the Chinese locale files.

Chinese is allowed only where it is the point: the interface dictionary, the Chinese runner prompt, the Chinese README,
the words matched in what agents and users write, the web dictionary, and the test that covers them.
"""
import os
import re
import subprocess
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# CJK ideographs, CJK punctuation, full-width forms, kana and hangul.
CJK = re.compile('[\u2e80-\u2fdf\u3000-\u30ff\u3100-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]')

ALLOWED = {
    'agent_hub/i18n_zh.py',             # interface text in Chinese
    'agent_hub/locale_zh_matchers.py',  # Chinese words matched in agent / user text
    'config/runner-prompt.zh.md',       # the runner prompt for ui.lang = zh
    'README.zh-CN.md',
    'packages/web/src/i18n/zh.ts',      # the web app's Chinese dictionary
    'packages/web/src/i18n/zh-data.ts', # Chinese words agents write in data (title prefixes, theme names)
    'tests/test_i18n.py',               # covers the Chinese side
    'docs/copy-style.md',               # the copy rules and glossary, in both languages
    'docs/copy-changes.md',             # before / after table of the copy, in both languages
}
SKIPPED_PREFIXES = ()


def tracked_files():
    out = subprocess.run(['git', 'ls-files', '-z'], cwd=ROOT, capture_output=True, check=True).stdout
    return [p for p in out.decode('utf-8').split('\0') if p]


class NoChinese(unittest.TestCase):
    def test_no_cjk_outside_the_locale_files(self):
        try:
            files = tracked_files()
        except (OSError, subprocess.CalledProcessError):
            self.skipTest('not a git checkout')
        found = []
        for rel in files:
            if rel in ALLOWED or rel.startswith(SKIPPED_PREFIXES):
                continue
            path = os.path.join(ROOT, rel)
            if not os.path.isfile(path):
                continue
            try:
                with open(path, encoding='utf-8') as fh:
                    text = fh.read()
            except (UnicodeDecodeError, OSError):
                continue                                    # binary files (images, fonts)
            for n, line in enumerate(text.splitlines(), 1):
                if CJK.search(line):
                    found.append(f'{rel}:{n}: {line.strip()[:80]}')
        self.assertEqual(found, [], 'Chinese text outside the locale files:\n' + '\n'.join(found[:50]))

    def test_allowlist_entries_exist(self):
        try:
            files = set(tracked_files())
        except (OSError, subprocess.CalledProcessError):
            self.skipTest('not a git checkout')
        missing = [p for p in ALLOWED if p not in files and not p.startswith(SKIPPED_PREFIXES)]
        self.assertEqual(missing, [])


if __name__ == '__main__':
    unittest.main()
