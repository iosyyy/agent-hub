"""The PRs of hub runs. A dispatched agent works on its own `hub/…` branch; once that branch is on origin its PR belongs
to the run, whoever opened it (the agent, the Git tab, a plan). The URLs are kept in the run (`prs`), so the board shows
the PR on the task like any other conversation's; its state comes from the board's own PR cache.

tick() runs in the server's background loop: `gh` is asked only for runs whose branch was pushed and has no PR yet.
"""
from __future__ import annotations

import os
import time

from . import gitops as G
from . import runs as R
from . import workspace_ops as W

LOOK_S = 7 * 86400          # a run older than this is not looked at any more
ASK_EVERY_S = 60

_asked = {}


def add(store, run_id, url):
    """Notes a PR of this run. True when it was new."""
    run = R.get(store, run_id)
    if not run or not url or url in (run.get('prs') or []):
        return False
    R.update(store, run_id, prs=[*(run.get('prs') or []), url])
    store._bump()
    return True


def branches(run):
    """[(directory, branch)] of the run's own branches."""
    return [(e['worktree'], e['branch']) for e in W.run_repos(run)
            if (e.get('branch') or '').startswith('hub/') and e.get('worktree') and os.path.isdir(e['worktree'])]


def pushed(d, branch):
    return G.git(d, 'rev-parse', '--verify', '--quiet', f'refs/remotes/origin/{branch}').returncode == 0


def tick(store, now=None):
    now = now or time.time()
    n = 0
    for run in R.all_runs(store):
        if run.get('deleted_at') or run['state'] in ('queued', 'starting') or now - float(run.get('updated_at') or 0) > LOOK_S:
            continue
        own = branches(run)
        if len(run.get('prs') or []) >= len(own):
            continue
        for d, b in own:
            if now - _asked.get((run['id'], b), 0) < ASK_EVERY_S or not pushed(d, b):
                continue
            _asked[(run['id'], b)] = now
            pr = G.pr_for_branch(d, b, ttl=0)
            if pr and pr.get('url') and add(store, run['id'], pr['url']):
                n += 1
    return n
