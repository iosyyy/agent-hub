'use client';

import './list-view.css';

import { useSkin } from '@agent-hub/ui';
import type { Issue, Tag } from '@shared/types';
import { useShallow } from 'zustand/react/shallow';

import { BoardChat } from '@/features/chat/BoardChat';
import { t } from '@/i18n';
import {
  ago,
  filterIssues,
  groupIssues,
  issueById,
  issueTags,
  projectById,
  projectName,
  sortIssues,
  taskId,
} from '@/lib/board';
import { useBoard } from '@/lib/queries';
import { issuePageHref, selectFilters, type SortKey, useUrlState } from '@/lib/url-state';

import { Avatar, IssueTitle, PrioChip, Sym, TagChip, titleText, TypeIcon } from './bits';
import { BoardHead } from './BoardParts';
import { IssuePanel } from './IssuePanel';

const COLS: Array<{ key: SortKey | 'tags' | 'agent'; label: string; cls: string; sort: boolean }> =
  [
    {
      key: 'key',
      get label() {
        return t('Key');
      },
      cls: 'c-key',
      sort: true,
    },
    {
      key: 'title',
      get label() {
        return t('Title');
      },
      cls: 'c-title',
      sort: true,
    },
    {
      key: 'priority',
      get label() {
        return t('Priority');
      },
      cls: 'c-prio',
      sort: true,
    },
    {
      key: 'tags',
      get label() {
        return t('Tags');
      },
      cls: 'c-tags',
      sort: false,
    },
    {
      key: 'project',
      get label() {
        return t('Requirement');
      },
      cls: 'c-proj',
      sort: true,
    },
    {
      key: 'repo',
      get label() {
        return t('Repo');
      },
      cls: 'c-repo',
      sort: true,
    },
    { key: 'agent', label: 'Agent', cls: 'c-av', sort: false },
    {
      key: 'updated',
      get label() {
        return t('Updated');
      },
      cls: 'c-upd',
      sort: true,
    },
  ];

/** Tags shown in a row before the rest fold into "+N". */
export const LIST_TAGS = 2;

/** A row's tags on one line: the first two, then "+N" with the others in its tooltip. */
export function TagsLine({ tags }: { tags: Tag[] }) {
  const more = tags.slice(LIST_TAGS);
  return (
    <span className="vals">
      {tags.slice(0, LIST_TAGS).map((tv) => (
        <TagChip key={tv.id} name={tv.name} color={tv.color} />
      ))}
      {more.length ? (
        <span
          className="tag more"
          title={more.map((x) => x.name).join(', ')}
          aria-label={t('{n} more: {names}', {
            n: more.length,
            names: more.map((x) => x.name).join(', '),
          })}
        >
          +{more.length}
        </span>
      ) : null}
    </span>
  );
}

