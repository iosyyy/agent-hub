#!/bin/sh
# Installs Agent Hub from a GitHub Release: no Node, no build. Run it again to update.
#
#   curl -fsSL https://raw.githubusercontent.com/iosyyy/agent-hub/main/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/iosyyy/agent-hub/main/install.sh | sh -s -- 0.3.0    # that version
#
# Writes ~/.local/share/agent-hub/<version>/ and starts the hub on http://127.0.0.1:18800. Agents' settings are not
# touched: `hub agents install` does that, after showing you the changes.
set -eu

main() {
  repo=https://github.com/iosyyy/agent-hub
  fail() { echo "agent-hub: $*" >&2; exit 1; }

  case "$(uname -s)" in Darwin | Linux) ;; *) fail "macOS or Linux only" ;; esac
  for x in curl tar python3; do command -v "$x" >/dev/null 2>&1 || fail "$x is needed"; done
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' ||
    fail "Python 3.11 or newer is needed; python3 is $(python3 -c 'import platform; print(platform.python_version())')"

  v=${1:-}
  if [ -z "$v" ]; then
    # /releases/latest redirects to /releases/tag/vX.Y.Z
    v=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$repo/releases/latest") || fail "no release found at $repo"
    case "$v" in */tag/*) v=${v##*/} ;; *) fail "no release yet at $repo/releases" ;; esac
  fi
  v=${v#v}
  case "$v" in [0-9]*.[0-9]*.[0-9]*) ;; *) fail "not a version: $v" ;; esac
  case "$v" in *[!0-9A-Za-z.+-]*) fail "not a version: $v" ;; esac

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' INT TERM
  echo "Agent Hub $v: downloading"
  for f in "agent-hub-$v-src.tar.gz" "agent-hub-$v-web.tar.gz" SHA256SUMS; do
    curl -fsSL -o "$tmp/$f" "$repo/releases/download/v$v/$f" || fail "could not download $f"
  done
  if command -v sha256sum >/dev/null 2>&1; then sum=sha256sum; else sum='shasum -a 256'; fi
  for f in "agent-hub-$v-src.tar.gz" "agent-hub-$v-web.tar.gz"; do
    want=$(awk -v f="$f" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")
    got=$($sum "$tmp/$f" | awk '{ print $1 }')
    [ -n "$want" ] && [ "$want" = "$got" ] || fail "checksum of $f does not match; nothing installed"
  done

  tar -xzf "$tmp/agent-hub-$v-src.tar.gz" -C "$tmp"
  tar -xzf "$tmp/agent-hub-$v-web.tar.gz" -C "$tmp"
  mv "$tmp/out" "$tmp/agent-hub-$v/web-dist"       # the built web app: `hub install` takes it as it is
  python3 "$tmp/agent-hub-$v/bin/hub" install
  hub="$HOME/.local/share/agent-hub/current/bin/hub"
  "$hub" ensure

  echo
  echo "Next, let your agents report in (shows the changes, writes nothing):"
  echo "  $hub agents install --claude --codex --dry-run"
}

main "$@" # in one piece: a download cut short runs nothing
