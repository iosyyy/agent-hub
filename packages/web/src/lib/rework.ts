import type { Issue, Pr, ReworkRound, Workspace } from '@shared/types';

import { t, tn } from '@/i18n';

import { ciOf, hhmm } from './board';

/** A run's pull request and the rounds of auto rework, as the panel's PR card and the board card's badge show them. */

export type PrTone = 'ok' | 'bad' | 'blue';
export type PrRow = { tone: PrTone; text: string; at?: number; quote?: string };
type Marked = { text: string; tone: PrTone; title?: string };

const list = (xs: string[]) => (xs.length ? xs.reduce((a, b) => t('{a}, {b}', { a, b })) : '');
const ts = (iso: string | undefined) => (iso ? Date.parse(iso) / 1000 || undefined : undefined);

/** "14:02" today, with the date before that. */
export function clock(at: number, now = Date.now() / 1000): string {
  const s = hhmm(at);
  return s.slice(0, 5) === hhmm(now).slice(0, 5) ? s.slice(6) : s;
}

export const openPrs = (w: Workspace): Pr[] => w.prs.filter((p) => p.state === 'OPEN');
export const isFixing = (w: Workspace) => w.run?.rework?.rounds.at(-1)?.state === 'fixing';

const conflicts = (p: Pr) => p.merge_state === 'DIRTY';
/** Asked for changes, and no round has answered it yet (GitHub keeps the review until the reviewer looks again). */
const unanswered = (p: Pr, w: Workspace) =>
  p.review === 'CHANGES_REQUESTED' && !w.run?.rework?.rounds.some((r) => r.state === 'fixed' && r.comments > 0);

/** What is wrong with a PR now. */
export function problems(p: Pr, w: Workspace): PrRow[] {
  const out: PrRow[] = [];
  if (p.ci.fail)
    out.push({
      tone: 'bad',
      text: p.ci.failed?.length ? t('CI failed: {names}', { names: list(p.ci.failed) }) : t('CI failed'),
      at: ts(p.ci.at),
    });
  if (unanswered(p, w)) out.push({ tone: 'bad', text: t('Changes requested') });
  if (conflicts(p)) out.push({ tone: 'bad', text: t('Merge conflict') });
  return out;
}

/** The newest open PR with a problem: another app's conversation shows its PR card only then. */
export const troubled = (w: Workspace): Pr | undefined => openPrs(w).find((p) => problems(p, w).length);

const passed = (p: Pr) => !!p.ci.pass && !p.ci.fail && !p.ci.pending;

/** One or two words next to the PR number. */
export function prMark(p: Pr): Marked {
  const ci = ciOf(p);
  if (ci.fail) return { text: tn(ci.fail, '{n} check failed', '{n} checks failed'), tone: 'bad' };
  if (p.ci.pending) return { text: t('Checks running'), tone: 'blue' };
  if (p.review === 'CHANGES_REQUESTED') return { text: t('Changes requested'), tone: 'bad' };
  if (conflicts(p)) return { text: t('Merge conflict'), tone: 'bad' };
  if (p.merge_state === 'CLEAN' && !p.draft) return { text: t('Can be merged'), tone: 'ok' };
  return passed(p) ? { text: t('CI passed'), tone: 'ok' } : { text: t('In review'), tone: 'blue' };
}

function sent(r: ReworkRound): PrRow[] {
  const at = r.since;
  const out: PrRow[] = [];
  if (r.checks.length) out.push({ tone: 'bad', text: t('CI failed: {names}', { names: list(r.checks) }), at });
  if (r.comments)
    out.push({ tone: 'bad', text: tn(r.comments, 'The review left {n} comment', 'The review left {n} comments'), at });
  if (r.conflict) out.push({ tone: 'bad', text: t('Merge conflict'), at });
  return out;
}

function fixedText(r: ReworkRound, names: boolean): string {
  const what = [
    ...(r.checks.length ? [names ? list(r.checks) : t('CI failed')] : []),
    ...(r.comments ? [tn(r.comments, '{n} review comment', '{n} review comments')] : []),
    ...(r.conflict ? [t('Merge conflict')] : []),
  ];
  const v = { n: r.n, what: list(what) };
  return r.checks.length || r.conflict ? t('Round {n}: {what}, fixed', v) : t('Round {n}: {what}, addressed', v);
}

