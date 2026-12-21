"""Test environment for track E: a temp data dir, temp git repos (with or without origin), the fake runner wired in
through config dispatch.claude_bin / codex_bin, and a hand-made issue row. No network; no real model."""
import json
import os
import subprocess
import time

HERE = os.path.dirname(os.path.abspath(__file__))
FAKE = os.path.join(HERE, 'fake_agent.py')
GIT = ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main',
       '-c', 'commit.gpgsign=false']
ENV_KEYS = ('AGENT_HUB_DATA', 'AGENT_HUB_CLAUDE_BIN', 'AGENT_HUB_CODEX_BIN', 'FAKE_RUNNER_CTL', 'AGENT_HUB_WORKSPACES',
            'AGENT_HUB_GEMINI_BIN')


def read(p):
    with open(p, encoding='utf-8') as fh:
        return fh.read()


def write(p, text):
    with open(p, 'w', encoding='utf-8') as fh:
        fh.write(text)


def git(*args, cwd=None):
    r = subprocess.run(GIT + list(args), cwd=cwd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f'git {args}: {r.stderr}')
    return r.stdout.strip()


def make_repo(root, name, origin=True, branch='main'):
    """A repo at <root>/<name> with one commit; with origin=True it is a clone of a bare <root>/<name>-origin.git."""
    path = os.path.join(root, name)
    if origin:
        bare = os.path.join(root, name + '-origin.git')
        seed = os.path.join(root, name + '-seed')
        git('init', '--bare', '-b', branch, bare)
        git('init', '-b', branch, seed)
        write(os.path.join(seed, 'README.md'), '# test\n')
        git('add', '.', cwd=seed)
        git('commit', '-m', 'init', cwd=seed)
        git('remote', 'add', 'origin', bare, cwd=seed)
        git('push', 'origin', branch, cwd=seed)
        git('clone', bare, path)
    else:
        git('init', '-b', branch, path)
        write(os.path.join(path, 'README.md'), '# local\n')
        git('add', '.', cwd=path)
        git('commit', '-m', 'init', cwd=path)
    return path


# Sample repos (the shipped defaults configure none).
SAMPLE_REPOS = {'acme-h5': {'short': 'h5', 'github': 'acme/acme-h5', 'side': 'frontend'},
                'acme-backend': {'short': 'backend', 'github': 'acme/acme-backend', 'side': 'backend'}}


class Env:
    def __init__(self, tmp, origin=True, caps=None, dispatch=None, repos=None):
        self.tmp = tmp
        self.saved = {k: os.environ.get(k) for k in ENV_KEYS}
        for k in ENV_KEYS:
            os.environ.pop(k, None)
        self.data = os.path.join(tmp, 'data')
        os.makedirs(self.data)
        os.environ['AGENT_HUB_DATA'] = self.data
        self.ctl_dir = os.path.join(tmp, 'ctl')
        os.makedirs(self.ctl_dir)
        self.ctl = os.path.join(self.ctl_dir, 'ctl.json')
        os.environ['FAKE_RUNNER_CTL'] = self.ctl
        self.set_ctl()
        self.template = os.path.join(tmp, 'tpl', 'index.html')
        os.makedirs(os.path.dirname(self.template))
        write(self.template, '<!doctype html><title>progress</title>')
        self.repos_root = os.path.join(tmp, 'repos')
        os.makedirs(self.repos_root)
        self.repo = make_repo(self.repos_root, 'agent-hub', origin=origin)
        rp = {'agent-hub': {'path': self.repo}, **{k: dict(v) for k, v in SAMPLE_REPOS.items()}}
        for k, v in (repos or {}).items():
            rp[k] = {**rp.get(k, {}), **v}
        disp = {'claude_bin': FAKE, 'codex_bin': FAKE, 'progress_template': self.template,
                'caps': caps or {'global': 2, 'per_repo_writer': 1}, 'tick_seconds': 0.2}
        disp.update(dispatch or {})
        self.config = {'repos': rp, 'dispatch': disp,
                       'paths': {'desktop_sessions': os.path.join(tmp, 'none'), 'claude_projects': os.path.join(tmp, 'projects'),
                                 'codex_sessions': os.path.join(tmp, 'none'),
                                 'antigravity': os.path.join(tmp, 'none')},
                       'discovery': {'sources': {'desktop': False, 'codex': False, 'manual': False}},
                       '_claude_agents': []}
        self.write_config()
        from agent_hub.store import Store
        self.store = Store(os.path.join(self.data, 'hub.db'))
        # the store (v2) has issue.repo; older stores did not
        cols = {r[1] for r in self.store.db.execute('PRAGMA table_info(issue)')}
        if 'repo' not in cols:
            self.store.db.execute('ALTER TABLE issue ADD COLUMN repo TEXT')
        self.add_issue('i_hand_1', 'HUB-7', 'Add a sentence to the README')

    def write_config(self):
        with open(os.path.join(self.data, 'config.json'), 'w') as fh:
            json.dump(self.config, fh)

    def set_ctl(self, **kw):
        with open(self.ctl, 'w') as fh:
            json.dump(kw, fh)

    def add_issue(self, iid, key, title, project_id=None, repo='agent-hub'):
        self.store.db.execute('INSERT OR REPLACE INTO issue(id, key, title, project_id, repo, created_by, created_at) '
                              "VALUES (?,?,?,?,?,'user',?)", (iid, key, title, project_id, repo, time.time()))

    def calls(self):
        p = os.path.join(self.ctl_dir, 'calls.jsonl')
        if not os.path.exists(p):
            return []
        return [json.loads(x) for x in read(p).splitlines() if x.strip()]

    def release(self, name='go'):
        p = os.path.join(self.ctl_dir, name)
        write(p, '')
        return p

    def wait_path(self, name='go'):
        return os.path.join(self.ctl_dir, name)

    def close(self):
        import sys

        from agent_hub import dispatch as D
        # stop every loaded copy's scheduler (tests import the module once, but a stub swap can leave a second copy)
        mods = {id(m): m for m in (D, sys.modules.get('agent_hub.dispatch')) if getattr(m, 'stop_scheduler', None)}
        for m in mods.values():
            m.stop_scheduler(timeout=30)
        try:
            for r in D.list_runs():
                if r['state'] in ('queued', 'starting', 'running'):
                    D.stop(r['id'])
        except Exception:
            pass
        for m in mods.values():
            t = m._sched.get('thread')
            assert t is None or not t.is_alive(), 'dispatch scheduler still running after Env.close()'
        self.store.close()
        D._stores.clear()
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def wait_for(pred, timeout=15, tick=True):
    from agent_hub import dispatch as D
    end = time.time() + timeout
    while time.time() < end:
        if tick:
            D.tick()
        v = pred()
        if v:
            return v
        time.sleep(0.05)
    raise AssertionError('timed out waiting')


def pid_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    # a zombie child of the test process still answers kill(0); ask ps for its state
    r = subprocess.run(['ps', '-o', 'stat=', '-p', str(pid)], capture_output=True, text=True)
    return bool(r.stdout.strip()) and not r.stdout.strip().startswith('Z')
