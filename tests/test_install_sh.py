"""install.sh against a local stand-in for GitHub, and what it relies on: a release's built web app, an update without lsof."""
import hashlib
import io
import os
import shutil
import subprocess
import tarfile
import tempfile
from unittest import TestCase, main, mock, skipUnless

from agent_hub.server import cli

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CURL = """#!/bin/sh
o=; p=; for a; do [ "$p" = -o ] && o=$a; p=$a; u=$a; done
case "$u" in
  */releases/latest) printf 'https://github.com/iosyyy/agent-hub/releases/tag/v9.8.7' ;;
  *) cp "$DIST/${u##*/}" "$o" ;;
esac
"""
HUB = """#!/bin/sh
echo "$1 $(cat "$(dirname "$0")/../web-dist/index.html" 2>/dev/null)" >> "$HOME/calls"
"""


@skipUnless(shutil.which('tar') and shutil.which('python3'), 'needs tar and python3')
class InstallShTest(TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dist, self.bin, self.home = (os.path.join(self.tmp.name, x) for x in ('dist', 'bin', 'home'))
        cur = os.path.join(self.home, '.local/share/agent-hub/current/bin')
        for d in (self.dist, self.bin, cur):
            os.makedirs(d)
        self.write(os.path.join(self.bin, 'curl'), CURL)
        # the hub itself is a stand-in: python3 runs the "installer", the installed copy gets `ensure`
        self.write(os.path.join(self.bin, 'python3'), '#!/bin/sh\n[ "$1" = -c ] && exit 0\nexec sh "$@"\n')
        self.write(os.path.join(cur, 'hub'), HUB)
        self.tar('agent-hub-9.8.7-src.tar.gz', {'agent-hub-9.8.7/bin/hub': HUB})
        self.tar('agent-hub-9.8.7-web.tar.gz', {'out/index.html': 'built page'})
        self.sums()

    def write(self, path, text):
        with open(path, 'w', encoding='utf-8') as fh:
            fh.write(text)
        os.chmod(path, 0o700)

    def tar(self, name, files):
        with tarfile.open(os.path.join(self.dist, name), 'w:gz') as t:
            for path, text in files.items():
                info = tarfile.TarInfo(path)
                info.size = len(text.encode())
                info.mode = 0o755
                t.addfile(info, io.BytesIO(text.encode()))

    def sums(self, broken=''):
        lines = []
        for n in sorted(x for x in os.listdir(self.dist) if x.endswith('.gz')):
            with open(os.path.join(self.dist, n), 'rb') as fh:
                h = hashlib.sha256(fh.read()).hexdigest()
            lines.append(f"{'0' * 64 if broken and broken in n else h}  {n}\n")
        self.write(os.path.join(self.dist, 'SHA256SUMS'), ''.join(lines))

    def run_it(self, *args):
        env = {'HOME': self.home, 'DIST': self.dist, 'PATH': self.bin + ':/usr/bin:/bin:/usr/sbin'}
        r = subprocess.run(['sh', os.path.join(ROOT, 'install.sh'), *args], env=env, capture_output=True, text=True, timeout=30)
        calls = os.path.join(self.home, 'calls')
        if not os.path.exists(calls):
            return r, []
        with open(calls, encoding='utf-8') as fh:
            return r, fh.read().splitlines()

    def test_latest_release_is_installed_with_its_web_app(self):
        r, calls = self.run_it()
        self.assertEqual((r.returncode, calls), (0, ['install built page', 'ensure ']), r.stderr)
        self.assertIn('Agent Hub 9.8.7', r.stdout)

    def test_a_wrong_checksum_or_version_installs_nothing(self):
        self.sums(broken='web')
        r, calls = self.run_it('v9.8.7')
        self.assertEqual((r.returncode, calls), (1, []))
        self.assertIn('checksum of agent-hub-9.8.7-web.tar.gz', r.stderr)
        r, calls = self.run_it('1.2.3;x')
        self.assertEqual((r.returncode, calls), (1, []))


class StopWithoutLsofTest(TestCase):
    def test_the_hub_says_its_own_pid(self):
        with mock.patch.object(cli, 'listening_pids', return_value=[]), mock.patch.object(cli.os, 'kill') as kill, \
                mock.patch.object(cli, 'hub_version', return_value={'pid': 4242}), \
                mock.patch.object(cli, 'listening', return_value=False):
            self.assertTrue(cli.stop_port(1))
        kill.assert_called_once_with(4242, cli.signal.SIGTERM)

    def test_a_stranger_on_the_port_is_left_alone(self):
        with mock.patch.object(cli, 'listening_pids', return_value=[]), mock.patch.object(cli.os, 'kill') as kill, \
                mock.patch.object(cli, 'hub_version', return_value=None), mock.patch.object(cli, 'listening', return_value=True):
            self.assertFalse(cli.stop_port(1, wait=0))
        kill.assert_not_called()


if __name__ == '__main__':
    main()
