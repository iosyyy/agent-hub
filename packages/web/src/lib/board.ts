// Pure helpers over the board payload (ported from the phase-1 front end, web/js/util.js + store.js).
import type {
  Board,
  BoardEvent,
  Claim,
  Column,
  Issue,
  Pr,
  Priority,
  Project,
  RelationType,
  Space,
  Tag,
  Workspace,
} from '@shared/types';

import { lazyRows, t } from '@/i18n';

import type { ApprovalX, IssueX, RunRequest } from './types-extra';

export const COLS = lazyRows<readonly [Column, string]>([
  ['todo', () => t('To do')],
  ['attention', () => t('Needs you')],
  ['running', () => t('In progress')],
  ['review', () => t('In review')],
  ['done', () => t('Done')],
]);
export const colLabel = (id: string) => COLS.find((c) => c[0] === id)?.[1] ?? id;

export const TYPES: Record<string, readonly [string, string, string]> = {
  // [colour, board-v2 glyph, Material Symbol]
  bug: ['#e2483d', '!', 'bug_report'],
  task: ['#4688ec', '✓', 'check'],
  story: ['#63ba3c', '▲', 'bookmark'],
};
export const typeOf = (tv: string) => TYPES[tv] ?? TYPES.task!;

export const AV: Record<string, string> = { O: '#d97757', S: '#b4a7f5', C: '#e2e2e2' };
/** Avatar colours of board design B (docs/design-b.md; the board-v2 skin). */
export const AV_B: Record<string, string> = { O: '#e2825f', S: '#b8acf6', C: '#dcdfe4' };
export const SOURCE_LABEL: Record<string, string> = {
  desktop: 'Desktop',
  'claude-cli': 'CLI',
  claude_cli: 'CLI',
  cli: 'CLI',
  codex: 'Codex',
  antigravity: 'Antigravity',
  get manual() {
    return t('Registered by hand');
  },
  'hub-run': 'Agent Hub',
};
export const WS_KIND: Record<string, string> = {
  get desktop() {
    return t('Desktop conversation');
  },
  get 'claude-cli'() {
    return t('CLI session');
  },
  get claude_cli() {
    return t('CLI session');
  },
  get cli() {
    return t('CLI session');
  },
  codex: 'exec',
  get antigravity() {
    return t('Antigravity conversation');
  },
  get manual() {
    return t('Registered by hand');
  },
  get 'hub-run'() {
    return t('Agent Hub dispatch');
  },
};
export const DOC_KIND: Record<string, string> = {
  get design() {
    return t('Design draft');
  },
  get spec() {
    return t('Spec');
  },
  get report() {
    return t('Report');
  },
  get note() {
    return t('Note');
  },
};

// Short names for the sample repos of the bundled fixture board; any other repo shows its own name.
const REPO_SHORT: Record<string, string> = {
  'acme/acme-h5': 'h5',
  'acme/acme-backend': 'backend',
  'acme/acme-data': 'data',
};
export const repoShort = (full: string) =>
  REPO_SHORT[full] ??
  (String(full || '')
    .split('/')
    .pop() ||
    '—');
export const prLabel = (p: Pick<Pr, 'repo' | 'number'>) => `${repoShort(p.repo)}#${p.number}`;

export function agentLetter(model: string | null | undefined): string {
  const m = String(model || '');
  if (/opus/i.test(m)) return 'O';
  if (/sonnet/i.test(m)) return 'S';
  if (/codex|gpt/i.test(m)) return 'C';
  if (/haiku/i.test(m)) return 'H';
  return m ? m[0]!.toUpperCase() : '';
}
// ---- card meta row (board-v2, Jira-like: side · task ID · PR … priority · agent) -------------------------------
const FRONT = new Set(['h5', 'web', 'front', 'frontend', 'ui', 'app', 'next']);
const BACK = new Set([
  'backend',
  'server',
  'api',
  'data',
  'java',
  'service',
  'worker',
  'signer',
  'dwh',
  'acme-data',
]);
export type RepoSide = { kind: 'front' | 'back' | 'other'; label: string };
/** Frontend / backend from the repo name (its short form or any dash/slash part of it), else the repo itself; null without a
 *  repo. `label` is the icon's title: "Frontend · h5", "Backend · backend", or the repo name. */
