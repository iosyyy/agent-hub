#!/usr/bin/env python3
"""Forwarder for scripts and hooks that still call a standalone `hub.py` (`hub.py ensure / register / live / check …`):
copy it to the old location and they reach the installed Agent Hub without changing a line.

Runs, with the same arguments, the first that exists:
  1. $AGENT_HUB_HOME/bin/hub  (AGENT_HUB_HOME = an install dir; a path to a `hub` file also works)
  2. ~/.local/share/agent-hub/current/bin/hub   (made by `bin/hub install`)
  3. the repo's bin/hub: next to this file (shim/../bin/hub), else ~/code/agent-hub/bin/hub
"""
import os
import sys


def candidates():
    home = os.environ.get('AGENT_HUB_HOME')
    if home:
        home = os.path.expanduser(home)
        yield home if os.path.isfile(home) else os.path.join(home, 'bin', 'hub')
    yield os.path.expanduser('~/.local/share/agent-hub/current/bin/hub')
    yield os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), 'bin', 'hub')
    yield os.path.expanduser('~/code/agent-hub/bin/hub')


def main():
    for target in candidates():
        if os.path.isfile(target):
            os.execv(sys.executable, [sys.executable, target] + sys.argv[1:])
    sys.exit('agent hub is not installed: run bin/hub install in ~/code/agent-hub')


if __name__ == '__main__':
    main()
