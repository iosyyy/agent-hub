// Fields the server already sends (docs/api-v3.md § H) that shared/types.ts does not carry yet. shared/types.ts is
// generated from the Python side, which this track does not touch; these extend it locally and stay optional.
import type { Approval, Board, Issue } from '@shared/types';

/** A pending "start a run" request an agent filed through MCP `start_run` (it waits for the user's click). */
export type RunRequest = {
  id: string;
  issue_id: string;
  profile: string;
  budget_usd: number | null;
  note: string | null;
  requested_by: string | null;
  state: string;
  run_id: string | null;
  error: string | null;
  created_at: number | null;
  decided_at: number | null;
};

export type ApprovalX = Approval & {
  summary?: string;
  remember?: boolean;
  requested_by?: string;
  message?: string;
  created_at?: number | null;
  issue_id?: string;
};

export type IssueX = Issue & { approvals?: ApprovalX[]; run_requests?: RunRequest[] };
export type BoardX = Board & { run_requests?: RunRequest[]; approvals?: ApprovalX[] };

export type UploadReply = { ok: true; id: string; path: string; url: string };
export type DocDetail = {
  doc: { id: string; title: string; kind: string; url: string };
  links: Array<{ issue_id?: string; project_id?: string }>;
};
