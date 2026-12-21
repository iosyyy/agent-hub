# Contributing

Thanks for helping with Agent Hub. This file covers how to set up, what to check before a pull request, and the
rules the project keeps. By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security
problems go through [SECURITY.md](SECURITY.md), not public issues.

## Setup

Requirements: Python 3.11+ (standard library only at runtime), Node 22+, pnpm 10 (`corepack enable`), git.

```sh
git clone https://github.com/iosyyy/agent-hub.git && cd agent-hub
pnpm install
pnpm dev --mock          # front end + the mock API with the bundled fictional data, on free ports
pnpm dev                 # the same against the real backend (bin/hub serve); never uses 18800 / 18801
```

`pip install ruff` (or `brew install ruff`, or `uv`) for the Python lint.

## Workflow

1. Start from the latest `main`: `git fetch origin && git switch -c <type>/<short-name> origin/main`
   (or a worktree: `git worktree add ../agent-hub-wt/<name> -b <type>/<name> main`). One topic per branch; every PR
   targets `main` (no stacked PRs).
2. Open an issue first for anything larger than a fix, so the change is agreed before it is built.
3. Design first for UI: find the approved draft in `design/` and follow it exactly. A gap in the draft is a question
   for the maintainers, not a new design. Change the draft before the code when the look changes.
4. Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `feat(web): …`, `fix(server): …`,
   `test: …`, `docs: …`, `chore: …`, `refactor(ui): …`. Small commits, English messages that say why.
5. Before pushing, run what CI runs (`.github/workflows/ci.yml`):
   ```sh
   pnpm format && pnpm check && pnpm lint && pnpm test && pnpm build && pnpm generate-types:check
   pnpm e2e        # UI changes
   ```
   The Python tests must also pass on a fresh machine: `HOME=$(mktemp -d) python3 -m unittest discover -s tests -t .`
6. API shape changes: update `docs/api-v*.md` and `scripts/api_schema.py`, run `pnpm generate-types`, commit
   `shared/types.ts` with the change.
7. Add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md) for user-visible changes.
8. Open a PR with the template filled in: what changed, why, how it was verified (commands and screenshots for UI),
   and what is left. Feature switches, hidden features or scope changes need the maintainers' explicit agreement and
   must be listed in the PR. The `CI OK` check must be green before a merge.

## Language

The project is written in English: code, comments, docs, tests, fixtures and mock data. User-visible text is
English by default with a Chinese translation:

- Web: `t('English text')`, with the Chinese in `packages/web/src/i18n/zh.ts`.
- Python: `tr('English text')` from `agent_hub/i18n.py`, with the Chinese in `agent_hub/i18n_zh.py`.
- Chinese words the hub must recognise in what agents and users write go in `agent_hub/locale_zh_matchers.py`.

`tests/test_i18n.py` fails on a message without a Chinese entry; `tests/test_no_chinese.py` fails on Chinese anywhere
outside the locale files.

## Reporting bugs and asking for features

Use the issue forms. Leave out tokens, session transcripts and anything else private: Agent Hub reads local agent
sessions, so trim logs before you attach them.

## Releases

Maintainers release by tag; see [RELEASING.md](RELEASING.md).
