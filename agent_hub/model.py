"""Shared records. Every discovery adapter returns SessionRecord; the grouper turns them into the board.

Contract fixed by the coordinator (2026-12-18) so the three phase-1 tracks can work in parallel:
  discover/*  -> list[SessionRecord]           (track B)
  store + grouping -> Board (to_json shape in docs/api-v2.md)   (track B)
  server/app.py serves Board.to_json() at GET /api/v2/board     (track A)
  web/ renders it (track C, against web/fixtures/board-v2.json)
"""
from __future__ import annotations
from dataclasses import dataclass, field, asdict
from typing import Optional

SOURCES = ("desktop", "claude-cli", "codex", "antigravity", "manual", "hub-run", "hub-chat")
SESSION_STATES = ("running", "waiting", "idle", "done", "failed", "archived")
COLUMNS = ("todo", "attention", "running", "review", "done")


@dataclass
class PrRef:
    url: str
    repo: str = ""                 # owner/name
    number: int = 0
    title: str = ""
    state: str = ""                # OPEN | MERGED | CLOSED | "" (not read yet)
    draft: bool = False
    ci: dict = field(default_factory=dict)        # {"pass":n,"fail":n,"pending":n,"skipped":n}
    review: str = ""               # APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED | ""
    merge_state: str = ""          # CLEAN | BLOCKED | DIRTY | BEHIND | UNSTABLE | DRAFT | ""
    branch: str = ""
    updated_at: str = ""


@dataclass
class SessionRecord:
    """One agent conversation, whatever produced it. Only whitelisted metadata: never message bodies."""
    source: str                    # one of SOURCES
    native_id: str                 # local_… / cli session uuid / codex thread id / antigravity conversation id / manual card id
    title: str
    model: str = ""                # display name, e.g. "Opus 5.5", "gpt-6.3-astra"
    cwd: str = ""
    branch: str = ""
    worktree: str = ""
    state: str = "idle"            # one of SESSION_STATES
    state_guessed: bool = False    # True when the source has no explicit waiting/running signal (CLI, Codex)
    needs: str = ""                # what the agent waits for from the user, if any
    report: str = ""               # latest short report / summary line
    last_at: float = 0.0           # epoch seconds of last activity
    parent_native_id: str = ""
    root_native_id: str = ""
    pid: Optional[int] = None
    context_used: int = 0          # tokens in the last request (input + cache read + cache creation)
    context_window: int = 0
    prs: list = field(default_factory=list)          # list[PrRef]
    progress_dirs: list = field(default_factory=list)  # absolute dirs holding progress.jsonl
    open_url: str = ""             # e.g. claude://claude.ai/epitaxy/<id>
    extra: dict = field(default_factory=dict)

    def to_json(self):
        d = asdict(self)
        return d


@dataclass
class SourceHealth:
    source: str
    ok: bool
    count: int = 0
    note: str = ""                 # Chinese, shown in the sidebar health rows


# Issue extras (wave 3, track H; docs/api-v3.md § H)
PRIORITIES = ("urgent", "high", "medium", "low")
RELATION_TYPES = ("blocks", "blocked_by", "related", "duplicate")
RELATION_INVERSE = {"blocks": "blocked_by", "blocked_by": "blocks", "related": "related", "duplicate": "duplicate"}
APPROVAL_STATES = ("pending", "allowed", "denied", "expired")
RUN_REQUEST_STATES = ("pending", "approving", "approved", "rejected")