export function repoSide(repo: string | null | undefined): RepoSide | null {
  const r = String(repo || '').trim();
  if (!r) return null;
  const short = repoShort(r);
  const low = short.toLowerCase();
  const parts = [low, r.toLowerCase(), ...low.split(/[-_./]/)];
  if (parts.some((x) => BACK.has(x)))
    return { kind: 'back', label: t('Backend · {short}', { short }) };
  if (parts.some((x) => FRONT.has(x)))
    return { kind: 'front', label: t('Frontend · {short}', { short }) };
  return { kind: 'other', label: short };
}

/** The card's task ID: `SPACE-seq` (per-space number), else the ticket key, else the hub's own `#num`. */
export function taskId(i: Pick<Issue, 'key' | 'num' | 'space' | 'seq'>): string {
  if (i.space && i.seq != null) return `${i.space}-${i.seq}`;
  if (i.key) return i.key;
  return i.num ? `#${i.num}` : ''; // 0 = a card that is not a stored task (the folded Codex runs)
}

/** The workspace that handles the task: the live one, else the most recent (by last_at). */
export function handlingWorkspace(i: Pick<Issue, 'workspaces'>): Workspace | undefined {
  const ws = i.workspaces ?? [];
  const live = ws.filter((w) => w.live);
  const pool = live.length ? live : ws;
  return pool.reduce<Workspace | undefined>(
    (best, w) => (!best || (w.last_at || 0) > (best.last_at || 0) ? w : best),
    undefined,
  );
}

export type AgentVendor = 'claude' | 'openai' | 'gemini';
const VENDOR_MARK: Record<AgentVendor, { mark: string; color: string }> = {
  claude: { mark: 'Cl', color: '#e2825f' },
  openai: { mark: 'Cx', color: '#dcdfe4' },
  gemini: { mark: 'Ge', color: '#85b8ff' },
};
const isVendor = (v: unknown): v is AgentVendor =>
  v === 'claude' || v === 'openai' || v === 'gemini';

/** The agent behind a model: vendor (for its logo), two-letter mark (agent + tier; the fallback when there is no
 *  logo) and the mark's colour. `vendor` (the workspace's source: Antigravity is Gemini, Codex is OpenAI) fills in
 *  when the model names none, and stands alone when there is no model. null with neither. */
export function agentMark(
  model: string | null | undefined,
  vendor?: string | null,
): { mark: string; color: string; vendor: AgentVendor | null } | null {
  const byModel = markOfModel(model);
  if (byModel?.vendor || !isVendor(vendor)) return byModel;
  return byModel ? { ...byModel, vendor } : { ...VENDOR_MARK[vendor], vendor };
}

/** agentMark for a workspace: its model (or its run's), with its vendor as the fallback. */
export const wsMark = (w: Pick<Workspace, 'model' | 'run' | 'vendor'> | null | undefined) =>
  w ? agentMark(w.model || w.run?.model, w.vendor) : null;

function markOfModel(
  model: string | null | undefined,
): { mark: string; color: string; vendor: AgentVendor | null } | null {
  const m = String(model || '').trim();
  if (!m) return null;
  if (/opus/i.test(m)) return { mark: 'Op', color: '#e2825f', vendor: 'claude' };
  if (/sonnet/i.test(m)) return { mark: 'So', color: '#b8acf6', vendor: 'claude' };
  if (/haiku/i.test(m)) return { mark: 'Ha', color: '#4bce97', vendor: 'claude' };
  if (/codex|gpt/i.test(m)) return { mark: 'Cx', color: '#dcdfe4', vendor: 'openai' };
  if (/gemini/i.test(m)) return { mark: 'Ge', color: '#85b8ff', vendor: 'gemini' };
  const letters = m.replace(/[^A-Za-z]/g, '');
  const two = (letters || m).slice(0, 2);
  return {
    mark: two.charAt(0).toUpperCase() + two.slice(1).toLowerCase(),
    color: '#a9abaf',
    vendor: /claude/i.test(m) ? 'claude' : null,
  };
}


