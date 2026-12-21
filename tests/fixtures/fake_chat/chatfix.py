"""Test environment for track K (chat): a temp data dir and HOME, a plain work dir, the fake CLI wired in through
config dispatch.claude_bin / codex_bin, transcripts under a temp projects dir and Codex rollouts under a temp sessions
dir. No network; no real model."""
import json
import os
import time

HERE = os.path.dirname(os.path.abspath(__file__))
FAKE = os.path.join(HERE, 'fake_chat.py')
ENV_KEYS = ('AGENT_HUB_DATA', 'AGENT_HUB_CLAUDE_BIN', 'AGENT_HUB_CODEX_BIN', 'FAKE_CHAT_CTL', 'FAKE_CHAT_PROJECTS',
            'FAKE_CODEX_SESSIONS', 'HOME', 'CLAUDECODE')


class Env:
    def __init__(self, tmp, chat=None, dispatch=None):
        self.saved = {k: os.environ.get(k) for k in ENV_KEYS}
        self.tmp = os.path.realpath(tmp)
        tmp = self.tmp
        self.data = os.path.join(tmp, 'data')
        os.makedirs(self.data)
        self.home = os.path.join(tmp, 'home')
        os.makedirs(self.home)
        self.projects = os.path.join(tmp, 'projects')
        self.codex_sessions = os.path.join(tmp, 'codex')
        os.makedirs(self.projects)
        os.makedirs(self.codex_sessions)
        self.ctl_dir = os.path.join(tmp, 'ctl')
        os.makedirs(self.ctl_dir)
        self.ctl = os.path.join(self.ctl_dir, 'ctl.json')
        self.set_ctl()
        self.work = os.path.join(tmp, 'work')
        os.makedirs(self.work)
        os.environ.update({'AGENT_HUB_DATA': self.data, 'FAKE_CHAT_CTL': self.ctl, 'FAKE_CHAT_PROJECTS': self.projects,
                           'FAKE_CODEX_SESSIONS': self.codex_sessions, 'HOME': self.home,
                           'CLAUDECODE': '1'})            # the hub's own session marker must not reach the chat
        os.environ.pop('AGENT_HUB_CLAUDE_BIN', None)
        os.environ.pop('AGENT_HUB_CODEX_BIN', None)
        disp = {'claude_bin': FAKE, 'codex_bin': FAKE, 'budget_usd': 3, 'max_budget_usd': 20,
                'permission_mode': 'acceptEdits',
                'profiles': {'opus': {'runner': 'claude-print', 'model': 'claude-opus-5-5', 'label': 'Opus'},
                             'codex': {'runner': 'codex-exec', 'model': 'gpt-6.3-astra', 'label': 'Codex'}},
                'default_profile': 'opus'}
        disp.update(dispatch or {})
        ch = {'idle_close_s': 600, 'keepalive_s': 15, 'interrupt_grace_s': 2}
        ch.update(chat or {})
        self.config = {'repos': {'agent-hub': {'short': 'agent-hub', 'path': self.work}}, 'dispatch': disp, 'chat': ch,
                       'paths': {'desktop_sessions': os.path.join(tmp, 'none'), 'claude_projects': self.projects,
                                 'codex_sessions': self.codex_sessions,
                                 'antigravity': os.path.join(tmp, 'no-antigravity')},
                       'discovery': {'sources': {'desktop': False, 'claude_cli': False, 'codex': False,
                                                 'manual': False, 'progress_dirs': False}},
                       '_claude_agents': []}
        self.write_config()
        from agent_hub.store import Store
        self.store = Store(os.path.join(self.data, 'hub.db'))
        self.store.db.execute("INSERT OR REPLACE INTO issue(id, key, title, created_by, created_at) "
                              "VALUES ('i_chat_1','HUB-9','Chat task','user',?)", (time.time(),))

    def write_config(self):
        with open(os.path.join(self.data, 'config.json'), 'w') as fh:
            json.dump(self.config, fh)

    def set_ctl(self, **kw):
        with open(self.ctl, 'w') as fh:
            json.dump(kw, fh)

    def calls(self):
        p = os.path.join(self.ctl_dir, 'calls.jsonl')
        if not os.path.exists(p):
            return []
        with open(p) as fh:
            return [json.loads(x) for x in fh if x.strip()]

    def stdin_lines(self):
        p = os.path.join(self.ctl_dir, 'stdin.jsonl')
        if not os.path.exists(p):
            return []
        with open(p) as fh:
            return [json.loads(x) for x in fh if x.strip()]

    def close(self):
        from agent_hub import chat
        chat.reset()
        self.store.close()
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def wait_for(pred, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        v = pred()
        if v:
            return v
        time.sleep(0.02)
    raise AssertionError('timed out waiting')


def drain(sub, until, timeout=10):
    """Events from a subscription until one satisfies until(ev); returns them all."""
    got = []
    end = time.time() + timeout
    while time.time() < end:
        ev = sub.get(timeout=max(0.01, end - time.time()))
        if ev is None:
            continue
        got.append(ev)
        if until(ev):
            return got
    raise AssertionError(f'timed out; got {got}')