/** /list — the board as a sortable table, grouped by column or requirement (design/*-board-actions.html screen 7). */
export function ListView() {
  const { data, isPending, error } = useBoard();
  const m3 = useSkin() === 'material3';
  const board = data?.board;
  const s = useUrlState();
  const urlKeep = useUrlState(useShallow((x) => ({ skin: x.skin, fixture: x.fixture })));
  const filters = selectFilters(s);
  const list = sortIssues(
    board,
    filterIssues(board, board?.issues ?? [], filters),
    s.sort,
    s.dir === 'desc',
  );
  const groups = groupIssues(board, list, s.group);
  const sel = issueById(board, s.issue);
  const now = board?.now ?? 0;
  const onSort = (k: SortKey) => {
    if (s.sort !== k) s.setList({ sort: k, dir: '' });
    else if (!s.dir) s.setList({ dir: 'desc' });
    else s.setList({ sort: '', dir: '' });
  };
  const arrow = (k: string) =>
    s.sort === k ? (
      m3 ? (
        <span className="sym sd">{s.dir ? 'arrow_downward' : 'arrow_upward'}</span>
      ) : (
        <span className="sd">{s.dir ? '▼' : '▲'}</span>
      )
    ) : null;
  const row = (i: Issue) => {
    const p = projectById(board, i.project_id);
    const open = () => s.openIssue(i.id);
    const id = taskId(i);
    return (
      <tr
        key={i.id}
        className={i.id === sel?.id ? 'lr sel' : 'lr'}
        tabIndex={0}
        data-issue={i.id}
        aria-selected={i.id === sel?.id}
        onClick={open}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            open();
          }
        }}
      >
        <td className="c-key">
          <TypeIcon type={i.type} />
          {id ? (
            <a
              className="k"
              href={issuePageHref(i.id, urlKeep)}
              title={t('Open {id} (⌘-click for new tab)', { id })}
              aria-label={`${id} ${titleText(i.title)}`}
              onClick={(e) => {
                e.stopPropagation();
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // new tab / window: the browser's
                e.preventDefault();
                open();
              }}
              onKeyDown={(e) => e.stopPropagation()}
            >
              {id}
            </a>
          ) : (
            '—'
          )}
        </td>
        <td className="c-title">
          <span className="tt">
            <IssueTitle title={i.title} />
          </span>
          {i.needs ? (
            <span className="nd">
              {m3 ? null : '✋ '}
              {i.needs}
            </span>
          ) : null}
        </td>
        <td className="c-prio">
          <PrioChip p={i.priority} />
        </td>
        <td className="c-tags">
          <TagsLine tags={issueTags(board, i)} />
        </td>
        <td className="c-proj">
          <span className="proj">
            <i style={{ background: p?.color || '#738496' }} />
            <span>{projectName(p)}</span>
          </span>
        </td>
        <td className="c-repo">
          <span className="tag">{i.repo || '—'}</span>
        </td>
        <td className="c-av">
          <Avatar model={i.workspaces[0]?.model} vendor={i.workspaces[0]?.vendor} />
        </td>
        <td className="c-upd">{ago(i.last_at, now)}</td>
      </tr>
    );
  };
  const table = (
    <table className="lt">
      <thead>
        <tr>
          {COLS.map((c) => (
            <th
              key={c.key}
              className={c.cls}
              aria-sort={s.sort === c.key ? (s.dir ? 'descending' : 'ascending') : undefined}
            >
              {c.sort ? (
                <button
                  type="button"
                  onClick={() => onSort(c.key as SortKey)}
                  title={t('Sort by {label}', { label: c.label })}
                >
                  {c.label}
                  {arrow(c.key)}
                </button>
              ) : (
                c.label
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => [
          s.group === 'none' ? null : (
            <tr className="lgh" key={`g-${g.key}`}>
              <td colSpan={COLS.length}>
                {g.color ? (
                  <i
                    className="swc"
                    style={{ background: g.color, marginRight: 8, verticalAlign: -1 }}
                  />
                ) : null}
                {g.label}
                <b>{g.items.length}</b>
              </td>
            </tr>
          ),
          ...g.items.map(row),
        ])}
      </tbody>
    </table>
  );
  return (
    <>
      <BoardHead
        active="list"
        title={s.mine ? t('Needs me') : t('List')}
        board={board}
        fixture={!!data?.fixture}
        error={error?.message}
      />
      <div className="lbar">
        <span className="lab">{t('Group')}</span>
        <div className="seg2" role="radiogroup" aria-label={t('Group')}>
          {(
            [
              ['', t('By column')],
              ['project', t('By requirement')],
              ['none', t('No grouping')],
            ] as const
          ).map(([v, l]) => (
            <button
              key={v || 'col'}
              type="button"
              role="radio"
              aria-checked={s.group === v}
              className={s.group === v ? 'on' : undefined}
              onClick={() => s.setList({ group: v })}
            >
              {l}
            </button>
          ))}
        </div>
        <span className="lab" style={{ marginLeft: 8 }}>
          {t('Click a header to sort')}
        </span>
      </div>
      <div className="body">
        <div className="page" data-scroll="list">
          {isPending ? (
            <div className="lempty">{t('Loading…')}</div>
          ) : list.length ? (
            m3 ? (
              <div className="ltwrap">{table}</div>
            ) : (
              table
            )
          ) : (
            <div className="lempty">
              {m3 ? <Sym name="filter_alt_off" /> : null} {t('No matching tasks')}
            </div>
          )}
        </div>
        {sel ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
        <BoardChat />
      </div>
    </>
  );
}