/** Sub-tasks of an issue on the board (its `children`, plus any issue naming it as parent): done / total. */
export function subtaskCount(
  b: Board | undefined,
  i: Pick<Issue, 'id' | 'children'>,
): { done: number; total: number } {
  const ids = new Set(i.children ?? []);
  for (const x of b?.issues ?? []) if (x.parent_id === i.id) ids.add(x.id);
  let done = 0;
  let total = 0;
  for (const id of ids) {
    const x = issueById(b, id);
    if (!x) continue;
    total += 1;
    if (x.column === 'done') done += 1;
  }
  return { done, total };
}

/** Where a workspace came from, in Chinese (card avatar title). */
export const WS_SOURCE_ZH: Record<string, string> = {
  desktop: 'Desktop',
  get cli() {
    return t('CLI');
  },
  get 'claude-cli'() {
    return t('CLI');
  },
  get claude_cli() {
    return t('CLI');
  },
  codex: 'Codex',
  antigravity: 'Antigravity',
  get run() {
    return t('Dispatch');
  },
  get 'hub-run'() {
    return t('Dispatch');
  },
  get chat() {
    return t('Board chat');
  },
  get 'board-chat'() {
    return t('Board chat');
  },
};

/** "<model> · <source> · Conversation \"<title>\"" for the card avatar (parts that are missing are left out). */
export function agentLabel(w: Pick<Workspace, 'model' | 'source' | 'title' | 'run'>): string {
  const model = w.model || w.run?.model || '';
  const src = w.source ? (WS_SOURCE_ZH[w.source] ?? w.source) : '';
  return [model, src, w.title ? t('Conversation "{title}"', { title: w.title }) : '']
    .filter(Boolean)
    .join(' · ');
}

export const profileLetter = (p: string) =>
  ({ opus: 'O', sonnet: 'S', codex: 'C' })[p] ?? (String(p || '?')[0] ?? '?').toUpperCase();

export function ago(ts: number, now: number): string {
  const d = Math.max(0, now - (Number(ts) || 0));
  if (d < 60) return t('just now');
  if (d < 3600) return t('{v0} min ago', { v0: Math.floor(d / 60) });
  if (d < 86400) return t('{v0} h ago', { v0: Math.floor(d / 3600) });
  return t('{v0} d ago', { v0: Math.floor(d / 86400) });
}

/** Whole local calendar days between a time and now (0 = today). */
export function daysAgo(ts: number, now: number): number {
  const start = (s: number) => {
    const x = new Date(s * 1000);
    return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  };
  return Math.round((start(now) - start(ts)) / 86400000);
}

/** 15:02 (local). */
export function clockTime(ts: number): string {
  const d = new Date(ts * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function hhmm(ts: number): string {
  const d = new Date((Number(ts) || 0) * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export type Tone = 'ok' | 'warn' | 'bad';
export const ctxTone = (v: number): Tone => (v > 0.8 ? 'bad' : v > 0.6 ? 'warn' : 'ok');
export const kfmt = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n || 0));
export const pct = (v: number) =>
  Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v * 100))) : 0;

export type CiState = { tone: Tone; text: string; fail: number };
export function ciOf(p: Pick<Pr, 'ci'> | null | undefined): CiState {
  const ci = (p?.ci ?? {}) as { fail?: number; pending?: number };
  const fail = ci.fail ?? 0;
  if (fail > 0) return { tone: 'bad', text: t('CI: {fail} failed', { fail }), fail };
  if ((ci.pending ?? 0) > 0) return { tone: 'warn', text: t('CI running'), fail: 0 };
  return { tone: 'ok', text: t('CI passed'), fail: 0 };
}

export function prStatusText(p: Pr): string {
  if (p.state === 'MERGED') return t('Merged');
  if (p.state === 'CLOSED') return t('Closed');
  const ci = ciOf(p);
  const parts = [ci.text];
  if (!ci.fail) {
    parts.push(p.review === 'APPROVED' ? t('Approved') : t('In review'));
    if (p.merge_state === 'CLEAN') parts.push(t('Mergeable'));
  }
  if (p.draft) parts.push(t('Draft'));
  return parts.join(' · ');
}

export const stepTone = (s: string): Tone | 'none' =>
  (
    ({ PASS: 'ok', DONE: 'ok', FAIL: 'bad', RUNNING: 'warn', WARN: 'warn' }) as Record<string, Tone>
  )[s] ?? 'none';

