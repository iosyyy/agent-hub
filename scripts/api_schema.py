"""Hand-maintained schema of the HTTP API payloads (docs/api-v2.md and docs/api-v3.md), as TypedDicts.

scripts/generate_types.py turns this module plus the dataclasses in agent_hub/model.py into shared/types.ts, which the
web front end imports. Change a payload here (and in the docs) first, then run `pnpm generate-types`.
Standard library only. Names listed in EXPORTS are emitted, in that order.
"""

import os
import sys
from typing import Literal, NotRequired, TypedDict

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import model  # noqa: E402
from agent_hub.categories import CATEGORIES  # noqa: E402

# ---- enums -----------------------------------------------------------------------------------------
Column = Literal[model.COLUMNS]
"""Board column. Derived by the server unless the user moved the card (column_source = manual)."""
Source = Literal[model.SOURCES]
SessionState = Literal[model.SESSION_STATES]
IssueType = Literal["story", "task", "bug"]
ColumnSource = Literal["derived", "manual"]
PrState = Literal["OPEN", "MERGED", "CLOSED", ""]
Priority = Literal["urgent", "high", "medium", "low"]
RelationType = Literal["blocks", "blocked_by", "related", "duplicate"]
RunState = Literal["queued", "running", "done", "failed", "stopped", "awaiting_approval"]
DocKind = Literal["design", "spec", "report", "note"]
StepStatus = Literal["RUNNING", "PASS", "FAIL", "DONE", "WARN", "PENDING", "INFO", "SKIP"]
SkinName = Literal["board-v2", "material3"]
LangName = Literal["en", "zh"]
ChatExecutor = Literal["claude", "codex"]
ApprovalState = Literal["pending", "allowed", "denied", "expired"]
Category = Literal[CATEGORIES]
"""What kind of work a task is (design H1): the card's left icon and the Type chip (agent_hub/categories.py)."""
CategorySource = Literal["user", "agent", "ai", "title", "repo", "default"]
"""Where the category came from: picked by hand, by the task's agent (set_meta), by the inbox AI pass, a title prefix
([FE] / [Backend] …), the repo side, else misc."""
MetaBy = Literal["user", "agent"]
"""Who set a priority / the tags: the user's own choice is never overwritten by an agent."""
ReqStatus = Literal["todo", "running", "done"]
StateSource = Literal["hook", "agent", "record", "inferred"]
"""Where a session's state came from: a fresh hook beat, the agent's own set_status, the app's own record (Claude
Desktop), or inference from transcript files."""


# ---- GET /api/v2/board ------------------------------------------------------------------------------
class Health(TypedDict):
    """One discovery source's health line in the sidebar."""

    source: str
    ok: bool
    count: int
    note: str
    level: NotRequired[Literal["ok", "warn", "error"]]


class AgentSlot(TypedDict):
    profile: str
    label: str
    running: int
    cap: int


class DocRef(TypedDict):
    id: str
    title: str
    kind: str
    url: str


class Project(TypedDict):
    """A requirement (= project)."""

    id: str
    key: str
    title: str
    color: str
    source: str
    evidence: str
    pinned: bool
    issue_count: int
    repos: list[str]
    last_at: float
    archived: bool
    archived_auto: NotRequired[bool]
    """Archived by the hub: done and nothing new for 7 days. Unarchiving or pinning it by hand keeps it; new work brings it back."""
    docs: NotRequired[list[DocRef]]
    space: NotRequired[str]
    """Space (Jira-style project) key most of its tasks have; MISC when none has one."""
    theme: NotRequired[str | None]
    """Broad theme (= Jira Initiative) an agent filed the requirement under with link_requirement, e.g. Frontend."""
    theme_manual: NotRequired[bool]
    """The theme was set by hand: agents no longer change it."""
    rid: NotRequired[str]
    """Requirement ID "<space>-R<n>" (HUB-R3): given the first time it is seen in its space, never renumbered."""
    seq: NotRequired[int]
    rid_aliases: NotRequired[list[str]]
    """Older IDs from spaces the requirement was in before."""
    body: NotRequired[str]
    """Description set on the requirement page; empty when none."""
    status: NotRequired[ReqStatus]
    """status_manual when set, else derived from its tasks (all done -> done, any started -> running, else todo)."""
    status_manual: NotRequired[ReqStatus | None]
    priority: NotRequired[Priority | None]
    eta: NotRequired[dict[str, str]]
    """Planned finish date per category ({"pm": "2026-12-24"}), like Jira's Set PRD / Design / Dev ETA."""
    title_source: NotRequired[Literal['user', 'agent', 'auto']]
    """Who named it: the user, its agent (set_meta requirement_title), or nobody — 'auto' is a conversation's title
    (often the first sentence of a prompt), which the web flags for "Rename with AI"."""


class ContextUse(TypedDict):
    used: int
    window: int


class Membership(TypedDict):
    source: str
    evidence: str
    locked: bool
    filed_at: NotRequired[float]


class ProgressStep(TypedDict):
    ts: str
    step: str
    status: str
    text: str
    major: bool


class StalePr(TypedDict):
    label: str
    url: str
    state: str


class Progress(TypedDict):
    id: str
    title: str
    url: str
    counts: dict[str, int]
    total: int
    recent: list[ProgressStep]
    idle_h: float | None
    stale_prs: list[StalePr]


class CiCounts(TypedDict, total=False):
    pass_: int  # emitted as "pass"
    fail: int
    pending: int
    skipped: int
    failed: list[str]
    """Names of the failed checks (at most 5), only when some failed."""
    log_url: str
    """The first failed check's page ('' when gh gave none)."""
    at: str
    """ISO time the last check (with failures: the last failed one) finished."""


class Pr(TypedDict):
    url: str
    repo: str
    number: int
    title: str
    state: PrState
    draft: bool
    ci: CiCounts
    review: str
    merge_state: str
    branch: str
    updated_at: str
    merged_at: NotRequired[str]
    """ISO time of the merge (gh mergedAt), once gh has read the merged PR."""
    additions: NotRequired[int]
    deletions: NotRequired[int]