function failedText(r: ReworkRound): string {
  if (r.checks.length) return t('Round {n}: {names} still failing', { n: r.n, names: list(r.checks) });
  return r.conflict
    ? t('Round {n}: still in conflict', { n: r.n })
    : t('Round {n}: comments not addressed', { n: r.n });
}

/** The card's timeline, oldest first: the rounds, then how the PR stands now. `who`: the agent's name. */
export function prRows(w: Workspace, who: string): PrRow[] {
  const rw = w.run?.rework;
  const rounds = rw?.rounds ?? [];
  const prs = openPrs(w);
  const rows: PrRow[] = [];
  for (const r of rounds) {
    if (r.state === 'fixed') rows.push({ tone: 'ok', text: fixedText(r, !!rw?.stopped), at: r.ended_at ?? undefined });
    else if (r.state === 'failed') rows.push({ tone: 'bad', text: failedText(r), at: r.ended_at ?? undefined });
    else {
      const bad = sent(r);
      const working = w.run?.state !== 'done' && w.run?.state !== 'failed';
      const now: PrRow = {
        tone: 'blue',
        text: working
          ? t('Round {n}: sent to {who}, being fixed', { n: r.n, who })
          : t('Round {n}: {who} is done, waiting for the checks', { n: r.n, who }),
        at: r.at,
      };
      // a reviewer's words belong to the review, a check's message to what was sent
      const about = r.kind === 'review' ? bad.at(-1)! : now;
      if (r.text) about.quote = r.text;
      rows.push(...bad, now);
    }
  }
  const last = rounds.at(-1);
  if (last?.state === 'fixing') return rows;
  if (last?.state !== 'failed') rows.push(...prs.flatMap((p) => problems(p, w)));
  if (rw?.stopped) {
    if (last?.state === 'failed') {
      const end = rows.at(-1)!;
      end.text = t('{text}, waiting for you', { text: end.text });
      if (rw.why) end.quote = rw.why;
    } else rows.push({ tone: 'bad', text: t('Stopped, waiting for you'), quote: rw.why || undefined });
  } else if (prs.some((p) => p.ci.pending)) rows.push({ tone: 'blue', text: t('Checks running') });
  else if (prs.length && prs.every((p) => passed(p) && !problems(p, w).length))
    rows.push({
      tone: 'ok',
      text: prs.every((p) => p.merge_state !== 'BLOCKED')
        ? t('All checks passed, waiting for you to merge')
        : t('All checks passed, waiting for review'),
      at: Math.max(...prs.map((p) => ts(p.ci.at) ?? 0)) || undefined,
    });
  return rows;
}

/** The board card's badge: how far auto rework is, else that a check failed. */
export function reworkBadge(i: Issue): Marked | null {
  const w = [...i.workspaces].reverse().find((x) => x.run?.rework?.on && openPrs(x).length);
  const fixing = i.workspaces.find(isFixing);
  if (fixing) {
    const rw = fixing.run!.rework!;
    return { text: t('Rework {n}/{max}', { n: rw.rounds.length, max: rw.max }), tone: 'blue' };
  }
  const rw = w?.run?.rework;
  if (rw?.stopped)
    return {
      text:
        rw.rounds.length >= rw.max
          ? t('Not fixed in {n} rounds', { n: rw.rounds.length })
          : t('Rework stopped'),
      tone: 'bad',
      title: rw.why,
    };
  if (i.ci_red) {
    const names = i.workspaces.flatMap((x) => openPrs(x)).flatMap((p) => p.ci.failed ?? []);
    return { text: t('CI failed'), tone: 'bad', title: list([...new Set(names)]) || undefined };
  }
  const prs = w ? openPrs(w) : [];
  if (prs.length && prs.every((p) => prMark(p).tone === 'ok'))
    return { text: prMark(prs.at(-1)!).text, tone: 'ok' };
  return null;
}