// ---- lookups --------------------------------------------------------------------------------------
export const projectById = (
  b: Board | undefined,
  id: string | null | undefined,
): Project | undefined => (id ? b?.projects.find((p) => p.id === id) : undefined);
export const issueById = (
  b: Board | undefined,
  id: string | null | undefined,
): Issue | undefined => (id ? b?.issues.find((i) => i.id === id) : undefined);
/** The task page's `?id=`: an issue id, or a task key as people type it (HUB-1, hub-1, a ticket key, an older ID). */
export function issueByRef(
  b: Board | undefined,
  ref: string | null | undefined,
): Issue | undefined {
  const r = String(ref ?? '').trim();
  if (!r) return undefined;
  const byId = issueById(b, r);
  if (byId) return byId;
  const k = r.toUpperCase();
  const list = b?.issues ?? [];
  return (
    list.find((i) => taskId(i).toUpperCase() === k) ??
    list.find((i) => !!i.key && i.key.toUpperCase() === k) ??
    list.find((i) => (i.space_aliases ?? []).some((a) => a.toUpperCase() === k))
  );
}
/** A requirement's name: its ticket key before the title, unless the title already starts with it. */
/** A requirement the board grouped without a name of its own shows this until an agent or the user names it. */
export const UNNAMED_REQ = (): string => t('Untitled requirement');

/** True when the requirement has no name yet (projectName then answers Untitled requirement). */
export const projectUnnamed = (p: Project | undefined) => !!p && !(p.title ?? '').trim();

export const projectName = (p: Project | undefined) => {
  if (!p) return t('Unsorted');
  const tv = (p.title ?? '').trim();
  if (!tv) return p.key ? `${p.key} ${UNNAMED_REQ()}` : UNNAMED_REQ();
  return p.key && !tv.toUpperCase().startsWith(p.key.toUpperCase()) ? `${p.key} ${tv}` : tv;
};

export function issuePrs(i: Issue): Pr[] {
  const out: Pr[] = [];
  const seen = new Set<string>();
  for (const w of i.workspaces)
    for (const p of w.prs ?? [])
      if (!seen.has(p.url)) {
        seen.add(p.url);
        out.push(p);
      }
  return out;
}

export const needsMe = (i: Issue) => i.column === 'attention' || !!i.ci_red;
export const isLive = (i: Issue) => i.workspaces.some((w) => w.live);

/** Dashed project pill + "Auto-filed · evidence" when a rule (not the user, not the issue's own key) put it there. */
export function isAutoMember(b: Board | undefined, i: Issue): boolean {
  const m = i.membership;
  const p = projectById(b, i.project_id);
  if (!p || !m || m.locked || m.source === 'manual' || m.source === 'inbox' || m.source === 'agent')
    return false;
  if (m.source === 'ticket' && i.key && p.key && i.key === p.key) return false;
  return true;
}

/** `prio`: a Priority, 'none' (unset) or '' (all). `tag`: a tag id or ''. `agent`: an agent tier (profile, e.g. opus) or ''. */
/** `space`: the project switcher (design P2, 2026-12-20): a space key (SHOP, HUB …); '' = All projects. */
export type Filters = {
  repo: string;
  mine: boolean;
  /** Only requirements that still have a task in progress (all of their tasks shown); a done requirement drops out. */
  active: boolean;
  archived: boolean;
  older: boolean;
  q: string;
  prio: string;
  tag: string;
  agent: string;
  space: string;
};
export const EMPTY_FILTERS: Filters = {
  repo: '',
  mine: false,
  active: false,
  archived: false,
  older: false,
  q: '',
  prio: '',
  tag: '',
  agent: '',
  space: '',
};

/** A space by key (board `spaces`). */
export const spaceByKey = (
  b: Board | undefined,
  key: string | null | undefined,
): Space | undefined => (key ? (b?.spaces ?? []).find((x) => x.key === key) : undefined);

/** The switcher's two-letter mark: "Shop" -> SH, "Labs" -> LA; a name that does not start with a Latin letter or digit keeps its first two characters. */
export function spaceMark(s: Pick<Space, 'key' | 'name'>): string {
  const n = (s.name || s.key || '').trim();
  const latin = n.replace(/[^A-Za-z0-9]/g, '');
  return /^[A-Za-z0-9]/.test(n) && latin ? latin.slice(0, 2).toUpperCase() : n.slice(0, 2);
}