class RunSession(TypedDict):
    session_id: str
    started_at: float
    turns: int


class RunHandover(TypedDict):
    """The conversation this run took the task over from (docs/api-v3.md § Hand over)."""

    wid: str
    who: str
    at: float


class ReworkRound(TypedDict):
    n: int
    at: float
    """When the problems were sent to the agent."""
    since: float
    """When they came up on GitHub."""
    ended_at: float | None
    kind: Literal['ci', 'review', 'conflict']
    text: str
    state: Literal['fixing', 'fixed', 'failed']
    checks: list[str]
    comments: int
    conflict: bool


class Rework(TypedDict):
    """Problems of the run's own PR go back to it (docs/api-v3.md § Auto rework)."""

    on: bool
    max: int
    stopped: bool
    why: str
    rounds: list[ReworkRound]


class Run(TypedDict):
    """A run Agent Hub started itself (dispatch)."""

    id: str
    state: RunState
    profile: str
    model: str
    cost_usd: float | None
    budget_usd: float | None
    permission_mode: str
    worktree: str
    branch: str
    started_at: float | None
    ended_at: float | None
    error: str | None
    session_id: str | None
    sessions: NotRequired[list[RunSession]]
    handover: NotRequired[RunHandover]
    rework: NotRequired[Rework]


class DevServer(TypedDict):
    state: str
    port: int | None
    url: str | None
    preview_url: str | None


class Workspace(TypedDict):
    """One agent conversation working on an issue (Desktop, CLI, Codex, hub run, chat)."""

    id: str
    source: str
    native_id: str
    model: str
    state: str
    live: bool
    branch: str
    worktree: str
    open_url: str
    progress: Progress | None
    prs: list[Pr]
    report: str
    last_at: float
    title: NotRequired[str]
    cwd: NotRequired[str]
    run: NotRequired[Run | None]
    dev: NotRequired[DevServer | None]
    state_source: NotRequired[StateSource]
    vendor: NotRequired[Literal['claude', 'openai', 'gemini', '']]
    agent_name: NotRequired[str]
    parent_title: NotRequired[str]
    resume: NotRequired[str]
    """Terminal command that continues the conversation; empty when it has none."""
    dirs: NotRequired[list[str]]


class Claim(TypedDict):
    """What an agent session declared itself (docs/api-v3.md § M): the task it holds, the requirement it filed its
    task under, its own one-line status."""

    session: str
    agent: str
    issue_id: str | None
    issue_key: str
    requirement_id: str | None
    requirement: str
    theme: str | None
    text: str
    state: Literal["running", "waiting", "done"] | None
    claimed_at: float | None
    updated_at: float | None
    forced: bool
    progress: NotRequired[str | None]
    title: NotRequired[str]
    live: NotRequired[bool]
    stale: NotRequired[bool]


class Relation(TypedDict):
    id: str
    type: RelationType
    issue_id: str


class Collapsed(TypedDict):
    count: int


class Issue(TypedDict):
    id: str
    key: str
    num: NotRequired[int]
    space: NotRequired[str]
    seq: NotRequired[int]
    title: str
    type: IssueType
    project_id: str | None
    repo: str
    column: Column
    column_source: ColumnSource
    needs: str | None
    ci_red: bool
    last_step: str | None
    context: ContextUse | None
    membership: Membership
    state_guessed: bool
    workspaces: list[Workspace]
    docs: list[DocRef]
    archived: bool
    last_at: float
    created_by: NotRequired[Literal["user", "auto"]]
    body: NotRequired[str | None]
    runs: NotRequired[list[Run]]
    priority: NotRequired[Priority | None]
    tags: NotRequired[list[str]]
    parent_id: NotRequired[str | None]
    children: NotRequired[list[str]]
    relations: NotRequired[list[Relation]]
    derived_from: NotRequired[str | None]
    collapsed: NotRequired[Collapsed | None]
    space: NotRequired[str]
    """Space key (SHOP, LAB, HUB, an auto key, MISC). The task's ID is f"{space}-{seq}"."""
    seq: NotRequired[int]
    """Number of the task in its space: given the first time it is seen there, never renumbered."""
    space_aliases: NotRequired[list[str]]
    """Older IDs from spaces the task was in before (search finds them too)."""
    space_evidence: NotRequired[str]
    """Why this space (Chinese): edited files, the session's working dir, the task's repo, its requirement."""
    claims: NotRequired[list[Claim]]
    """Claims of its sessions (and claims naming it), newest first."""
    state_source: NotRequired[StateSource | None]
    """Best source among its live sessions (else among all): hook > agent > record > inferred."""
    category: NotRequired[Category]
    category_source: NotRequired[CategorySource]
    priority_source: NotRequired[MetaBy | None]
    """Who set the priority (null when none is set)."""
    tags_source: NotRequired[MetaBy | None]
    estimate: NotRequired[float | None]
    """Estimate (Jira story points), summed per requirement."""
    created_at: NotRequired[float | None]
    """When the task was created (hand-made or first edited), else when the board first numbered it (epoch seconds)."""
    stuck: NotRequired[bool]
    """Maybe stuck: In progress, a session running, and no activity in any of its workspaces for
    board.stuck_minutes (default 30). Only present (true) on such tasks."""
    stuck_min: NotRequired[int]
    """Whole minutes without activity, with `stuck`."""


class PrOwner(TypedDict):
    title: str
    model: str
    native_id: str
    vendor: NotRequired[str]


class BoardPr(Pr):
    """A PR of any workspace with its task and owner: `prs` (every OPEN one) and `merged_prs`."""

    issue_id: str
    owner: PrOwner


class BoardEvent(TypedDict):
    """kind: needs_attention (an approval or a question waits), ci_red, run_done / run_failed (a hub run or a progress
    page finished / failed) — the three the bell counts while unread — and turn_done (a conversation ended a turn),
    pr_ready, major, ai_filed, which the bell lists under Other without counting."""

    id: int
    ts: float
    kind: str
    ref: str
    text: str
    major: bool
    seen: bool


