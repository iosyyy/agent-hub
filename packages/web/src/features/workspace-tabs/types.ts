// Reply shapes of the § G / § I / § K / § H routes the workspace screens use (docs/api-v3.md), written from
// agent_hub/server/routes_git.py, routes_workspace.py, routes_chat.py, routes_issues.py and the modules behind them.
// shared/types.ts (generated) does not carry these yet; they should move to scripts/api_schema.py.
import type { Chat, Pr } from '@shared/types';

export type DirtyEntry = { path: string; status: string };

export type GitPr = Pick<Pr, 'url' | 'number' | 'state' | 'draft' | 'title' | 'ci' | 'review'>;

export type GitStatus = {
  repo: string;
  dir: string;
  branch: string | null;
  base: string | null;
  base_ref: string | null;
  ahead: number;
  behind: number;
  dirty: DirtyEntry[];
  rebase_in_progress: boolean;
  conflicts: string[];
  remote: boolean;
  remote_branch?: boolean;
  pr: GitPr | null;
  can: { push: boolean; pr_create: boolean; pr_update: boolean; rebase: boolean; merge: boolean };
  workspace?: string;
  merge_blocked?: string;
};

export type DiffStatus = 'A' | 'M' | 'D' | 'R';

export type DiffFile = {
  path: string;
  old_path: string | null;
  status: DiffStatus;
  adds: number | null;
  dels: number;
  binary: boolean;
};

export type DiffFiles = { base: string | null; base_ref?: string | null; files: DiffFile[] };

export type DiffLine = { t: ' ' | '+' | '-'; a: number | null; b: number | null; text: string };
export type Hunk = { header: string; lines: DiffLine[] };
export type FileDiff = { path: string; hunks: Hunk[]; binary: boolean; too_large: boolean };

export type Side = 'new' | 'old';

export type ReviewComment = {
  id: string;
  wid: string;
  path: string;
  line: number;
  side: Side;
  text: string;
  quote: string;
  sent: boolean;
  sent_at: number | null;
  created_at: number | null;
};

export type ReviewSendReply = { ok: true; via: 'run' | 'copy'; text: string; sent: number };

export type PrComment = {
  author: string;
  body: string;
  url: string;
  created_at: string;
  path?: string | null;
  line?: number | null;
};

export type RebaseReply = {
  ok: boolean;
  head?: string;
  onto?: string;
  note?: string;
  conflicts?: string[];
  error?: string;
};

export type ProcessKind = 'setup' | 'agent' | 'cleanup' | 'dev';

export type ProcessInfo = {
  id: string;
  run_id: string | null;
  wid: string | null;
  kind: ProcessKind | string;
  state: string;
  pid: number | null;
  port: number | null;
  cwd: string | null;
  started_at: number | null;
  ended_at: number | null;
  exit: number | null;
  log_tail: string[];
};

export type DevInfo = {
  state: 'none' | 'starting' | 'running' | 'stopped' | 'failed' | string;
  port: number | null;
  url: string | null;
  preview_url: string | null;
  error?: string | null;
};

export type ProfileSetting = {
  name: string;
  label: string;
  executor: string;
  model: string;
  cap: number | null;
  extra_args: string[];
  mcp_config: string | null;
  use_for: string;
  locked?: Record<string, boolean>;
};

export type ExecutorCheck = {
  ok: boolean;
  at: number;
  ms: number;
  /** one short line (escapes removed; a known failure says what to do) */
  note: string;
  /** the folder the check ran in */
  dir?: string;
  /** the raw output when it says more than the note (last 2000 characters) */
  detail?: string;
};
export type ExecutorInfo = {
  name: string;
  label: string;
  installed: boolean;
  path: string | null;
  version?: string;
  tested?: boolean;
  checked?: string;
  docs?: string;
  last_check?: ExecutorCheck;
};

export type SettingsData = {
  profiles: Record<string, ProfileSetting>;
  default_profile: string;
  editor: string | null;
  editor_resolved?: { kind: string; value: string } | null;
  terminal_app: string;
  locked?: Record<string, boolean>;
  switches: Record<string, boolean>;
  executors?: ExecutorInfo[];
  /** The user's config file (<data>/config.json), for the "can only be changed in …" notes. */
  config_path?: string;
  /** The deployed skin and the ones available (docs/api-v3.md § L); PATCH {ui: {skin}} saves it. */
  ui?: {
    skin: string;
    skins: string[];
    wip?: Record<string, number>;
    lang?: 'en' | 'zh';
    langs?: Array<'en' | 'zh'>;
  };
};

export type RepoSetting = {
  name: string;
  short: string;
  side: string;
  github?: string | null;
  path: string | null;
  path_configured?: string | null;
  locked?: Record<string, boolean>;
  setup_script: string | null;
  cleanup_script: string | null;
  dev_script: string | null;
  dev_port_env: string;
  copy_files: string[];
};

export type SlashCommand = {
  name: string;
  description: string;
  scope: 'user' | 'project' | 'skill' | string;
};

export type WorktreeRow = {
  path: string;
  repo: string;
  repo_path?: string;
  branch: string;
  exists?: boolean;
  size_kb: number | null;
  run_id: string | null;
  issue_id: string | null;
  run_state: string | null;
  orphaned: boolean;
  note?: string;
};

export type CleanupReply = {
  ok: true;
  dry_run: boolean;
  would_remove: WorktreeRow[];
  removed: WorktreeRow[];
  kept: WorktreeRow[];
};

export type ApprovalRow = {
  id: string;
  run_id: string;
  tool: string;
  summary?: string;
  input_summary: string;
  state: string;
  remember?: boolean;
  issue_id?: string;
  created_at?: number | null;
};

/** GET /api/v2/chats/<id> returns more than the generated Chat type (agent_hub/chat.py to_json). */
export type ChatRow = Chat & {
  title?: string | null;
  forked_from?: string | null;
  error?: string | null;
  turns?: number;
  running?: boolean;
  open?: boolean;
};

export type UploadReply = { ok: true; id: string; path: string; url: string };
