// The worktrees page's API shapes (docs/api-v3.md § I, agent_hub/worktrees.py).

export type Maker = 'hub' | 'claude' | 'antigravity' | 'codex' | 'other';
export type WorktreeState = 'cleanable' | 'dirty' | 'unpushed' | 'in_use' | 'keep';

export type WorktreeRow = {
  path: string;
  /** The path as shown: `<repo folder>/…`, `~/…`. */
  short: string;
  repo: string;
  repo_path: string;
  branch: string;
  head?: string;
  maker: Maker;
  maker_by?: 'path' | 'session';
  issue_id: string | null;
  /** The task's ID (`HUB-1`, a ticket key, `#12`); '' when no task works in it. */
  task: string;
  task_title?: string;
  task_done?: boolean;
  /** The workspace working in it (for the workspace page); null when none. */
  wid: string | null;
  run_id?: string | null;
  state: WorktreeState;
  /** in_use: hub | session | process | locked; keep: task_open | recent | unchecked. */
  reason: string;
  dirty: number | null;
  unpushed: number | null;
  note?: string;
  touched_at?: number;
  /** null until measured (`size_pending`), or when it could not be measured. */
  size_kb: number | null;
  size_pending: boolean;
  /** Dry run only: ignored files that would be deleted with it (not what a build puts back); null = git could not tell. */
  local?: string[] | null;
  local_count?: number;
};

export type WorktreeList = {
  worktrees: WorktreeRow[];
  scanning: boolean;
  scanned_at: number | null;
  took_ms: number | null;
  sizes_pending: number;
  error: string;
};

/** Why a path was left: gone | in_use | dirty | unpushed | keep | failed (`note` then holds git's message). */
export type SkippedRow = WorktreeRow & { why: string };

export type CleanupReply = {
  ok: true;
  dry_run: boolean;
  would_remove: WorktreeRow[];
  removed: WorktreeRow[];
  skipped: SkippedRow[];
  freed_kb: number;
};