class TimelinePr(TypedDict):
    url: str
    repo: str
    number: int
    title: str


class TimelineWants(TypedDict):
    """What an agent waits for: approval = a tool call (`summary` = the command or file), dispatch = a run request
    (`summary` = the agent profile)."""

    kind: Literal['approval', 'dispatch']
    tool: str
    summary: str


class TimelineEvent(TypedDict):
    """kind: merged, ci_red, needs_attention, review (moved to In review), done, turn_done, progress, start, run_done,
    run_failed, pr_ready, major, ai_filed. `text` is the line as it was stored (the fold compares it)."""

    id: int
    ts: float
    kind: str
    issue_id: str
    text: str
    pr: NotRequired[TimelinePr]
    ci: NotRequired[CiCounts]
    """ci_red: the checks at the moment they failed (the failed ones by name, at most 5)."""
    wants: NotRequired[TimelineWants]
    by: NotRequired[str]
    """start: the agent (claude, codex, …) that claimed the task, or the profile's label of the hub run."""
    claimed: NotRequired[bool]
    progress: NotRequired[str]
    """The agent's own progress: "72" (percent) or "3/5" (steps)."""
    detail: NotRequired[str]


class TimelinePage(TypedDict):
    """GET /api/v2/events. `next` goes back in as `before` for the older page; null = nothing older."""

    events: list[TimelineEvent]
    next: str | None


class InboxSuggestion(TypedDict):
    issue_id: str
    project_id: str
    evidence: str
    source: NotRequired[Literal['ai']]
    action: NotRequired[Literal['project', 'new', 'archive']]
    new_title: NotRequired[str]
    confidence: NotRequired[Literal['high', 'medium', 'low']]
    """How sure the suggestion is (AI answers, and the folded one-off Codex runs' "archive": high)."""


class InboxAi(TypedDict):
    """The last AI pass over Unsorted (POST /api/v2/inbox/classify)."""

    state: Literal['running', 'done', 'failed']
    at: float
    finished_at: NotRequired[float]
    cost: NotRequired[float]
    error: NotRequired[str]
    count: NotRequired[int]
    suggested: NotRequired[int]


class ProfileBlocked(TypedDict):
    reason: str
    at: float


class Profile(TypedDict):
    name: str
    label: str
    model: str
    cap: int
    running: int
    queued: int
    executor: NotRequired[str]
    available: NotRequired[bool]
    # the CLI behind this tier last failed for an account reason (spend cap, quota) — agent_hub/health.py
    blocked: NotRequired[ProfileBlocked | None]


class RepoCap(TypedDict):
    name: str
    short: str
    side: str
    path: str | None


class UiCap(TypedDict):
    """docs/api-v3.md § L: the deployed skin and the ones available."""

    skin: SkinName
    skins: list[SkinName]
    wip: NotRequired[dict[str, int]]
    lang: NotRequired[LangName]
    langs: NotRequired[list[LangName]]


class Capabilities(TypedDict):
    write: bool
    dispatch: bool
    profiles: list[Profile]
    permission_modes: list[str]
    default_profile: str
    default_budget_usd: float | None
    default_permission_mode: str
    repos: list[RepoCap]
    switches: dict[str, bool]
    content_port: NotRequired[int]
    ui: NotRequired[UiCap]


class Tag(TypedDict):
    id: str
    name: str
    color: str
    count: int


class Approval(TypedDict):
    id: str
    run_id: str
    tool: str
    input_summary: str
    state: ApprovalState


class Space(TypedDict):
    """A Jira-style project: tasks are numbered per space (SHOP-12, LAB-3, HUB-8)."""

    key: str
    name: str
    color: str
    logo: NotRequired[bool]
    issue_count: int
    waiting: int
    running: int


class Board(TypedDict):
    """GET /api/v2/board (ETag; 304 when unchanged)."""

    now: float
    version: str
    health: list[Health]
    agents: list[AgentSlot]
    projects: list[Project]
    issues: list[Issue]
    prs: list[BoardPr]
    merged_prs: NotRequired[list[BoardPr]]
    """PRs merged in the last 7 days, newest first (`merged_at` set; falls back to the time gh last read it)."""
    events: list[BoardEvent]
    inbox_suggestions: list[InboxSuggestion]
    inbox_ai: NotRequired[InboxAi]
    capabilities: NotRequired[Capabilities]
    tags: NotRequired[list[Tag]]
    approvals: NotRequired[list[Approval]]
    docs_count: NotRequired[int]
    """Sidebar Docs count: docs found in place (copies folded) plus copied docs."""
    activity_24h: NotRequired[list[int]]
    """Sidebar Last 24 hours (design S3): board events per local hour of day (0..23) over the last 24 hours."""
    events_24h: NotRequired[int]
    """Their total."""
    spaces: NotRequired[list[Space]]
    """Configured spaces (even empty) in config order, then auto spaces by task count, then MISC when used."""
    wip: NotRequired[dict[str, int]]
    """Column WIP limits from settings ({column: max cards}); a column over its limit shows its header in red."""
    lang: NotRequired[LangName]
    """Interface language from config ui.lang (default en); the web app follows it."""
    _note: NotRequired[str]


# ---- search -----------------------------------------------------------------------------------------
class SearchResult(TypedDict):
    kind: Literal["issue", "project", "pr", "doc", "action"]
    id: str
    title: str
    sub: str
    hit: str
    href: NotRequired[str]


class SearchResponse(TypedDict):
    results: list[SearchResult]


# ---- writes (POST / PATCH, header X-Agent-Hub: 1) ---------------------------------------------------
class WriteError(TypedDict):
    """Every failed write: a Chinese sentence for people, with 400 / 403 / 404 / 409 / 501."""

    ok: Literal[False]
    error: str


class CreateIssueBody(TypedDict):
    title: str
    body: NotRequired[str]
    project_id: NotRequired[str | None]
    repo: NotRequired[str]
    then: Literal["todo", "dispatch"]
    profile: NotRequired[str]
    budget_usd: NotRequired[float]
    permission_mode: NotRequired[str]
    priority: NotRequired[Priority | None]
    tags: NotRequired[list[str]]
    parent_id: NotRequired[str | None]
    category: NotRequired[Category]
    rework: NotRequired[bool]


