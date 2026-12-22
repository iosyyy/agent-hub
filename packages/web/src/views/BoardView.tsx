'use client';

import { BoardChat } from '@/features/chat/BoardChat';
import { t } from '@/i18n';
import { filterIssues, issueById } from '@/lib/board';
import { useBoard } from '@/lib/queries';
import { selectFilters, useUrlState } from '@/lib/url-state';

import { BoardHead, Columns, DmRow } from './BoardParts';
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
      <BoardHead
        active="board"
        title={s.mine ? t('Needs me') : t('Board')}
        board={board}
        grouping
        fixture={!!data?.fixture}
        error={error?.message}
      />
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
