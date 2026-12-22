'use client';

import '@/features/today/today.css';

import { Button } from '@agent-hub/ui';
import type { Board, BoardPr } from '@shared/types';
import { useShallow } from 'zustand/react/shallow';

import { Row, Rows, Section } from '@/features/today/Section';
import { t } from '@/i18n';
import { ago, issueById, repoShort, taskId } from '@/lib/board';
import { useBoard } from '@/lib/queries';
import { issuePanelHref, useUrlState } from '@/lib/url-state';
import { safeUrl } from '@/lib/urls';
import { BoardHead } from '@/views/BoardParts';

import { MERGED_ROWS, prAction, prKind, prMeta, prStatus, prTime, splitPrs } from './prs';

/** /prs (design T4, the board's "PRs & CI" tab): Needs you (failed CI, waiting for your review), Open, and Merged in
 *  the last 7 days. A row is the PR's state in one word, "repo #n · title", the task ID with the checks and the
 *  agent, and one action. Every action opens GitHub; nothing merges from here. */
export function PrsView() {
  const { data } = useBoard();
  const board = data?.board;
  const s = useUrlState(useShallow((x) => ({ space: x.space, skin: x.skin, fixture: x.fixture })));
  const inSpace = (p: BoardPr) => !s.space || issueById(board, p.issue_id)?.space === s.space;
  const sect = splitPrs(
    (board?.prs ?? []).filter(inSpace),
    (board?.merged_prs ?? []).filter(inSpace),
  );
  const now = board?.now ?? 0;
  const row = (p: BoardPr) => <PrRow key={p.url} board={board} pr={p} now={now} keep={s} />;
  const none = !sect.needs.length && !sect.open.length && !sect.merged.length;
  return (
    <>
      <BoardHead
        active="prs"
        title={t('PRs & CI')}
        board={board}
        filters={false}
        fixture={!!data?.fixture}
      />
      <div className="page prs">
        {sect.needs.length ? (
          <Section id="needs" title={`${t('Needs you')} · ${sect.needs.length}`}>
            <Rows items={sect.needs} render={row} />
          </Section>
        ) : null}
        {sect.open.length ? (
          <Section id="open" title={`${t('Still open')} · ${sect.open.length}`}>
            <Rows items={sect.open} render={row} />
          </Section>
        ) : null}
        {sect.merged.length ? (
          <Section id="merged" title={`${t('Merged in the last 7 days')} · ${sect.merged.length}`}>
            <Rows items={sect.merged} first={MERGED_ROWS} render={row} />
          </Section>
        ) : null}
        {none && board ? <div className="td-sect td-empty td-none">{t('No open PRs')}</div> : null}
      </div>
    </>
  );
}

function PrRow({
  board,
  pr: p,
  now,
  keep,
}: {
  board: Board | undefined;
  pr: BoardPr;
  now: number;
  keep: { skin: string; fixture: boolean };
}) {
  const kind = prKind(p);
  const st = prStatus(kind);
  const action = prAction(p, kind);
  const issue = issueById(board, p.issue_id);
  const id = issue ? taskId(issue) : '';
  const meta = prMeta(p, kind);
  const at = prTime(p);
  const url = safeUrl(p.url);
  const title = `${repoShort(p.repo)} #${p.number}${p.title ? ` · ${p.title}` : ''}`;
  return (
    <Row
      kind={kind}
      tone={st.tone}
      status={st.label}
      right={
        action ? (
          <Button href={action.href} target="_blank" title={action.title}>
            {action.label}
          </Button>
        ) : at ? (
          ago(at, now)
        ) : null
      }
    >
      {url ? (
        <a className="td-t" href={url} target="_blank" rel="noopener noreferrer">
          {title}
        </a>
      ) : (
        <span className="td-t">{title}</span>
      )}
      {id || meta.length ? (
        <div className="td-m">
          {issue && id ? <a href={issuePanelHref(issue.id, keep)}>{id}</a> : null}
          {id && meta.length ? ' · ' : ''}
          {meta.join(' · ')}
        </div>
      ) : null}
    </Row>
  );
}