class CreateIssueReply(TypedDict):
    ok: Literal[True]
    issue_id: str
    run: NotRequired[Run]


class PatchIssueBody(TypedDict, total=False):
    title: str
    body: str
    column: Column | None
    archived: bool | None
    project_id: str | None
    priority: Priority | None
    tags: list[str]
    parent_id: str | None


class MoveSessionBody(TypedDict):
    session: str
    target: str | None


class CreateProjectBody(TypedDict):
    title: str
    key: NotRequired[str]


class CreateProjectReply(TypedDict):
    ok: Literal[True]
    project_id: str


class PatchProjectBody(TypedDict, total=False):
    title: str
    pinned: bool
    archived: bool
    theme: str | None
    body: str | None
    status: ReqStatus | None
    priority: Priority | None
    eta: dict[str, str | None]


class IssueMetaBody(TypedDict, total=False):
    """PATCH /api/v2/issues/<id>/meta. From an agent (X-Agent-Hub-Caller) the user's own choices are kept."""

    priority: Priority | None
    tags: list[str]
    parent_id: str | None
    category: Category | None
    estimate: float | None


class AgentMetaBody(TypedDict):
    """POST /api/v2/claims/meta (MCP set_meta, `hub meta`): the agent picks its task's title / category / priority /
    tags (a title the user typed is never replaced)."""

    session: str
    task: NotRequired[str]
    title: NotRequired[str]
    requirement_title: NotRequired[str]
    """Names the requirement the task is in (one the board grouped without a name); a user-set name is kept."""
    category: NotRequired[Category]
    priority: NotRequired[Priority]
    tags: NotRequired[list[str]]


class InboxAcceptBody(TypedDict):
    issue_id: str
    project_id: str


class SuggestNameReply(TypedDict):
    """POST /api/v2/projects/<id>/suggest-name ("Rename with AI"): a proposal only; nothing is saved."""

    ok: Literal[True]
    name: str
    cost: float


class DispatchBody(TypedDict):
    profile: str
    budget_usd: NotRequired[float]
    permission_mode: NotRequired[str]
    repo: NotRequired[str]
    note: NotRequired[str]
    images: NotRequired[list[str]]
    rework: NotRequired[bool]


class DispatchReply(TypedDict):
    ok: Literal[True]
    run: Run


class HandoverCode(TypedDict):
    repo: str
    branch: str
    base: str
    commit: str
    commit_count: int
    files: list[str]
    big: bool
    """New files over 100 MB: only the changes to tracked files go along."""


class HandoverPreview(TypedDict):
    wid: str
    issue_id: str
    who: str
    vendor: str
    stops: bool
    """A run of the hub's own that is still working: it is stopped first."""
    live: bool
    """Still open in another app: the hub cannot stop it."""
    code: list[HandoverCode]
    missing: list[str]
    """Repos where neither the worktree nor the branch is left: the next agent starts from the default branch."""
    brief: str


class HandoverBody(TypedDict):
    profile: str
    budget_usd: NotRequired[float]
    permission_mode: NotRequired[str]
    note: NotRequired[str]
    rework: NotRequired[bool]


class HandoverReply(TypedDict):
    run: Run


PlanTaskStatus = Literal["waiting", "queued", "running", "merge", "done", "skipped", "stopped", "asks"]


class PlanPr(TypedDict):
    url: str
    number: int
    state: str
    fail: int
    pending: int


class PlanTask(TypedDict):
    id: str
    category: Category
    title: str
    body: str
    accept: str
    """How one can tell it is done."""
    repo: str
    profile: str
    budget_usd: float
    deps: list[str]
    """Ids of the plan's tasks it waits for."""
    issue_id: str
    status: PlanTaskStatus
    """merge: its pull request waits for the user; asks: the agent needs an answer."""
    text: str
    run_id: str
    wid: str
    pr: PlanPr | None
    cost_usd: float


class Plan(TypedDict):
    id: str
    project_id: str
    state: Literal["splitting", "failed", "ready", "running", "paused", "done", "saved"]
    goal: str
    repos: list[str]
    profile: str
    par: int
    max_par: int
    start_when: Literal["merged", "done"]
    rework: bool
    tasks: list[PlanTask]
    split_usd: float
    spent_usd: float
    cap_usd: float
    uncapped: list[str]
    """Agents in the plan whose spending the hub cannot cap."""
    error: str | None
    files: dict[str, int]
    """What the splitting agent looked at so far, per repo."""
    reading: str
    created_at: float
    started_at: float | None


class PlanReply(TypedDict):
    plan: Plan | None


class SplitBody(TypedDict):
    goal: str
    repos: list[str]
    profile: str


class PlanEdit(TypedDict):
    id: str
    category: Category
    title: str
    body: str
    accept: str
    repo: str
    profile: str
    budget_usd: float
    deps: list[str]


class PatchPlanBody(TypedDict):
    tasks: NotRequired[list[PlanEdit]]
    par: NotRequired[int]
    start_when: NotRequired[Literal["merged", "done"]]
    rework: NotRequired[bool]


class ReworkBody(TypedDict):
    on: bool


class ReworkReply(TypedDict):
    run: Run


class RunMessageBody(TypedDict):
    text: str
    images: NotRequired[list[str]]


class RunLogEntry(TypedDict):
    ts: float
    kind: Literal["text", "tool", "result", "error", "system"]
    text: str


class RunLogResponse(TypedDict):
    run: Run
    log: list[RunLogEntry]


class CreateDocBody(TypedDict):
    title: str
    kind: DocKind
    issue_id: NotRequired[str]
    project_id: NotRequired[str]
    path: NotRequired[str]
    content: NotRequired[str]
    format: NotRequired[Literal["html", "md"]]


