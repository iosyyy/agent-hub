"""Task categories (design H1): what kind of work a task is, shown as
the card's left icon and the 类型 chip of a requirement's 子任务 table.

Where a task's category comes from, first hit wins (`category_source` on the board):
  user    picked by hand in the panel (issue.category_by = 'user'): always wins, an agent never overwrites it
  agent   the agent picked it itself (MCP set_meta / `hub meta` / POST /api/v2/claims/meta)
  ai      the inbox AI pass (让 AI 分类, the same button as before) suggested it for a task that had none
  title   a title prefix: [FE] / [前端] / 【后端】 / [QA] …
  repo    the task's repo side: a front-end repo -> frontend, a back-end repo -> backend (same names the web's
          repoSide uses)
  default misc (杂项)
"""
from __future__ import annotations

import re

from .i18n import N_, tr

CATEGORIES = ('pm', 'design', 'data', 'backend', 'frontend', 'qa', 'ops', 'docs', 'research', 'bug', 'refactor',
              'security', 'misc')
LABEL = {'pm': 'PM', 'design': N_('Design'), 'data': N_('Data'), 'backend': N_('Backend'), 'frontend': N_('Frontend'), 'qa': N_('QA'),
         'ops': N_('Ops'), 'docs': N_('Docs'), 'research': N_('Research'), 'bug': N_('Bug fix'), 'refactor': N_('Refactor'), 'security': N_('Security'),
         'misc': N_('Misc')}
SOURCES = ('user', 'agent', 'ai', 'title', 'repo', 'default')

# title prefix words (lower case, inside [] or 【】) -> category
PREFIX = {
    'pm': 'pm', 'prd': 'pm', '产品': 'pm', '需求': 'pm', 'pm task': 'pm',
    'design': 'design', 'ui': 'design', 'ux': 'design', '设计': 'design',
    'ml': 'data', 'data': 'data', 'ai': 'data', '数据': 'data', '算法': 'data', 'machine learning': 'data',
    'be': 'backend', 'backend': 'backend', 'server': 'backend', 'api': 'backend', '后端': 'backend',
    'fe': 'frontend', 'frontend': 'frontend', 'web': 'frontend', 'h5': 'frontend', '前端': 'frontend',
    'qa': 'qa', 'test': 'qa', 'e2e': 'qa', '测试': 'qa',
    'ops': 'ops', 'devops': 'ops', 'deploy': 'ops', 'infra': 'ops', 'ci': 'ops', '运维': 'ops', '部署': 'ops',
    'doc': 'docs', 'docs': 'docs', '文档': 'docs',
    'research': 'research', 'spike': 'research', '调研': 'research',
    'bug': 'bug', 'fix': 'bug', 'hotfix': 'bug', '修复': 'bug', '修 bug': 'bug', 'bugfix': 'bug',
    'refactor': 'refactor', '重构': 'refactor',
    'sec': 'security', 'security': 'security', '安全': 'security',
    'misc': 'misc', 'chore': 'misc', '杂项': 'misc',
}
PREFIX_RX = re.compile(r'^\s*[\[【]\s*([^\]】]{1,20}?)\s*[\]】]')
# the same names as packages/web/src/lib/board.ts repoSide
FRONT = {'h5', 'web', 'front', 'frontend', 'ui', 'app', 'next'}
BACK = {'backend', 'server', 'api', 'data', 'java', 'service', 'worker', 'signer', 'dwh', 'acme-data'}


def valid(cat):
    return cat in CATEGORIES


def from_title(title):
    m = PREFIX_RX.match(title or '')
    return PREFIX.get(' '.join(m.group(1).lower().split())) if m else None


def from_repo(repo):
    r = (repo or '').strip()
    if not r:
        return None
    short = r.rstrip('/').rsplit('/', 1)[-1].lower()
    parts = {short, r.lower(), *re.split(r'[-_./]', short)}
    if parts & BACK:
        return 'backend'
    if parts & FRONT:
        return 'frontend'
    return None


def derive(issue, stored=None, stored_by=None, ai=None):
    """(category, source) for a board issue. stored / stored_by: issue.category / issue.category_by; ai: the inbox
    AI's suggestion for this task, or None."""
    if stored and valid(stored) and stored_by in ('user', 'agent'):
        return stored, stored_by
    if ai and valid(ai):
        return ai, 'ai'
    t = from_title(issue.get('title'))
    if t:
        return t, 'title'
    r = from_repo(issue.get('repo'))
    if r:
        return r, 'repo'
    return 'misc', 'default'


def parse(value):
    """A category from a name or label ('frontend', '前端', 'FE', 'PM' …). Raises ValueError (Chinese)."""
    v = ' '.join(str(value or '').split()).lower()
    if v in CATEGORIES:
        return v
    for k, lab in LABEL.items():
        if v in (lab.lower(), tr(lab, lang_='zh').lower()):     # the label in either language
            return k
    if v in PREFIX:
        return PREFIX[v]
    raise ValueError(tr('category can only be ') + menu())


def menu():
    """'pm (PM) / design (Design) …' for prompts and errors, labels in the interface language."""
    return ' / '.join(tr('{k} ({label})', k=k, label=label(k)) for k in CATEGORIES)


def label(cat):
    """A category's label in the interface language."""
    return tr(LABEL.get(cat, cat))
