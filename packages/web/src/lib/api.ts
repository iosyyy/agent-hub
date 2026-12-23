// Typed client for the Agent Hub API (docs/api-v2.md, api-v3.md). Same origin in production (the Python server
// serves this export and the API on one port); `next dev` rewrites /api/* to the dev backend.
import type {
  BlogReply,
  Board,
  CreateDocBody,
  CreateDocReply,
  CreateIssueBody,
  CreateIssueReply,
  CreateProjectBody,
  CreateProjectReply,
  DispatchBody,
  DispatchReply,
  DocDetail as DocDetailV2,
  DocLinkBody,
  DocsRootsReply,
  DocsRootsWriteReply,
  DocsTree,
  HandoverBody,
  HandoverPreview,
  HandoverReply,
  InboxAcceptBody,
  IssueMetaBody,
  MoveSessionBody,
  OkReply,
  PatchIssueBody,
  PatchPlanBody,
  PatchProjectBody,
  PlanReply,
  RelationType,
  ReworkReply,
  Run,
  RunLogResponse,
  RunMessageBody,
  SearchResponse,
  SplitBody,
  SuggestNameReply,
  Tag,
  TimelinePage,
  WriteError,
} from '@shared/types';

import { t } from '@/i18n';

import fixtureJson from '../fixtures/board-v2.json';
import type { ApprovalX, DocDetail, RunRequest, UploadReply } from './types-extra';
import { markUserMove } from './user-moves';

export const BOARD_URL = '/api/v2/board';

/** An API failure with a sentence for people (Chinese) and the HTTP status (0 = no answer at all). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
  /** True when nothing answered (server down, static preview): the board falls back to the sample data. */
  get unreachable() {
    return this.status === 0 || this.status === 404;
  }
}

export type BoardResult =
  | { kind: 'board'; board: Board; etag: string }
  | { kind: 'not-modified' }
  | { kind: 'fixture'; board: Board };

type Fetch = typeof fetch;

export function normalizeBoard(raw: unknown): Board {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Partial<Board>;
  const arr = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
  const board: Board = {
    ...(b as Board),
    now: Number(b.now) || Date.now() / 1000,
    version: String(b.version ?? ''),
    health: arr(b.health),
    agents: arr(b.agents),
    projects: arr(b.projects),
    issues: arr(b.issues).map((i) => ({
      ...i,
      workspaces: arr(i.workspaces).map((w) => ({ ...w, prs: arr(w.prs) })),
      docs: arr(i.docs),
      tags: arr(i.tags),
      children: arr(i.children),
      relations: arr(i.relations),
      ...('approvals' in i ? { approvals: arr((i as { approvals?: unknown[] }).approvals) } : {}),
      ...('run_requests' in i
        ? { run_requests: arr((i as { run_requests?: unknown[] }).run_requests) }
        : {}),
      membership: i.membership ?? { source: 'inbox', evidence: '', locked: false },
    })),
    prs: arr(b.prs),
    events: arr(b.events),
    inbox_suggestions: arr(b.inbox_suggestions),
    tags: arr(b.tags),
    approvals: arr(b.approvals),
  };
  return board;
}

export const fixtureBoard = (): Board => normalizeBoard(structuredClone(fixtureJson));

/**
 * GET /api/v2/board with If-None-Match. 304 -> not-modified. On the first load, when nothing answers (network error
 * or 404, e.g. a static preview without the server), returns the bundled fixture; later failures throw so the last
 * good board stays on screen with an error note.
 */
export async function fetchBoard(opts: {
  etag?: string;
  firstLoad: boolean;
  fetchImpl?: Fetch;
}): Promise<BoardResult> {
  const f = opts.fetchImpl ?? fetch;
  let r: Response;
  try {
    r = await f(BOARD_URL, {
      headers: opts.etag ? { 'If-None-Match': opts.etag } : {},
      cache: 'no-store',
    });
  } catch {
    if (opts.firstLoad) return { kind: 'fixture', board: fixtureBoard() };
    throw new ApiError(
      t('Can\'t reach Agent Hub; showing cached data'),
      0,
    );
  }
  if (r.status === 304) return { kind: 'not-modified' };
  if (!r.ok) {
    if (opts.firstLoad && r.status === 404) return { kind: 'fixture', board: fixtureBoard() };
    throw new ApiError(await errorText(r), r.status);
  }
  let data: unknown;
  try {
    data = await r.json();
  } catch {
    throw new ApiError(t('Board data is malformed'), r.status);
  }
  return { kind: 'board', board: normalizeBoard(data), etag: r.headers.get('ETag') ?? '' };
}