class CreateDocReply(TypedDict):
    ok: Literal[True]
    doc_id: str
    url: str
    linked: NotRequired[str | None]
    storage: NotRequired[Literal["hardlink", "symlink", "mixed", "generated"]]
    """A file is linked, not copied: hard link for spec / design / PRD, else symbolic (only when a path was given)."""
    note: NotRequired[str]
    """Set when a hard link was impossible (another file system) and a symbolic link was stored instead."""


class DocLinkBody(TypedDict, total=False):
    """A found doc (f_…) has one place: a new link replaces the old; project_id "inbox" pins it to Unsorted;
    unlink without a target drops every manual link."""

    issue_id: str
    project_id: str
    unlink: bool


# ---- docs space (design D1, docs/api-v2.md "Docs space") ------------------------------------------------
DocType = Literal["prd", "meeting", "codex_review", "report", "design", "spec", "progress"]
"""PRD · meeting minutes · Codex review · report · design · spec · progress page (by path, docs/design-d1.md)."""


class DocAuthor(TypedDict):
    """The session that first wrote the file; name 'you' and empty ids when no agent wrote it."""

    name: str
    model: str
    session_title: str
    session_id: str
    source: str
    at: float | None


class DocRequirement(TypedDict):
    how: Literal["manual", "ticket", "author"] | None
    evidence: str


class DocTask(TypedDict):
    id: str
    key: str
    """The task's ID as the cards show it (HUB-12)."""


class DocItem(TypedDict):
    id: str
    title: str
    type: DocType
    type_label: str
    source: Literal["found", "copied"]
    path: str
    rel: str
    root: str
    format: str
    date: float
    url: str
    author: DocAuthor
    project_id: str | None
    requirement: DocRequirement
    ref_count: int
    space: NotRequired[str]
    """Its requirement's space, else the space of the repo it lives in, else MISC."""
    task: NotRequired[DocTask | None]
    """The task it was linked to by hand, else the one whose conversation wrote it."""


class DocTypeInfo(TypedDict):
    id: DocType
    label: str
    bg: str
    fg: str


class DocScanState(TypedDict):
    at: float | None
    took_s: float | None
    docs: int | None
    error: str
    scanning: bool


class DocGroup(TypedDict):
    """One requirement in the tree; project_id null = Unsorted (one group per space, after the requirements)."""

    project_id: str | None
    key: str
    title: str
    color: str
    count: int
    docs: list[DocItem]
    space: NotRequired[str]


class DocSpace(TypedDict):
    key: str
    name: str
    color: str
    count: int


class DocsTree(TypedDict):
    """GET /api/v2/docs"""

    scan: DocScanState
    types: list[DocTypeInfo]
    total: int
    groups: list[DocGroup]
    spaces: NotRequired[list[DocSpace]]
    """Spaces the groups use, in the board's order (tree: space -> requirement -> docs)."""


class DocTocEntry(TypedDict):
    level: int
    text: str
    anchor: str | None


class DocLinkedIssue(TypedDict):
    id: str
    title: str
    column: str
    project_id: str | None
    how: Literal["linked", "read", "wrote"]


class DocHistoryEntry(TypedDict):
    kind: Literal["git", "mtime"]
    at: float
    sha: str
    who: str
    text: str


class DocLinkRow(TypedDict):
    doc_id: str
    target: str
    created_at: float | None


class DocDetail(TypedDict):
    """GET /api/v2/docs/<id>. body_html: Markdown / text rendered and escaped (null for HTML: show frame_url)."""

    doc: DocItem
    body_html: str | None
    frame_url: str
    toc: list[DocTocEntry]
    linked_issues: list[DocLinkedIssue]
    siblings: list[DocItem]
    history: list[DocHistoryEntry]
    copies: list[str]
    links: list[DocLinkRow]
    types: list[DocTypeInfo]


class BlogDoc(TypedDict):
    id: str
    title: str
    type: DocType
    type_label: str
    author: str
    session_title: str
    ts: float
    url: str
    project_id: str | None


class BlogPr(TypedDict):
    url: str
    label: str
    title: str
    ts: float


class BlogAttention(TypedDict):
    id: int
    text: str
    ref: str
    ts: float


class BlogCounts(TypedDict):
    docs: int
    prs_opened: int
    prs_merged: int
    attention: int


class BlogDaily(TypedDict):
    """"What the agents did today": one per local day with activity."""

    kind: Literal["daily"]
    id: str
    date: str
    ts: float
    title: str
    summary: str
    counts: BlogCounts
    docs: list[BlogDoc]
    prs_opened: list[BlogPr]
    prs_merged: list[BlogPr]
    attention: list[BlogAttention]


class BlogMeeting(TypedDict):
    """One post per meeting minute, with its first conclusion paragraph."""

    kind: Literal["meeting"]
    id: str
    date: str
    ts: float
    title: str
    doc_id: str
    url: str
    author: DocAuthor
    project_id: str | None
    excerpt: str


BlogPost = BlogDaily | BlogMeeting


class BlogReply(TypedDict):
    """GET /api/v2/blog?before=YYYY-MM-DD&days=7 — newest first; next_before pages back."""

    posts: list[BlogPost]
    next_before: str | None


class DocsRoot(TypedDict):
    value: str
    kind: Literal["path", "progress", "repos"]
    label: str
    exists: bool
    default: bool
    dirs: list[str]
    docs: int


class DocsRootsReply(TypedDict):
    """GET /api/v2/settings/docs-roots"""

    roots: list[DocsRoot]
    defaults: list[str]
    scan: DocScanState


class DocsRootBody(TypedDict):
    """POST (add) / DELETE (remove) /api/v2/settings/docs-roots: an absolute dir, or @progress / @repos."""

    path: str


class DocsRootsWriteReply(TypedDict):
    ok: Literal[True]
    roots: list[str]


class SpaceConfig(TypedDict):
    key: str
    name: str
    color: NotRequired[str]
    repos: list[str]
    """Globs on the main checkout path (~/ allowed)."""


class AutoSpace(TypedDict):
    key: str
    name: str
    repo: str
    color: str


