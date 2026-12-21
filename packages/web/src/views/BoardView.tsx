'use client';

import { BoardChat } from '@/features/chat/BoardChat';
import { t } from '@/i18n';
import { filterIssues, issueById, spaceCrumb } from '@/lib/board';
import { useBoard } from '@/lib/queries';
import { selectFilters, useUrlState } from '@/lib/url-state';

import { FixtureTag } from './bits';
import { BoardTabs, Columns, DmRow, FilterBar } from './BoardParts';
import { IssuePanel } from './IssuePanel';

export function BoardView() {
  const { data, isPending, error } = useBoard();
  const board = data?.board;
  const s = useUrlState();
  const filters = selectFilters(s);
  const list = filterIssues(board, board?.issues ?? [], filters);
  const sel = issueById(board, s.issue);
  return (
    <>
      <div className="head">
        <div className="crumb">
          {spaceCrumb(board, s.space)} / {s.mine ? t('Needs me') : t('Board')}
        </div>
        <div className="title">
          <h1>{t('Board')}</h1>
          <FixtureTag on={!!data?.fixture} />
          {error ? <span className="tag guess">{error.message}</span> : null}
        </div>
        <BoardTabs active="board" />
      </div>
      <FilterBar issues={board?.issues ?? []} board={board} grouping />
      <DmRow board={board} />
      <div className="body">
        <Columns
          board={board}
          issues={list}
          filters={filters}
          selectedId={sel?.id ?? ''}
          onOpen={s.openIssue}
          loading={isPending}
          lanes={s.lanes !== 'none'}
          laneBy={s.lanes === 'parent' ? 'parent' : 'project'}
        />
        {sel ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
        <BoardChat />
      </div>
    </>
  );
}