async function errorText(r: Response): Promise<string> {
  try {
    const j = (await r.clone().json()) as Partial<WriteError>;
    if (j && typeof j.error === 'string' && j.error) return j.error;
  } catch {
    /* not JSON */
  }
  const tv = await r.text().catch(() => '');
  return tv && tv.length < 200 ? tv : t('Request failed ({status})', { status: r.status });
}

/** The decision token the server stamps into the pages it serves (`<meta name="agent-hub-token">`, docs/api-v3.md § H). */
export function decisionToken(
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): string {
  return doc?.querySelector('meta[name="agent-hub-token"]')?.getAttribute('content')?.trim() ?? '';
}

export const NO_TOKEN = (): string =>
  t(
    'No approval token. Open this page from Agent Hub',
  );

type Method = 'POST' | 'PATCH' | 'DELETE';
type WriteOpts = { token?: boolean; doc?: Document };

/**
 * Writes: JSON body, header X-Agent-Hub: 1 (the server refuses writes without it). Decision routes (approvals,
 * run requests) also send X-Agent-Hub-Token read from the page. Errors carry the server's sentence.
 */
export async function write<T>(
  method: Method,
  path: string,
  body: unknown,
  fetchImpl?: Fetch,
  opts: WriteOpts = {},
): Promise<T> {
  const f = fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Agent-Hub': '1',
  };
  if (opts.token) {
    const tv = decisionToken(opts.doc);
    if (!tv) throw new ApiError(NO_TOKEN(), 403);
    headers['X-Agent-Hub-Token'] = tv;
  }
  let r: Response;
  try {
    r = await f(path, { method, headers, body: JSON.stringify(body ?? {}) });
  } catch {
    throw new ApiError(t('Can\'t reach Agent Hub; not saved'), 0);
  }
  if (!r.ok) throw new ApiError(await errorText(r), r.status);
  try {
    return (await r.json()) as T;
  } catch {
    throw new ApiError(
      t('Bad response; may not be saved'),
      r.status,
    );
  }
}

/** GET a JSON read route (runs, docs, search). */
export async function read<T>(path: string, fetchImpl?: Fetch, signal?: AbortSignal): Promise<T> {
  const f = fetchImpl ?? fetch;
  let r: Response;
  try {
    r = await f(path, { cache: 'no-store', signal });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(t('Can\'t reach Agent Hub'), 0);
  }
  if (!r.ok) throw new ApiError(await errorText(r), r.status);
  try {
    return (await r.json()) as T;
  } catch {
    throw new ApiError(t('Bad response from Agent Hub'), r.status);
  }
}

const enc = encodeURIComponent;

// ---- issues -----------------------------------------------------------------------------------------
export const createIssue = (body: CreateIssueBody, fetchImpl?: Fetch) =>
  write<CreateIssueReply>('POST', '/api/v2/issues', body, fetchImpl);
export const patchIssue = (id: string, body: PatchIssueBody, fetchImpl?: Fetch) => {
  markUserMove(id); // the user moved / edited it: the board does not animate its re-placement
  return write<OkReply>('PATCH', `/api/v2/issues/${enc(id)}`, body, fetchImpl);
};
export type MetaBody = IssueMetaBody;
export const patchIssueMeta = (id: string, body: MetaBody, fetchImpl?: Fetch) =>
  write<OkReply & { changed: string[] }>(
    'PATCH',
    `/api/v2/issues/${enc(id)}/meta`,
    body,
    fetchImpl,
  );
export const createTag = (body: { name: string; color?: string }, fetchImpl?: Fetch) =>
  write<OkReply & { tag: Tag }>('POST', '/api/v2/tags', body, fetchImpl);
export const addIssueTag = (
  id: string,
  body: { name?: string; tag_id?: string; color?: string },
  fetchImpl?: Fetch,
) => write<OkReply & { tag?: Tag }>('POST', `/api/v2/issues/${enc(id)}/tags`, body, fetchImpl);
export const createRelation = (
  id: string,
  body: { type: RelationType; issue_id: string },
  fetchImpl?: Fetch,
) => write<OkReply>('POST', `/api/v2/issues/${enc(id)}/relations`, body, fetchImpl);
export const deleteRelation = (rid: string, fetchImpl?: Fetch) =>
  write<OkReply>('DELETE', `/api/v2/relations/${enc(rid)}`, {}, fetchImpl);
export const moveSession = (body: MoveSessionBody, fetchImpl?: Fetch) =>
  write<OkReply>('POST', '/api/v2/sessions/move', body, fetchImpl);