class SpacesSettings(TypedDict):
    """GET /api/v2/settings/spaces"""

    spaces: list[SpaceConfig]
    auto: list[AutoSpace]
    misc: SpaceConfig
    defaults: list[SpaceConfig]
    is_default: bool


class SpacesPutBody(TypedDict):
    """PUT /api/v2/settings/spaces"""

    spaces: list[SpaceConfig]


class SpacesPutReply(TypedDict):
    ok: Literal[True]
    spaces: list[SpaceConfig]


# ---- setup check and spend (docs/api-v3.md § N, § O) --------------------------------------------------
SetupState = Literal["ok", "attention", "missing"]
"""A setup row: works / works after something only the user can do (or half set up) / not installed."""
SetupAction = Literal["install", "test", "how"]
SetupAgent = Literal["claude", "codex", "antigravity", "gemini"]
AgentVendorName = Literal["claude", "openai", "gemini"]
SpendRange = Literal["today", "7d", "30d"]


class SetupRow(TypedDict):
    """One line of the setup check. `kind` says which facts it carries; the page words the line from them."""

    id: str
    kind: Literal["hooks", "mcp", "runs", "gemini", "data", "proxy", "github"]
    state: SetupState
    reason: NotRequired[str]
    """Why it is not ok: not_installed, no_app, partial, trust, hooks_off, restart, migrated, not_configured,
    not_found, test_failed, bad_settings, no_data, not_running, sign_in."""
    action: NotRequired[SetupAction]
    agent: NotRequired[SetupAgent]
    executor: NotRequired[str]
    """The executor `test` checks (POST /api/v2/executors/<name>/check)."""
    events: NotRequired[int]
    file: NotRequired[str]
    name: NotRequired[str]
    tools: NotRequired[int]
    pre_approved: NotRequired[bool]
    shared: NotRequired[bool]
    mcp: NotRequired[bool]
    binary: NotRequired[str]
    version: NotRequired[str]
    tested_at: NotRequired[float]
    test_ok: NotRequired[bool]
    note: NotRequired[str]
    path: NotRequired[str]
    db_version: NotRequired[int]
    size_bytes: NotRequired[int]
    ports: NotRequired[list[int]]
    cli: NotRequired[bool]
    signed_in: NotRequired[bool | None]
    refreshed_at: NotRequired[float]


class SetupGroup(TypedDict):
    id: Literal["claude", "codex", "antigravity", "hub"]
    label: str
    vendor: AgentVendorName | None
    rows: list[SetupRow]


class SetupCounts(TypedDict):
    ok: int
    attention: int
    missing: int


class SetupStatus(TypedDict):
    """GET /api/v2/setup."""

    checked_at: float
    now: float
    counts: SetupCounts
    hooks_installed: bool
    """False = no agent reports to the hub yet (the board shows the first-run banner)."""
    groups: list[SetupGroup]


class SetupFileChange(TypedDict):
    path: str
    change: Literal["create", "update", "none"]
    backup: bool


class SetupInstallBody(TypedDict):
    agent: SetupAgent
    dry_run: NotRequired[bool]
    """Default true: only `dry_run: false` writes."""


class SetupInstallReply(TypedDict):
    ok: Literal[True]
    agent: SetupAgent
    dry_run: bool
    files: list[SetupFileChange]
    commands: list[str]
    notes: list[str]
    done: NotRequired[list[str]]
    failed: NotRequired[list[str]]
    """Lines of `done` for steps that did not work."""


class SpendTopTask(TypedDict):
    id: str
    key: str
    title: str
    cost: float
    plan: float
    estimated: bool


class SpendTotals(TypedDict):
    cost: float
    plan: float
    daily_average: float
    tokens: int
    estimated: bool
    """True when any part of the figure was priced from the table instead of reported by the CLI."""
    top_task: SpendTopTask | None


class SpendVendors(TypedDict):
    claude: float
    openai: float
    gemini: float


class SpendPart(TypedDict):
    cost: float
    plan: float
    """In plan money (agent_hub/quota.py); 0 for a vendor whose quota is unknown."""
    tokens: int


class SpendDay(TypedDict):
    day: str
    cost: float
    plan: float
    tokens: int
    vendors: SpendVendors
    models: dict[str, SpendPart]


class SpendModel(TypedDict):
    model: str
    """Without the reasoning effort some CLIs append."""
    vendor: AgentVendorName | None
    slot: int | None
    """Colour slot 0..7 by cost over the last 30 days, the same for every range; null = shown as Other."""
    conversations: int
    input: int
    output: int
    cache_read: int
    cache_write: int
    tokens: int
    cost: float | None
    """null = the model has no price."""
    plan: float | None
    """null = no price, or its vendor's quota is unknown."""
    free: bool
    """Costs nothing and takes nothing of the plan (every rate in config pricing.models is 0)."""
    estimated: bool


class SpendSession(TypedDict):
    key: str
    title: str
    source: str
    vendor: AgentVendorName | None
    issue_id: str | None
    models: list[str]
    """The most used first."""
    first_day: str
    last_day: str
    tokens: int
    cost: float
    plan: float
    estimated: bool


class SpendHour(TypedDict):
    hour: int
    cost: float
    plan: float
    tokens: int
    models: dict[str, SpendPart]


class SpendHours(TypedDict):
    """GET /api/v2/spend?day=YYYY-MM-DD."""

    day: str
    cost: float
    tokens: int
    hours: list[SpendHour]
    kept: bool
    """False when the hourly counts of that day are gone (kept for 35 days)."""


class SpendRequirement(TypedDict):
    id: str | None
    """null = Unsorted (conversations and tasks outside any requirement)."""
    title: str
    key: str
    tasks: int
    tokens: int
    cost: float
    plan: float
    estimated: bool


class SpendTier(TypedDict):
    tier: str
    label: str
    vendor: AgentVendorName | None
    conversations: int
    tokens: int
    cost: float
    plan: float
    estimated: bool


class SpendNotCounted(TypedDict):
    source: str
    label: str
    reason: Literal["no_price", "no_usage"]
    count: int
    tokens: int


