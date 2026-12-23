'use client';

import './pr-card.css';

import { Button, Switch, useToast } from '@agent-hub/ui';
import type { Board, Workspace } from '@shared/types';

import { useShell } from '@/components/shell-context';
import { t } from '@/i18n';
import { sendRework, setRework, stopRun } from '@/lib/api';
import { prLabel, WS_KIND } from '@/lib/board';
import { useAction } from '@/lib/mutations';
import { clock, isFixing, openPrs, prMark, problems, prRows, troubled } from '@/lib/rework';
import { safeUrl } from '@/lib/urls';

import { copyText } from '../workspace-tabs/bits';

const AGENT: Record<string, string> = { claude: 'Claude', openai: 'Codex', gemini: 'Gemini' };

/** What the run has cost so far, next to its budget. */
function spent(w: Workspace) {
  const cost = `$${(w.run?.cost_usd ?? 0).toFixed(2)}`;
  return w.run?.budget_usd == null
    ? t('It pushes straight to this PR\'s branch and never merges. Spent on this task so far: {cost}', { cost })
    : t('It pushes straight to this PR\'s branch and never merges. Paid from this task\'s budget: {cost} / ${budget}', {
        cost,
        budget: w.run.budget_usd,
      });
}

/** The open PR of a conversation: how it stands, the rounds of auto rework, and what to do next. A hub run always has
 *  it; a conversation of another app only when something is wrong, because the board cannot send it anything. */
export function PrCard({
  board,
  w,
  onMessage,
}: {
  board: Board | undefined;
  w: Workspace;
  onMessage: (w: Workspace) => void;
}) {
  const { fixture, openHandover } = useShell();
  const act = useAction(fixture);
  const toast = useToast();
  const run = w.run;
  const bad = troubled(w);
  const prs = run ? openPrs(w) : bad ? [bad] : [];
  if (!prs.length) return null;
  const rw = run?.rework;
  const active = run?.state === 'running' || run?.state === 'queued';
  const fixing = isFixing(w);
  const rows = run ? prRows(w, AGENT[w.vendor ?? ''] ?? t('the agent')) : problems(prs[0]!, w);
  const ready = prs.find((p) => prMark(p).tone === 'ok' && p.merge_state !== 'BLOCKED');
  const broke = run?.budget_usd != null && (run.cost_usd ?? 0) >= run.budget_usd;
  const send = () => run && act(() => sendRework(run.id), { ok: t('Sent') });
  const toggle = (on: boolean) => run && act(() => setRework(run.id, on));
  const stop = () =>
    run &&
    act(
      async () => {
        if (active) await stopRun(run.id);
        return setRework(run.id, false);
      },
      { ok: t('Stopped') },
    );
  const copy = async () => {
    const text = prs
      .flatMap((p) => [`${prLabel(p)} ${p.url}`, ...problems(p, w).map((x) => x.text), p.ci.log_url])
      .filter(Boolean)
      .join('\n');
    if (await copyText(text)) toast.show(t('Copied'), 'ok');
    else toast.show(text, 'error');
  };
  const canHandOver = !!board?.capabilities?.dispatch && !w.parent_title;
  const handover = (tonal: boolean) =>
    canHandOver ? (
      <Button variant={tonal ? 'tonal' : 'secondary'} className={tonal ? 'prcard-tonal' : undefined} onClick={() => openHandover(w.id)}>
        {t('Hand over…')}
      </Button>
    ) : null;
  return (
    <section className="prcard" aria-label={t('Pull request')}>
      {prs.map((p) => {
        const m = prMark(p);
        return (
          <div className="prcard-h" key={p.url}>
            <b>
              PR{' '}
              <a href={safeUrl(p.url)} target="_blank" rel="noopener noreferrer" title={p.title}>
                #{p.number}
              </a>
            </b>
            <span className={`prcard-st ${m.tone}`}>{m.text}</span>
            <span className="prcard-repo">{p.repo.split('/').at(-1)}</span>
          </div>
        );
      })}
      {rows.length ? (
        <ul className="prcard-rows">
          {rows.map((r, n) => (
            <li key={n} className={r.tone}>
              {r.text} {r.at ? <span>{clock(r.at, board?.now)}</span> : null}
              {r.quote ? <q>{r.quote}</q> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="prcard-act">
        {!run ? (
          <>
            {handover(true)}
            <Button onClick={() => void copy()}>{t('Copy the failure')}</Button>
          </>
        ) : fixing ? (
          rw?.on || active ? (
            <Button onClick={() => void stop()}>{t('Stop it')}</Button>
          ) : null
        ) : rw?.stopped ? (
          <>
            <Button variant="primary" onClick={() => onMessage(w)}>
              {t('Write to it')}
            </Button>
            {handover(false)}
            {broke || active ? null : <Button onClick={() => void send()}>{t('Try another round')}</Button>}
          </>
        ) : bad && !active ? (
          <Button variant="tonal" className="prcard-tonal" onClick={() => void send()}>
            {t('Send it to fix')}
          </Button>
        ) : ready ? (
          <Button variant="primary" href={safeUrl(ready.url)} target="_blank">
            {t('Go to merge')}
          </Button>
        ) : null}
      </div>
      {!run ? (
        <div className="rwswitch">
          <div>
            <b>{t('Auto rework is not available')}</b>
            <small>
              {w.source === 'desktop'
                ? t('This conversation is in the Claude desktop app, where the board can\'t send messages. Hand it over, and the agent the board starts goes on with the fix and can have it on.')
                : t('This conversation was not started by the board ({kind}), so the board can\'t send it messages. Hand it over, and the agent the board starts goes on with the fix and can have it on.', {
                    kind: WS_KIND[w.source] ?? w.source,
                  })}
            </small>
          </div>
        </div>
      ) : rw ? (
        <div className="rwswitch">
          <Switch checked={rw.on} onChange={(on) => void toggle(on)} label={t('Auto rework')} />
          <div>
            <b>{t('Auto rework')}</b>
            <small>
              {rw.on
                ? spent(w)
                : t('Failed checks, review comments and conflicts go back to it, up to {n} rounds. It pushes straight to this PR\'s branch and never merges.', { n: rw.max })}
            </small>
          </div>
        </div>
      ) : null}
    </section>
  );
}