// ---- runs -------------------------------------------------------------------------------------------
export const dispatchIssue = (id: string, body: DispatchBody, fetchImpl?: Fetch) =>
  write<DispatchReply>('POST', `/api/v2/issues/${enc(id)}/dispatch`, body, fetchImpl);
export const getHandover = (wid: string, fetchImpl?: Fetch) =>
  read<HandoverPreview>(`/api/v2/workspaces/${enc(wid)}/handover`, fetchImpl);
export const handOver = (wid: string, body: HandoverBody, fetchImpl?: Fetch) =>
  write<HandoverReply>('POST', `/api/v2/workspaces/${enc(wid)}/handover`, body, fetchImpl);
export const getPlan = (pid: string, fetchImpl?: Fetch) =>
  read<PlanReply>(`/api/v2/projects/${enc(pid)}/plan`, fetchImpl);
export const splitRequirement = (pid: string, body: SplitBody, fetchImpl?: Fetch) =>
  write<OkReply & PlanReply>('POST', `/api/v2/projects/${enc(pid)}/plan`, body, fetchImpl);
export const patchPlan = (id: string, body: PatchPlanBody, fetchImpl?: Fetch) =>
  write<OkReply & PlanReply>('PATCH', `/api/v2/plans/${enc(id)}`, body, fetchImpl);
export const planAct = (
  id: string,
  act: 'start' | 'save' | 'drop' | 'pause' | `tasks/${string}/${'skip' | 'resume'}`,
  body: { on?: boolean; stop?: boolean; add_usd?: number } = {},
  fetchImpl?: Fetch,
) => write<OkReply & PlanReply>('POST', `/api/v2/plans/${enc(id)}/${act}`, body, fetchImpl);
export const setRework = (rid: string, on: boolean, fetchImpl?: Fetch) =>
  write<ReworkReply>('POST', `/api/v2/runs/${enc(rid)}/rework`, { on }, fetchImpl);
export const sendRework = (rid: string, fetchImpl?: Fetch) =>
  write<ReworkReply>('POST', `/api/v2/runs/${enc(rid)}/rework/send`, {}, fetchImpl);
export const stopRun = (rid: string, fetchImpl?: Fetch) =>
  write<OkReply>('POST', `/api/v2/runs/${enc(rid)}/stop`, {}, fetchImpl);
export const messageRun = (rid: string, body: RunMessageBody, fetchImpl?: Fetch) =>
  write<OkReply & { run?: Run }>('POST', `/api/v2/runs/${enc(rid)}/message`, body, fetchImpl);
export const getRun = (rid: string, tail = 200, fetchImpl?: Fetch) =>
  read<RunLogResponse>(`/api/v2/runs/${enc(rid)}?tail=${tail}`, fetchImpl);

// ---- requirements, inbox, docs, events ------------------------------------------------------------------
export const createProject = (body: CreateProjectBody, fetchImpl?: Fetch) =>
  write<CreateProjectReply>('POST', '/api/v2/projects', body, fetchImpl);
export const patchProject = (id: string, body: PatchProjectBody, fetchImpl?: Fetch) =>
  write<OkReply>('PATCH', `/api/v2/projects/${enc(id)}`, body, fetchImpl);
/** "Rename with AI": asks the inbox AI for a short requirement name. A proposal only; nothing is saved. */
export const suggestProjectName = (id: string, fetchImpl?: Fetch) =>
  write<SuggestNameReply>('POST', `/api/v2/projects/${enc(id)}/suggest-name`, {}, fetchImpl);
export const inboxAccept = (body: InboxAcceptBody, fetchImpl?: Fetch) =>
  write<OkReply>('POST', '/api/v2/inbox/accept', body, fetchImpl);
export const inboxClassify = (fetchImpl?: Fetch) =>
  write<OkReply & { started: boolean; message: string }>(
    'POST',
    '/api/v2/inbox/classify',
    {},
    fetchImpl,
  );
/** A task the hub filed itself (agent_hub.autofile) goes back to Unsorted and is never filed by the hub again. */
export const undoAutofile = (issueId: string, fetchImpl?: Fetch) =>
  write<OkReply & { undone: boolean }>(
    'POST',
    '/api/v2/inbox/autofile/undo',
    { issue_id: issueId },
    fetchImpl,
  );
export const createDoc = (body: CreateDocBody, fetchImpl?: Fetch) =>
  write<CreateDocReply>('POST', '/api/v2/docs', body, fetchImpl);
