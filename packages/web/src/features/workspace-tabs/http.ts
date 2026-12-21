// Small additions to the shared API client (src/lib/api.ts, owned by the board track) that the workspace screens need:
// typed GET, DELETE, and the decision-token header for approvals. Same error rules: the server's Chinese sentence,
// status 0 when nothing answered. Candidates to move into lib/api.ts.
import type { WriteError } from '@shared/types';

import { t } from '@/i18n';
import { ApiError, write } from '@/lib/api';

type Fetch = typeof fetch;

async function errorText(r: Response): Promise<string> {
  try {
    const j = (await r.clone().json()) as Partial<WriteError>;
    if (j && typeof j.error === 'string' && j.error) return j.error;
  } catch {
    /* not JSON */
  }
  const tv = await r.text().catch(() => '');
  return tv && tv.length < 200 ? tv : t('The API returned {status}', { status: r.status });
}

/** GET a JSON reply. */
export async function getJson<T>(path: string, fetchImpl?: Fetch): Promise<T> {
  const f = fetchImpl ?? fetch;
  let r: Response;
  try {
    r = await f(path, { cache: 'no-store' });
  } catch {
    throw new ApiError(t('Cannot reach the Agent Hub service (127.0.0.1)'), 0);
  }
  if (!r.ok) throw new ApiError(await errorText(r), r.status);
  try {
    return (await r.json()) as T;
  } catch {
    throw new ApiError(t('The API did not return JSON'), r.status);
  }
}

export const post = <T>(path: string, body: unknown = {}, fetchImpl?: Fetch) =>
  write<T>('POST', path, body, fetchImpl);
export const patch = <T>(path: string, body: unknown, fetchImpl?: Fetch) =>
  write<T>('PATCH', path, body, fetchImpl);

/** Writes with extra headers (DELETE, the approval token). Same header and error rules as lib/api's write(). */
export async function send<T>(
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
  fetchImpl?: Fetch,
): Promise<T> {
  const f = fetchImpl ?? fetch;
  let r: Response;
  try {
    r = await f(path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Agent-Hub': '1', ...extraHeaders },
      body: JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError(t('Cannot reach the Agent Hub service; not saved'), 0);
  }
  if (!r.ok) throw new ApiError(await errorText(r), r.status);
  return (await r.json()) as T;
}

export const del = <T>(path: string, body: unknown = {}, fetchImpl?: Fetch) =>
  send<T>('DELETE', path, body, {}, fetchImpl);

/** The per-process decision token the server stamps into the page (<meta name="agent-hub-token">); '' when absent. */
export function decisionToken(
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): string {
  return doc?.querySelector('meta[name="agent-hub-token"]')?.getAttribute('content') ?? '';
}

/** POST /api/v2/approvals/<id> with the X-Agent-Hub-Token header (docs/api-v3.md § H). */
export function decideApproval(
  id: string,
  decision: 'allow' | 'deny',
  remember = false,
  fetchImpl?: Fetch,
) {
  const token = decisionToken();
  if (!token) {
    return Promise.reject(
      new ApiError(
        t(
          'The page has no confirmation token (open this page from the Agent Hub service to approve)',
        ),
        403,
      ),
    );
  }
  return send<{ ok: true; approval: unknown }>(
    'POST',
    `/api/v2/approvals/${encodeURIComponent(id)}`,
    { decision, remember },
    { 'X-Agent-Hub-Token': token },
    fetchImpl,
  );
}

export const enc = encodeURIComponent;

/** A message for a toast from anything thrown. */
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** http(s) and same-origin paths only; anything else (javascript:, data:) becomes '' (same rule as the issue panel). */
export function safeUrl(u: string | null | undefined): string {
  const s = String(u || '').trim();
  if (!s) return '';
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  try {
    const p = new URL(s);
    return ['http:', 'https:'].includes(p.protocol) ? p.href : '';
  } catch {
    return '';
  }
}
