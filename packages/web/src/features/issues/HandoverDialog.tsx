'use client';

import './handover.css';

import { Button, Dialog, TextArea, useSkin, useToast } from '@agent-hub/ui';
import type { Board, HandoverCode } from '@shared/types';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { Markdown } from '@/features/chat/Markdown';
import { t } from '@/i18n';
import { getHandover, handOver } from '@/lib/api';
import { errorMessage, useAction } from '@/lib/mutations';
import { Avatar, titleText } from '@/views/bits';

import { RunFields, useRunFields } from './run-fields';

/** "3 commits · 5 uncommitted files": what the next agent finds in its worktree. */
export function codeSummary(c: HandoverCode): string {
  return [
    c.commit_count === 1
      ? t('1 commit')
      : c.commit_count
        ? t('{n} commits', { n: c.commit_count })
        : t('no commits of its own'),
    c.files.length === 1
      ? t('1 uncommitted file')
      : c.files.length
        ? t('{n} uncommitted files', { n: c.files.length })
        : t('nothing uncommitted'),
  ].join(' · ');
}

/** Hand over…: another agent goes on with the work of one conversation. Shows what goes along before anything runs. */
export function HandoverDialog({
  onClose,
  board,
  wid,
  fixture,
}: {
  onClose: () => void;
  board: Board | undefined;
  wid: string;
  fixture: boolean;
}) {
  const m3 = useSkin() === 'material3';
  const act = useAction(fixture);
  const toast = useToast();
  const run = useRunFields(board?.capabilities, { todo: false });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const q = useQuery({
    queryKey: ['handover', wid],
    queryFn: () => getHandover(wid),
    enabled: !fixture,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const p = q.data;
  const issue = board?.issues.find((i) => i.workspaces.some((w) => w.id === wid));
  const w = issue?.workspaces.find((x) => x.id === wid);
  const ok = async () => {
    const v = run.value();
    if ('error' in v) return toast.show(v.error, 'error');
    setBusy(true);
    const r = await act(
      () => handOver(wid, { ...v.body, ...(note.trim() ? { note: note.trim() } : {}) }),
      {
        ok: (x) =>
          x.run.state === 'queued' ? t('Handed over, waiting for a slot') : t('Handed over'),
      },
    );
    setBusy(false);
    if (r) onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Hand over to another agent')}
      className="runform"
      actions={
        <>
          <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" onClick={ok} disabled={busy || (!p && !fixture)}>
            {p?.stops ? t('Stop and hand over') : t('Hand over')}
          </Button>
        </>
      }
    >
      <div className="ho">
        <div className="ho-from">
          <Avatar model={w?.model ?? ''} vendor={w?.vendor} />
          <div>
            <b>{p?.who ?? w?.model ?? ''}</b>
            <small>{issue ? titleText(issue.title) : ''}</small>
          </div>
        </div>
        {q.isError ? (
          <p className="ho-warn" role="alert">
            {errorMessage(q.error, t('Couldn\'t read this conversation'))}
          </p>
        ) : null}
        {q.isLoading ? <p className="ho-wait">{t('Reading the code and the conversation…')}</p> : null}
        {p?.code.map((c) => (
          <div className="ho-code" key={c.repo}>
            <span className="mono" title={c.branch}>
              {c.branch || c.commit}
            </span>
            <span title={c.files.join('\n')}>{codeSummary(c)}</span>
          </div>
        ))}
        {p?.stops ? (
          <p className="ho-warn">{t('It is still running and will be stopped first.')}</p>
        ) : null}
        {p?.live ? (
          <p className="ho-warn">
            {t('It is still open in its own app, and Agent Hub can\'t stop it. Stop it there so the two don\'t do the same work.')}
          </p>
        ) : null}
        {p?.code.some((c) => c.big) ? (
          <p className="ho-warn">{t('New files over 100 MB stay behind; changed files go along.')}</p>
        ) : null}
        {p?.missing.length ? (
          <p className="ho-warn">
            {t('No code left in {repos}. The next agent starts from the default branch.', {
              repos: p.missing.join(', '),
            })}
          </p>
        ) : null}
      </div>
      <RunFields
        run={run}
        board={board}
        hint={t('Runs in its own worktree, starting from this code. The current one stays as it is. ')}
      />
      <TextArea
        label={t('Extra notes')}
        value={note}
        onChange={setNote}
        rows={2}
        placeholder={t('What to do next, or what to do differently')}
      />
      {p ? (
        <details className="ho-brief">
          <summary>{t('What the next agent is told')}</summary>
          <div className="ho-text">
            <Markdown text={p.brief} />
          </div>
        </details>
      ) : null}
    </Dialog>
  );
}