class SpendQuotaVendor(TypedDict):
    vendor: AgentVendorName
    tier: str
    month_usd: float
    """What the plan costs a month (config pricing.plans)."""
    known: bool
    """False = the tier is not in config pricing.plans.usd and counts as default_usd."""
    used: float | None
    """Percent of the weekly limit at `at`; null once that window is over."""
    at: float
    resets_at: float | None
    rated: bool
    """False = too few samples to turn usage into quota."""


class SpendReport(TypedDict):
    """GET /api/v2/spend?range=today|7d|30d."""

    range: SpendRange
    days: int
    from_: str
    to: str
    totals: SpendTotals
    by_day: list[SpendDay]
    quota: list[SpendQuotaVendor]
    by_model: list[SpendModel]
    by_session: list[SpendSession]
    """The 100 most expensive conversations; `sessions` counts all of them."""
    sessions: int
    by_requirement: list[SpendRequirement]
    by_tier: list[SpendTier]
    not_counted: list[SpendNotCounted]
    scanning: bool
    """True while the first pass over the transcripts of this data dir is still running."""
    updating: bool
    """The counts are old (nobody asked for a while) and a pass is catching up: ask again in a moment."""
    scanned_at: float | None


class EventsSeenBody(TypedDict):
    ids: list[int]


# ---- Today (agent_hub/today.py) ---------------------------------------------------------------------
class TodayPr(TypedDict):
    url: str
    repo: str
    number: int


TodayNeedKind = Literal["approval", "dispatch", "question", "ci_failed", "stuck"]
TodayDoneKind = Literal["merged", "done", "review"]


class TodayNeed(TypedDict):
    """One "Needs you" row. approval: tool + summary; dispatch: profile; question: text (the agent's words);
    ci_failed: pr + fail + failed (check names); stuck: minutes."""

    kind: TodayNeedKind
    issue_id: str
    key: str
    title: str
    tool: NotRequired[str]
    summary: NotRequired[str]
    profile: NotRequired[str]
    text: NotRequired[str]
    pr: NotRequired[TodayPr]
    fail: NotRequired[int]
    failed: NotRequired[list[str]]
    minutes: NotRequired[int]


class TodayDone(TypedDict):
    """A PR merged, a task moved to Done, or a task that entered In review, since `since`. One row per task."""

    kind: TodayDoneKind
    issue_id: str
    key: str
    title: str
    at: float
    pr: NotRequired[TodayPr]


class TodayRunning(TypedDict):
    issue_id: str
    key: str
    title: str
    vendor: str
    model: str
    progress: str | None
    """The agent's own progress: "60" (percent) or "3/5" (steps)."""
    status: str
    last_at: float


class TodaySpendPart(TypedDict):
    vendor: str
    label: str
    usd: float


class TodaySpend(TypedDict):
    """Today's figures of the Spend page: every agent's transcripts, not only what the hub started."""

    total_usd: float
    by: list[TodaySpendPart]
    hours: NotRequired[list[float]]
    """Dollars per local hour (24 values)."""
    estimated: NotRequired[bool]
    """Some of it is priced from the list prices, not reported by the CLI."""
    scanning: NotRequired[bool]
    """The transcripts have not been read through once yet: the figures are still growing."""


class TodayCounts(TypedDict):
    needs: int
    """Needs-you rows without the stuck ones (those are `stuck`)."""
    running: int
    done: int
    stuck: int
    spend_usd: float


class Today(TypedDict):
    """GET /api/v2/today[?since=&space=]."""

    now: float
    seen_at: float | None
    """When "Mark all as seen" was last pressed; null when never."""
    since: float
    counts: TodayCounts
    needs: list[TodayNeed]
    done: list[TodayDone]
    running: list[TodayRunning]
    spend: TodaySpend


class TodaySeenReply(TypedDict):
    ok: Literal[True]
    seen_at: float


class OkReply(TypedDict):
    ok: Literal[True]


# ---- chat (docs/api-v3.md § K) ----------------------------------------------------------------------
class CreateChatBody(TypedDict):
    executor: ChatExecutor
    profile: NotRequired[str]
    dir: NotRequired[str]
    wid: NotRequired[str]
    repo: NotRequired[str]
    resume_session: NotRequired[str]
    fork: NotRequired[bool]
    """false: continue a Claude Code CLI / Codex session that is not running in place (not a copy)."""
    permission_mode: NotRequired[str]
    issue_id: NotRequired[str]
    budget_usd: NotRequired[float]
    """No budget = no cap (or dispatch.budget_usd when configured)."""
    model: NotRequired[str]


class Chat(TypedDict):
    id: str
    executor: ChatExecutor
    profile: str
    model: str
    dir: str
    issue_id: str | None
    session_id: str | None
    state: Literal["idle", "running", "closed", "error"]
    permission_mode: str
    cost_usd: float
    budget_usd: float | None
    created_at: float
    last_at: float


class ChatMessage(TypedDict):
    role: Literal["user", "assistant", "tool", "tool_result", "system"]
    text: str
    ts: NotRequired[float]
    name: NotRequired[str]
    input_summary: NotRequired[str]
    summary: NotRequired[str]
    images: NotRequired[list[str]]
    """Images in the message (data URLs from the transcript: pasted, attached, or a tool's image result)."""


class ChatReply(TypedDict):
    ok: Literal[True]
    chat: Chat


class ChatDetail(TypedDict):
    chat: Chat
    messages: list[ChatMessage]


class ConversationRun(TypedDict):
    """The run fields the live chat's status line reads."""

    id: str
    state: str
    started_at: float | None
    cost_usd: float
    budget_usd: float | None
    needs: str
    turn: int
    pending: int
    """Messages sent while the run worked, sent as its next turn when this one ends."""
    permission_mode: str | None
    error: str