/** The first crumb of the board's views: the chosen space's name, else All projects. */
export const spaceCrumb = (b: Board | undefined, key: string) =>
  spaceByKey(b, key)?.name ?? (key || t('All projects'));

/** Whether an agent of tier `profile` (opus / sonnet / codex) works on the issue: a hub run of that profile, or a
 *  conversation whose model maps to the tier's letter. */
export function issueHasAgent(i: Issue, profile: string): boolean {
  const L = profileLetter(profile);
  return i.workspaces.some(
    (w) => w.run?.profile === profile || agentLetter(w.model || w.run?.model) === L,
  );
}

/** Requirement ids with a task in progress; a task outside any requirement counts only when it is in progress itself. */
export function activeIssueFilter(list: Issue[]): (i: Issue) => boolean {
  const live = new Set(list.filter((i) => i.column === 'running' && i.project_id).map((i) => i.project_id));
  return (i) => (i.project_id ? live.has(i.project_id) : i.column === 'running');
}

export function filterIssues(b: Board | undefined, list: Issue[], f: Filters): Issue[] {
  const q = f.q.trim().toLowerCase();
  const kept = list.filter((i) => {
    if (i.archived && !f.archived) return false;
    if (f.space && i.space !== f.space) return false;
    if (f.repo && i.repo !== f.repo) return false;
    if (f.mine && !needsMe(i)) return false;
    if (f.prio && (f.prio === 'none' ? !!i.priority : i.priority !== f.prio)) return false;
    if (f.tag && !(i.tags ?? []).includes(f.tag)) return false;
    if (f.agent && !issueHasAgent(i, f.agent)) return false;
    if (q) {
      const p = projectById(b, i.project_id);
      const tagNames = (i.tags ?? []).map((tv) => tagById(b, tv)?.name ?? '');
      const hay = [
        i.title,
        i.key,
        i.repo,
        i.needs,
        i.last_step,
        p && projectName(p),
        ...tagNames,
        ...i.workspaces.map((w) => w.branch),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  // Decided on what the other filters kept: an archived or out-of-space task in progress must not keep a lane whose
  // visible tasks are all done (2026-12-21: such a lane showed only "Show 3 earlier").
  if (!f.active) return kept;
  const active = activeIssueFilter(kept);
  return kept.filter(active);
}

/** Repos with live issues, in first-seen order, with counts. */
export function repoFacets(list: Issue[]): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const i of list) if (i.repo && !i.archived) m.set(i.repo, (m.get(i.repo) ?? 0) + 1);
  return [...m.entries()];
}

/** Done shows the last 24 hours (of the server clock) unless `older` is on. */
export function splitDone(
  cards: Issue[],
  now: number,
  older: boolean,
): { shown: Issue[]; hidden: number } {
  if (older) return { shown: cards, hidden: 0 };
  const cut = now - 86400;
  const shown = cards.filter((i) => i.last_at >= cut);
  return { shown, hidden: cards.length - shown.length };
}

/** The two latest major events for the danmaku row under the filters (the draft's `.dm` caps). */
export function latestMajor(b: Board | undefined, n = 2): BoardEvent[] {
  return (b?.events ?? [])
    .filter((e) => e.major || e.kind === 'ci_red')
    .sort((x, y) => y.ts - x.ts)
    .slice(0, n);
}

export function keyOfRef(b: Board | undefined, ref: string): string {
  const id = ref.startsWith('issue:') ? ref.slice(6) : '';
  const i = issueById(b, id);
  if (!i) return '';
  return i.key || projectById(b, i.project_id)?.key || '';
}

// ---- priority, tags, relations (docs/api-v3.md § H) ---------------------------------------------------
/** [id, label, board-v2 glyph, Material Symbol] in rank order. */
export const PRIORITIES = lazyRows<readonly [Priority, string, string, string]>([
  ['urgent', () => t('Urgent'), '⇈', 'keyboard_double_arrow_up'],
  ['high', () => t('High'), '↑', 'keyboard_arrow_up'],
  ['medium', () => t('Medium'), '=', 'drag_handle'],
  ['low', () => t('Low'), '↓', 'keyboard_arrow_down'],
]);
export const prioOf = (p: string | null | undefined) => PRIORITIES.find((x) => x[0] === p);
export const prioRank = (p: string | null | undefined) => {
  const n = PRIORITIES.findIndex((x) => x[0] === p);
  return n < 0 ? PRIORITIES.length : n;
};

export const tagById = (b: Board | undefined, id: string): Tag | undefined =>
  b?.tags?.find((tv) => tv.id === id);
export const issueTags = (b: Board | undefined, i: Issue): Tag[] =>
  (i.tags ?? []).map((id) => tagById(b, id)).filter((tv): tv is Tag => !!tv);

export const RELATION_LABEL: Record<RelationType, string> = {
  get blocks() {
    return t('Blocks');
  },
  get blocked_by() {
    return t('Blocked by');
  },
  get related() {
    return t('Related');
  },
  get duplicate() {
    return t('Duplicate');
  },
};
export const RELATION_TYPES: RelationType[] = ['blocks', 'blocked_by', 'related', 'duplicate'];

/** Pending approvals of an issue: the issue's own list (server), else the board's list matched by issue / run. */
export function issueApprovals(b: Board | undefined, i: Issue): ApprovalX[] {
  const own = (i as IssueX).approvals;
  if (Array.isArray(own)) return own.filter((a) => a.state === 'pending');
  const runs = new Set(i.workspaces.map((w) => w.run?.id).filter(Boolean));
  return ((b?.approvals ?? []) as ApprovalX[]).filter(
    (a) => a.state === 'pending' && (a.issue_id === i.id || runs.has(a.run_id)),
  );
}
export const issueRunRequests = (i: Issue): RunRequest[] =>
  ((i as IssueX).run_requests ?? []).filter((r) => r.state === 'pending');

/** Every issue below `id` (children of children…), to keep the parent picker free of cycles. */
export function descendants(b: Board | undefined, id: string): Set<string> {
  const out = new Set<string>();
  const walk = (x: string) => {
    for (const i of b?.issues ?? [])
      if (i.parent_id === x && !out.has(i.id)) {
        out.add(i.id);
        walk(i.id);
      }
  };
  walk(id);
  return out;
}

// ---- column moves (drag and drop, Shift+arrows, optimistic writes) ------------------------------------
export const COLUMN_IDS = COLS.map((c) => c[0]);
/** The neighbouring column (dir -1 left, +1 right), or null at the edge. */
export function shiftColumn(col: Column, dir: -1 | 1): Column | null {
  const n = COLUMN_IDS.indexOf(col) + dir;
  return COLUMN_IDS[n] ?? null;
}
/** The board with one issue placed by hand in a column (column_source manual). Pure; used for optimistic updates. */
export function withColumn(b: Board, id: string, col: Column): Board {
  return {
    ...b,
    issues: b.issues.map((i) =>
      i.id === id ? { ...i, column: col, column_source: 'manual' as const } : i,
    ),
  };
}
/** Any patch of one issue (optimistic writes). */
export function withIssue(b: Board, id: string, patch: Partial<IssueX>): Board {
  return { ...b, issues: b.issues.map((i) => (i.id === id ? { ...i, ...patch } : i)) };
}

// ---- list view: sort and group ----------------------------------------------------------------------
export type SortBy = '' | 'key' | 'title' | 'priority' | 'project' | 'repo' | 'updated' | 'column';
const colRank = (c: string) => COLUMN_IDS.indexOf(c as Column);
/** Stable sort. Default ('') = column order, then priority, then latest activity first. */
export function sortIssues(
  b: Board | undefined,
  list: Issue[],
  by: SortBy,
  desc: boolean,
): Issue[] {
  const name = (i: Issue) => projectName(projectById(b, i.project_id));
  const cmp: Record<string, (x: Issue, y: Issue) => number> = {
    // the ID the row shows (HUB-12, a ticket key, #7); rows without one last
    key: (x, y) => {
      const [a, c] = [taskId(x), taskId(y)];
      return Number(!a) - Number(!c) || a.localeCompare(c, 'zh-CN', { numeric: true });
    },
    title: (x, y) => x.title.localeCompare(y.title, 'zh-CN'),
    priority: (x, y) => prioRank(x.priority) - prioRank(y.priority),
    project: (x, y) => name(x).localeCompare(name(y), 'zh-CN'),
    repo: (x, y) => (x.repo || '~').localeCompare(y.repo || '~'),
    updated: (x, y) => y.last_at - x.last_at,
    column: (x, y) => colRank(x.column) - colRank(y.column),
  };
  const base = (x: Issue, y: Issue) =>
    colRank(x.column) - colRank(y.column) ||
    prioRank(x.priority) - prioRank(y.priority) ||
    y.last_at - x.last_at;
  const f = by ? cmp[by]! : base;
  return list
    .map((i, n) => [i, n] as const)
    .sort(([x, a], [y, c]) => (desc ? -f(x, y) : f(x, y)) || a - c)
    .map(([i]) => i);
}

export type Group = { key: string; label: string; color?: string; items: Issue[] };
/** Groups in column order ('' = by column), by requirement (most issues first, Unsorted last), or one group. */
export function groupIssues(
  b: Board | undefined,
  list: Issue[],
  by: '' | 'project' | 'none',
): Group[] {
  if (by === 'none') return [{ key: 'all', label: t('All'), items: list }];
  if (by === 'project') {
    const m = new Map<string, Issue[]>();
    for (const i of list) m.set(i.project_id ?? '', [...(m.get(i.project_id ?? '') ?? []), i]);
    return [...m.entries()]
      .map(([pid, items]) => {
        const p = projectById(b, pid);
        return { key: pid || 'inbox', label: projectName(p), color: p?.color || '#738496', items };
      })
      .sort(
        (x, y) =>
          Number(x.key === 'inbox') - Number(y.key === 'inbox') || y.items.length - x.items.length,
      );
  }
  return COLS.map(([id, label]) => ({
    key: id,
    label,
    items: list.filter((i) => i.column === id),
  })).filter((g) => g.items.length);
}

/** One claim as a line (the tooltip of the panel's Latest progress): who, what it holds, its own status, when. */
export function claimText(c: Claim, now: number): string {
  const who = `${c.agent === 'codex' ? 'Codex' : c.agent === 'claude' ? 'Claude' : 'agent'}${c.title ? t(' "{title}"', { title: c.title }) : ''}`;
  const what = [
    c.issue_key ? t('Claimed {issue_key}', { issue_key: c.issue_key }) : '',
    c.requirement
      ? t('Filed under the requirement "{requirement}"{v1}', {
          requirement: c.requirement,
          v1: c.theme ? t(' ({theme})', { theme: c.theme }) : '',
        })
      : '',
  ]
    .filter(Boolean)
    .join(t(', '));
  const tail = [
    c.text ? t('“{text}”', { text: c.text }) : '',
    c.updated_at ? ago(c.updated_at, now) : '',
    c.live === false ? t('Conversation ended') : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return [who, what, tail].filter(Boolean).join(' · ');
}

/** The agent's own progress on a task (its newest claim with one): "60" percent or "3/5" steps.
 *  `wrapping`: the agent reports everything done (100%) while the task is still In progress. A full bar there reads
 *  as finished, so the views say "Wrapping up" next to it (`title` says so too). */
export function agentProgress(
  i: Pick<Issue, 'claims'> & Partial<Pick<Issue, 'column'>>,
): { pct: number; label: string; title: string; wrapping: boolean } | null {
  const c = [...(i.claims ?? [])]
    .sort((a, z) => (z.updated_at ?? 0) - (a.updated_at ?? 0))
    .find((x) => x.progress);
  const v = c?.progress;
  if (!v) return null;
  const m = /^(\d+)\/(\d+)$/.exec(v);
  const pct = m
    ? Math.round((Number(m[1]) / Number(m[2])) * 100)
    : Math.max(0, Math.min(100, Number(v)));
  if (!Number.isFinite(pct)) return null;
  const wrapping = pct >= 100 && i.column === 'running';
  const title = m
    ? t('Step {v0} of {v1} ({pct}%)', { v0: m[1]!, v1: m[2]!, pct })
    : t('Progress {pct}%', { pct });
  return {
    pct,
    label: m ? `${m[1]}/${m[2]}` : `${pct}%`,
    title: wrapping ? `${title} · ${t('Wrapping up')}` : title,
    wrapping,
  };
}