export const linkDoc = (id: string, body: DocLinkBody, fetchImpl?: Fetch) =>
  write<OkReply>('POST', `/api/v2/docs/${enc(id)}/link`, body, fetchImpl);
export const getDoc = (id: string, fetchImpl?: Fetch) =>
  read<DocDetail>(`/api/v2/docs/${enc(id)}`, fetchImpl);
// ---- docs space (design D1; docs/api-v2.md "Docs space") ------------------------------------------------
export const getDocsTree = (fetchImpl?: Fetch, signal?: AbortSignal) =>
  read<DocsTree>('/api/v2/docs', fetchImpl, signal);
/** GET /api/v2/docs?counts=1: doc totals per space only (the sidebar's Docs count for the chosen project). */
export type DocCounts = { total: number; spaces: { key: string; count: number }[] };
export const getDocCounts = (fetchImpl?: Fetch, signal?: AbortSignal) =>
  read<DocCounts>('/api/v2/docs?counts=1', fetchImpl, signal);
export const getDocDetail = (id: string, fetchImpl?: Fetch, signal?: AbortSignal) =>
  read<DocDetailV2>(`/api/v2/docs/${enc(id)}`, fetchImpl, signal);
export const getBlog = (before?: string | null, fetchImpl?: Fetch, signal?: AbortSignal) =>
  read<BlogReply>(`/api/v2/blog${before ? `?before=${enc(before)}` : ''}`, fetchImpl, signal);
export const getDocsRoots = (fetchImpl?: Fetch) =>
  read<DocsRootsReply>('/api/v2/settings/docs-roots', fetchImpl);
export const addDocsRoot = (path: string, fetchImpl?: Fetch) =>
  write<DocsRootsWriteReply>('POST', '/api/v2/settings/docs-roots', { path }, fetchImpl);
export const removeDocsRoot = (path: string, fetchImpl?: Fetch) =>
  write<DocsRootsWriteReply>('DELETE', '/api/v2/settings/docs-roots', { path }, fetchImpl);
/** One page of the timeline, newest first (docs/api-v3.md § Q); `before` = the last page's `next`. */
export const getEvents = (
  q: { kinds?: readonly string[]; space?: string; project?: string; issue?: string; before?: string | null; limit?: number },
  fetchImpl?: Fetch,
  signal?: AbortSignal,
) => {
  const sp = new URLSearchParams();
  if (q.kinds?.length) sp.set('kinds', q.kinds.join(','));
  for (const k of ['space', 'project', 'issue', 'before', 'limit'] as const) if (q[k]) sp.set(k, String(q[k]));
  const qs = sp.toString();
  return read<TimelinePage>(`/api/v2/events${qs ? `?${qs}` : ''}`, fetchImpl, signal);
};
export const eventsSeen = (ids: number[], fetchImpl?: Fetch) =>
  write<OkReply>('POST', '/api/v2/events/seen', { ids }, fetchImpl);
export const search = (q: string, fetchImpl?: Fetch, signal?: AbortSignal) =>
  read<SearchResponse>(`/api/v2/search?q=${enc(q)}`, fetchImpl, signal);

/** POST /api/v2/uploads: png / jpg / gif / webp up to 10 MB, base64 in JSON. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const uploadImage = (
  body: { name: string; mime: string; data_base64: string },
  fetchImpl?: Fetch,
) => write<UploadReply>('POST', '/api/v2/uploads', body, fetchImpl);

// ---- decisions (need the page's token) ------------------------------------------------------------------
export type Decision = { decision: 'allow' | 'deny'; remember?: boolean; message?: string };
export const decideApproval = (id: string, body: Decision, fetchImpl?: Fetch, doc?: Document) =>
  write<OkReply & { approval: ApprovalX }>(
    'POST',
    `/api/v2/approvals/${enc(id)}`,
    body,
    fetchImpl,
    { token: true, doc },
  );
export const approveRunRequest = (
  id: string,
  body: { budget_usd?: number; permission_mode?: string },
  fetchImpl?: Fetch,
  doc?: Document,
) =>
  write<OkReply & { run_request: RunRequest; run?: Run }>(
    'POST',
    `/api/v2/run-requests/${enc(id)}/approve`,
    body,
    fetchImpl,
    { token: true, doc },
  );
export const rejectRunRequest = (
  id: string,
  body: { message?: string },
  fetchImpl?: Fetch,
  doc?: Document,
) =>
  write<OkReply & { run_request: RunRequest }>(
    'POST',
    `/api/v2/run-requests/${enc(id)}/reject`,
    body,
    fetchImpl,
    { token: true, doc },
  );
