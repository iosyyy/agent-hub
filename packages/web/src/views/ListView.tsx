'use client';

import { useSkin } from '@agent-hub/ui';
import type { Issue } from '@shared/types';

import { BoardChat } from '@/features/chat/BoardChat';
import { ago, filterIssues, groupIssues, issueById, issueTags, projectById, projectName, sortIssues, spaceCrumb } from '@/lib/board';
import { useBoard } from '@/lib/queries';
import { selectFilters, type SortKey, useUrlState } from '@/lib/url-state';

import { Avatar, FixtureTag, IssueTitle, PrioChip, Sym, TagChip, TypeIcon } from './bits';
import { BoardTabs, FilterBar } from './BoardParts';
import { IssuePanel } from './IssuePanel';

const COLS: Array<{ key: SortKey | 'tags' | 'agent'; label: string; cls: string; sort: boolean }> = [
  { key: 'key', label: '单号', cls: 'c-key', sort: true },
  { key: 'title', label: '标题', cls: 'c-title', sort: true },
  { key: 'priority', label: '优先级', cls: 'c-prio', sort: true },
  { key: 'tags', label: '标签', cls: 'c-tags', sort: false },
  { key: 'project', label: '需求', cls: 'c-proj', sort: true },
  { key: 'repo', label: '仓库', cls: 'c-repo', sort: true },
  { key: 'agent', label: 'Agent', cls: 'c-av', sort: false },
  { key: 'updated', label: '更新', cls: 'c-upd', sort: true },
];

/** /list — the board as a sortable table, grouped by column or requirement (design/*-board-actions.html screen 7). */
export function ListView() {
  const { data, isPending, error } = useBoard();
  const m3 = useSkin() === 'material3';
  const board = data?.board;
  const s = useUrlState();
  const filters = selectFilters(s);
  const list = sortIssues(board, filterIssues(board, board?.issues ?? [], filters), s.sort, s.dir === 'desc');
  const groups = groupIssues(board, list, s.group);
  const sel = issueById(board, s.issue);
  const now = board?.now ?? 0;
  const onSort = (k: SortKey) => {
    if (s.sort !== k) s.setList({ sort: k, dir: '' });
    else if (!s.dir) s.setList({ dir: 'desc' });
    else s.setList({ sort: '', dir: '' });
  };
  const arrow = (k: string) => (s.sort === k ? (m3 ? <span className="sym sd">{s.dir ? 'arrow_downward' : 'arrow_upward'}</span> : <span className="sd">{s.dir ? '▼' : '▲'}</span>) : null);
  const row = (i: Issue) => {
    const p = projectById(board, i.project_id);
    const open = () => s.openIssue(i.id);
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
          {i.key || '—'}
        </td>
        <td className="c-title">
          <span className="tt"><IssueTitle title={i.title} /></span>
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
          <span className="vals">
            {issueTags(board, i).map((t) => (
              <TagChip key={t.id} name={t.name} color={t.color} />
            ))}
          </span>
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
          <Avatar model={i.workspaces[0]?.model} />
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
            <th key={c.key} className={c.cls} aria-sort={s.sort === c.key ? (s.dir ? 'descending' : 'ascending') : undefined}>
              {c.sort ? (
                <button type="button" onClick={() => onSort(c.key as SortKey)} title={`按${c.label}排序`}>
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
                {g.color ? <i className="swc" style={{ background: g.color, marginRight: 8, verticalAlign: -1 }} /> : null}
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
      <div className="head">
        <div className="crumb">
          {spaceCrumb(board, s.space)} / {s.mine ? '等我处理' : '列表'}
        </div>
        <div className="title">
          <h1>列表</h1>
          <FixtureTag on={!!data?.fixture} />
          {error ? <span className="tag guess">{error.message}</span> : null}
        </div>
        <BoardTabs active="list" />
      </div>
      <FilterBar issues={board?.issues ?? []} board={board} />
      <div className="lbar">
        <span className="lab">分组</span>
        <div className="seg2" role="radiogroup" aria-label="分组">
          {(
            [
              ['', '按列'],
              ['project', '按需求'],
              ['none', '不分组'],
            ] as const
          ).map(([v, l]) => (
            <button key={v || 'col'} type="button" role="radio" aria-checked={s.group === v} className={s.group === v ? 'on' : undefined} onClick={() => s.setList({ group: v })}>
              {l}
            </button>
          ))}
        </div>
        <span className="lab" style={{ marginLeft: 8 }}>
          点表头排序 · 筛选和排序都记在地址栏里
        </span>
      </div>
      <div className="body">
        <div className="page" data-scroll="list">
          {isPending ? (
            <div className="lempty">加载中…</div>
          ) : list.length ? (
            m3 ? (
              <div className="ltwrap">{table}</div>
            ) : (
              table
            )
          ) : (
            <div className="lempty">
              {m3 ? <Sym name="filter_alt_off" /> : null} 没有符合筛选的任务
            </div>
          )}
        </div>
        {sel ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
        <BoardChat />
      </div>
    </>
  );
}
