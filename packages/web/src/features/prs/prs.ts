// The PRs page (design T4): which section a PR belongs to, its one-word state, its checks line and its one action.
import type { BoardPr, Pr } from '@shared/types';

import { t } from '@/i18n';
import { agentMark, type Tone } from '@/lib/board';
import { safeUrl } from '@/lib/urls';

export type PrKind = 'ci_failed' | 'review' | 'ci_running' | 'draft' | 'mergeable' | 'merged';

type Ci = { pass?: number; fail?: number; pending?: number; failed?: string[]; log_url?: string };
const ci = (p: Pick<Pr, 'ci'>) => (p.ci ?? {}) as Ci;

/** The first thing that holds the PR up, in the design's five words (and Merged). A PR that is neither failing,
 *  a draft, still checking nor approved waits for the user's review; changes requested and conflicts stay there,
 *  named in the row's second line. */
export function prKind(p: Pr): PrKind {
  if (p.state === 'MERGED') return 'merged';
  const c = ci(p);
  if ((c.fail ?? 0) > 0) return 'ci_failed';
  if (p.draft) return 'draft';
  if ((c.pending ?? 0) > 0) return 'ci_running';
  if (p.review === 'APPROVED' && p.merge_state !== 'DIRTY') return 'mergeable';
  return 'review';
}

export const needsYou = (k: PrKind) => k === 'ci_failed' || k === 'review';

export function prStatus(k: PrKind): { label: string; tone: Tone | 'blue' | 'none' } {
  switch (k) {
    case 'ci_failed':
      return { label: t('CI failed'), tone: 'bad' };
    case 'review':
      return { label: t('Needs review'), tone: 'warn' };
    case 'ci_running':
      return { label: t('CI running'), tone: 'blue' };
    case 'draft':
      return { label: t('Draft'), tone: 'none' };
    case 'mergeable':
      return { label: t('Mergeable'), tone: 'ok' };
    default:
      return { label: t('Merged'), tone: 'ok' };
  }
}

/** The checks in words: "lint 1 failed · 8 passed", "7/9 passed, 2 running", "CI passed"; '' without checks. */
export function checksText(p: Pick<Pr, 'ci'>): string {
  const c = ci(p);
  const pass = c.pass ?? 0;
  const fail = c.fail ?? 0;
  const pending = c.pending ?? 0;
  if (fail > 0) {
    const names =
      (c.failed ?? []).slice(0, 2).join(', ') + ((c.failed ?? []).length > 2 ? '…' : '');
    const bad = `${names ? `${names} ` : ''}${t('{n} failed', { n: fail })}`;
    return pass ? `${bad} · ${t('{n} passed', { n: pass })}` : bad;
  }
  if (pending > 0)
    return t('{pass}/{total} passed, {n} running', { pass, total: pass + pending, n: pending });
  return pass ? t('CI passed') : '';
}

/** The agent in one word, as the design writes it: Opus, Sonnet, Fable, Codex, Gemini. */
export function agentShort(model: string | null | undefined, vendor?: string | null): string {
  const m = String(model ?? '').trim();
  if (/codex|gpt/i.test(m)) return 'Codex';
  if (/gemini/i.test(m)) return 'Gemini';
  const word = /[A-Za-z]+/.exec(m.replace(/^claude[-\s]*/i, ''))?.[0] ?? '';
  if (word) return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  const v = agentMark(m, vendor)?.vendor;
  return v === 'claude' ? 'Claude' : v === 'openai' ? 'Codex' : v === 'gemini' ? 'Gemini' : m;
}

/** The second line after the task ID: checks, review state, diff size, agent. */
export function prMeta(p: BoardPr, k: PrKind = prKind(p)): string[] {
  const out: string[] = [];
  const checks = checksText(p);
  if (k === 'draft') out.push(t('Draft'));
  else if (k !== 'merged' && checks) out.push(checks);
  if (k === 'mergeable') out.push(t('Approved'));
  if (k === 'review') {
    if (p.review === 'CHANGES_REQUESTED') out.push(t('Changes requested'));
    if (p.merge_state === 'DIRTY') out.push(t('Conflicts'));
    if (p.additions || p.deletions) out.push(`+${p.additions ?? 0} −${p.deletions ?? 0}`);
  }
  if (k !== 'merged') {
    const agent = agentShort(p.owner?.model, p.owner?.vendor);
    if (agent) out.push(agent);
  }
  return out;
}

export type PrAction = { label: string; href: string; title: string };

/** The row's one button. Every action opens GitHub in a new tab; the board itself never merges. */
export function prAction(p: Pr, k: PrKind = prKind(p)): PrAction | null {
  const url = safeUrl(p.url);
  if (!url || !/^https?:/.test(url)) return null;
  const base = url.replace(/\/+$/, '');
  if (k === 'ci_failed')
    return {
      label: t('View log'),
      href: safeUrl(ci(p).log_url) || `${base}/checks`,
      title: t('Open the failed check on GitHub'),
    };
  if (k === 'review')
    return { label: t('Review'), href: `${base}/files`, title: t('Open the changes on GitHub') };
  if (k === 'mergeable')
    return { label: t('Merge…'), href: base, title: t('Merge on GitHub; the board never merges') };
  return null;
}

/** When the PR last changed (merged: when it merged), epoch seconds; 0 when unknown. */
export function prTime(p: Pr): number {
  const s = (p.state === 'MERGED' && p.merged_at) || p.updated_at;
  const ms = s ? Date.parse(s) : NaN;
  return Number.isFinite(ms) ? ms / 1000 : 0;
}

/** Rows of "Merged in the last 7 days" before "N more". */
export const MERGED_ROWS = 2;

export type PrSections = { needs: BoardPr[]; open: BoardPr[]; merged: BoardPr[] };

/** Needs you (failed CI first, then waiting for review), Open, Merged; each newest first. */
export function splitPrs(open: BoardPr[], merged: BoardPr[]): PrSections {
  const byTime = (a: BoardPr, b: BoardPr) => prTime(b) - prTime(a);
  const live = open.filter((p) => p.state !== 'MERGED');
  return {
    needs: live
      .filter((p) => needsYou(prKind(p)))
      .sort(
        (a, b) =>
          Number(prKind(b) === 'ci_failed') - Number(prKind(a) === 'ci_failed') || byTime(a, b),
      ),
    open: live.filter((p) => !needsYou(prKind(p))).sort(byTime),
    merged: merged.slice().sort(byTime),
  };
}
