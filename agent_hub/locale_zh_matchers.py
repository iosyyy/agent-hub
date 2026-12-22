"""Chinese words the hub must recognise in text that agents and users write.

This is data, not interface text: the hub reads titles, progress reports, CLI errors and repo settings written in
either language, so these words are matched alongside their English equivalents. Interface text lives in
agent_hub/i18n_zh.py. This module and the dictionary are the only Python files allowed to contain Chinese
(tests/test_no_chinese.py).
"""
from __future__ import annotations

# Title prefix words inside [] or 【】 (lower case) -> category (agent_hub.categories.PREFIX).
CATEGORY_PREFIX = {
    '产品': 'pm', '需求': 'pm',
    '设计': 'design',
    '数据': 'data', '算法': 'data',
    '后端': 'backend',
    '前端': 'frontend',
    '测试': 'qa',
    '运维': 'ops', '部署': 'ops',
    '文档': 'docs',
    '调研': 'research',
    '修复': 'bug', '修 bug': 'bug',
    '重构': 'refactor',
    '安全': 'security',
    '杂项': 'misc',
}
# Full-width brackets around a title prefix: 【后端】.
BRACKET_OPEN = '【'
BRACKET_CLOSE = '】'

# Bug words in task titles (agent_hub.board.BUG_RX), as a regex alternation.
BUG_WORDS_RX = '修复|报错|故障'

# Status words agents write in progress reports that mean "still open" (PR not merged, to do).
OPEN_WORDS = ('未合并', '待合并', '已提', '待做')

# repos.<name>.side values older configs carry for a UI repo.
FRONT_SIDES = ('前端',)

# The marker the Chinese runner prompt asks for when an agent needs the user (config/runner-prompt.zh.md).
NEEDS_YOU = '需要你'
# Full-width colon that may follow it.
COLON = '：'

# Words in a doc heading that mark a conclusion section (agent_hub.doc_api.CONCL_RX), as a regex alternation.
CONCLUSION_WORDS_RX = '结论|决定|决策|共识|定论|结果|总结'
# Word in a file name that marks meeting minutes.
MINUTES_WORD_RX = '纪要'

# Generic page titles that say nothing about the doc ("live progress").
GENERIC_TITLES = ('实时进度',)

# Quota / balance words in CLI errors (agent_hub.health.ACCOUNT), as a regex alternation.
QUOTA_WORDS_RX = '额度|余额'

# Separators people type between tags besides a comma.
TAG_SEPARATORS = '，、'

# The "no difference" value agents write in shots/manifest.json (besides none / - / empty).
NO_DIFF_WORDS = ('无',)

# How a finished turn was worded in events recorded before it was renamed (agent_hub.board.TURN_DONE_OLD).
TURN_DONE_OLD = '已完成 · '