class Conversation(TypedDict):
    """GET /api/v2/workspaces/<wid>/conversation: a dispatched run or a session started elsewhere, followed live
    (…/conversation/stream, SSE with the chat events plus `user` and `note`)."""

    wid: str
    source: str
    kind: Literal["run", "claude", "codex", "antigravity"]
    available: bool
    send: Literal["run", "resume", "fork", "none"]
    """none: read-only here (Antigravity: the conversation goes on in its own app)."""
    live: bool
    state: Literal["running", "idle"]
    title: str
    issue_id: str
    session_id: str
    executor: ChatExecutor | Literal["antigravity"]
    model: str
    run: ConversationRun | None


class ConversationReply(TypedDict):
    conversation: Conversation


class ChatPostBody(TypedDict):
    text: str
    images: NotRequired[list[str]]


class ChatDeltaEvent(TypedDict):
    event: Literal["delta"]
    text: str


class ChatToolEvent(TypedDict):
    event: Literal["tool"]
    name: str
    input_summary: str


class ChatToolResultEvent(TypedDict):
    event: Literal["tool_result"]
    summary: str


class ChatResultEvent(TypedDict):
    event: Literal["result"]
    cost_usd: float
    duration: float


class ChatStateEvent(TypedDict):
    event: Literal["state"]
    state: str


class ChatErrorEvent(TypedDict):
    event: Literal["error"]
    error: str


ChatStreamEvent = (
    ChatDeltaEvent | ChatToolEvent | ChatToolResultEvent | ChatResultEvent | ChatStateEvent | ChatErrorEvent
)
"""One SSE message from GET /api/v2/chats/<id>/stream (the SSE event name is `event`)."""

EXPORTS = [
    "Column",
    "Source",
    "SessionState",
    "IssueType",
    "ColumnSource",
    "PrState",
    "Priority",
    "RelationType",
    "RunState",
    "DocKind",
    "StepStatus",
    "SkinName",
    "LangName",
    "ChatExecutor",
    "ApprovalState",
    "StateSource",
    "Category",
    "CategorySource",
    "MetaBy",
    "ReqStatus",
    "Health",
    "AgentSlot",
    "DocRef",
    "Project",
    "ContextUse",
    "Membership",
    "ProgressStep",
    "StalePr",
    "Progress",
    "CiCounts",
    "Pr",
    "RunSession",
    "RunHandover",
    "ReworkRound",
    "Rework",
    "Run",
    "DevServer",
    "Workspace",
    "Claim",
    "Relation",
    "Collapsed",
    "Issue",
    "PrOwner",
    "BoardPr",
    "BoardEvent",
    "TimelinePr",
    "TimelineWants",
    "TimelineEvent",
    "TimelinePage",
    "InboxSuggestion",
    "InboxAi",
    "ProfileBlocked",
    "Profile",
    "RepoCap",
    "UiCap",
    "Capabilities",
    "Tag",
    "Approval",
    "Space",
    "Board",
    "SearchResult",
    "SearchResponse",
    "WriteError",
    "OkReply",
    "CreateIssueBody",
    "CreateIssueReply",
    "PatchIssueBody",
    "MoveSessionBody",
    "CreateProjectBody",
    "CreateProjectReply",
    "PatchProjectBody",
    "IssueMetaBody",
    "AgentMetaBody",
    "InboxAcceptBody",
    "SuggestNameReply",
    "DispatchBody",
    "DispatchReply",
    "HandoverCode",
    "HandoverPreview",
    "HandoverBody",
    "HandoverReply",
    "PlanTaskStatus",
    "PlanPr",
    "PlanTask",
    "Plan",
    "PlanReply",
    "SplitBody",
    "PlanEdit",
    "PatchPlanBody",
    "ReworkBody",
    "ReworkReply",
    "RunMessageBody",
    "RunLogEntry",
    "RunLogResponse",
    "CreateDocBody",
    "CreateDocReply",
    "DocLinkBody",
    "DocType",
    "DocAuthor",
    "DocRequirement",
    "DocTask",
    "DocItem",
    "DocTypeInfo",
    "DocScanState",
    "DocGroup",
    "DocsTree",
    "DocTocEntry",
    "DocLinkedIssue",
    "DocHistoryEntry",
    "DocLinkRow",
    "DocDetail",
    "BlogDoc",
    "BlogPr",
    "BlogAttention",
    "BlogCounts",
    "BlogDaily",
    "BlogMeeting",
    "BlogPost",
    "BlogReply",
    "DocsRoot",
    "DocsRootsReply",
    "DocsRootBody",
    "DocsRootsWriteReply",
    "DocSpace",
    "SpaceConfig",
    "AutoSpace",
    "SpacesSettings",
    "SpacesPutBody",
    "SpacesPutReply",
    "SetupState",
    "SetupAction",
    "SetupAgent",
    "AgentVendorName",
    "SpendRange",
    "SetupRow",
    "SetupGroup",
    "SetupCounts",
    "SetupStatus",
    "SetupFileChange",
    "SetupInstallBody",
    "SetupInstallReply",
    "SpendTopTask",
    "SpendTotals",
    "SpendVendors",
    "SpendDay",
    "SpendRequirement",
    "SpendTier",
    "SpendPart",
    "SpendQuotaVendor",
    "SpendModel",
    "SpendSession",
    "SpendHour",
    "SpendHours",
    "SpendNotCounted",
    "SpendReport",
    "EventsSeenBody",
    "TodayPr",
    "TodayNeedKind",
    "TodayDoneKind",
    "TodayNeed",
    "TodayDone",
    "TodayRunning",
    "TodaySpendPart",
    "TodaySpend",
    "TodayCounts",
    "Today",
    "TodaySeenReply",
    "CreateChatBody",
    "Chat",
    "ChatMessage",
    "ChatReply",
    "ChatDetail",
    "ConversationRun",
    "Conversation",
    "ConversationReply",
    "ChatPostBody",
    "ChatDeltaEvent",
    "ChatToolEvent",
    "ChatToolResultEvent",
    "ChatResultEvent",
    "ChatStateEvent",
    "ChatErrorEvent",
    "ChatStreamEvent",
]

# Python names that are not valid or not wanted as JSON keys.
RENAME = {"pass_": "pass", "from_": "from"}
