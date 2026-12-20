'use client';

import type { PickerItem } from '@agent-hub/ui/components/Picker';
import type { Board, Category, Issue, Priority, RelationType, Workspace } from '@shared/types';
import { useCallback, useMemo } from 'react';

import { useShell } from '@/components/shell-context';
import { addIssueTag, createRelation, moveSession, patchIssue, patchIssueMeta } from '@/lib/api';
import { colLabel, COLS, descendants, PRIORITIES, projectName, RELATION_LABEL, RELATION_TYPES, withColumn, withIssue } from '@/lib/board';
import { CATEGORIES, categoryOf } from '@/lib/hierarchy';
import { useAction } from '@/lib/mutations';
import { PrioChip, titleText } from '@/views/bits';

import { CategoryIcon } from '../hierarchy/bits';

const swatch = (color: string, round = false) => <i className="swc" style={{ background: color, borderRadius: round ? '50%' : undefined }} />;

/**
 * Every pick-one action on an issue, opened next to the button that was clicked: requirement, column, priority,
 * tags, parent, relation, and where a workspace's conversation goes (sessions/move).
 */
export function useIssuePickers(board: Board | undefined) {
  const { pick, openProject, fixture } = useShell();
  const act = useAction(fixture);

  const project = useCallback(
    (anchor: HTMLElement, i: Issue) => {
      const ps = (board?.projects ?? []).filter((p) => !p.archived);
      const items: PickerItem[] = ps.map((p) => ({ value: p.id, label: projectName(p), icon: swatch(p.color || '#738496'), sub: p.id === i.project_id ? '当前' : '', keywords: p.key }));
      const more: PickerItem[] = [{ value: 'inbox', label: '未归类', icon: swatch('#738496'), sub: i.project_id ? '' : '当前' }];
      if (i.membership?.locked) more.push({ value: 'release', label: '跟随自动（取消手动固定）', keywords: '自动' });
      more.push({ value: 'new', label: '＋ 新建需求…', keywords: '新建' });
      pick({
        anchor,
        title: '放进需求',
        groups: [{ label: '需求', items }, { items: more }],
        onPick: (v) => {
          if (v === 'new') return openProject((pid) => void act(() => patchIssue(i.id, { project_id: pid }), { ok: '已放进新需求' }));
          const project_id = v === 'release' ? null : v;
          void act(() => patchIssue(i.id, { project_id }), {
            ok: v === 'release' ? '已恢复自动分组' : v === 'inbox' ? '已放回未归类' : '已改需求（手动固定）',
            optimistic: v === 'release' ? undefined : (b) => withIssue(b, i.id, { project_id: v === 'inbox' ? null : v, membership: { source: 'manual', evidence: '你手动放的', locked: true } }),
          });
        },
      });
    },
    [board, pick, openProject, act],
  );

  const column = useCallback(
    (anchor: HTMLElement, i: Issue) => {
      const manual = i.column_source === 'manual';
      pick({
        anchor,
        title: '放到哪一列',
        search: false,
        groups: [{ items: [{ value: 'auto', label: '跟随自动', sub: manual ? '' : '当前' }, ...COLS.map(([id, l]) => ({ value: id, label: l, sub: manual && i.column === id ? '当前' : '' }))] }],
        onPick: (v) => {
          if (v === 'auto') return void act(() => patchIssue(i.id, { column: null }));
          const col = v as Issue['column'];
          void act(() => patchIssue(i.id, { column: col }), { optimistic: (b) => withColumn(b, i.id, col) });
        },
      });
    },
    [pick, act],
  );

  const priority = useCallback(
    (anchor: HTMLElement, i: Issue) => {
      pick({
        anchor,
        title: '优先级',
        search: false,
        groups: [
          {
            items: [
              ...PRIORITIES.map(([id]) => ({ value: id, label: '', icon: <PrioChip p={id} />, sub: i.priority === id ? '当前' : '' })),
              { value: 'none', label: '未定', sub: i.priority ? '' : '当前' },
            ],
          },
        ],
        onPick: (v) => {
          const priority = v === 'none' ? null : (v as Priority);
          void act(() => patchIssueMeta(i.id, { priority }), { optimistic: (b) => withIssue(b, i.id, { priority }) });
        },
      });
    },
    [pick, act],
  );

  /** 类型 (design H1): the user's pick always wins over the agent's; 跟随自动 hands it back to agent / AI / rules. */
  const category = useCallback(
    (anchor: HTMLElement, i: Issue) => {
      const { cat, src } = categoryOf(i);
      const mine = src === 'user';
      pick({
        anchor,
        title: '类型',
        note: mine ? '你选的类型，agent 不会再改' : '你选了以后，agent 不会再改',
        groups: [
          { items: CATEGORIES.map(([id, , long]) => ({ value: id, label: long, icon: <CategoryIcon cat={id} />, sub: id === cat ? '当前' : '', keywords: id })) },
          { items: mine ? [{ value: 'auto', label: '跟随自动（agent / AI / 规则）', keywords: '自动' }] : [] },
        ],
        onPick: (v) => {
          const next = v === 'auto' ? null : (v as Category);
          void act(() => patchIssueMeta(i.id, { category: next }), {
            ok: next ? '已改类型' : '类型已交回自动',
            optimistic: next ? (b) => withIssue(b, i.id, { category: next, category_source: 'user' }) : undefined,
          });
        },
      });
    },
    [pick, act],
  );

  const tags = useCallback(
    (anchor: HTMLElement, i: Issue) => {
      // Multi-select: every click toggles one tag and saves (the popover stays open).
      let cur = [...(i.tags ?? [])];
      const all = board?.tags ?? [];
      const items = () => all.map((t) => ({ value: t.id, label: t.name, icon: swatch(t.color, true), checked: cur.includes(t.id), sub: String(t.count ?? '') }));
      const open = () =>
        pick({
          anchor,
          title: '标签',
          note: '可多选',
          placeholder: '筛选或输入新标签名',
          stayOpen: true,
          groups: [{ items: items() }],
          extra: (q) => (q && !all.some((t) => t.name.toLowerCase() === q.toLowerCase()) ? [{ value: `new:${q}`, label: `＋ 新建标签「${q}」` }] : []),
          onPick: (v) => {
            if (v.startsWith('new:')) {
              void act(() => addIssueTag(i.id, { name: v.slice(4) }), { ok: `已加标签「${v.slice(4)}」` });
              return;
            }
            cur = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
            const next = [...cur];
            void act(() => patchIssueMeta(i.id, { tags: next }), { optimistic: (b) => withIssue(b, i.id, { tags: next }) });
            open(); // re-render the check marks
          },
        });
      open();
    },
    [board, pick, act],
  );

  const parent = useCallback(
    (anchor: HTMLElement, i: Issue) => {
      const below = descendants(board, i.id);
      const items = (board?.issues ?? [])
        .filter((x) => x.id !== i.id && !below.has(x.id) && !x.archived)
        .map((x) => ({ value: x.id, label: titleText(x.title), sub: x.id === i.parent_id ? '当前' : x.key || colLabel(x.column), keywords: x.key }));
      pick({
        anchor,
        title: '父任务',
        placeholder: '搜任务标题或单号',
        groups: [{ items: i.parent_id ? [{ value: 'none', label: '不要父任务' }] : [] }, { label: '任务', items }],
        onPick: (v) => {
          const parent_id = v === 'none' ? null : v;
          void act(() => patchIssueMeta(i.id, { parent_id }), { ok: parent_id ? '已设父任务' : '已去掉父任务', optimistic: (b) => withIssue(b, i.id, { parent_id }) });
        },
      });
    },
    [board, pick, act],
  );

  const relation = useCallback(
    (anchor: HTMLElement, i: Issue, first: RelationType = 'related') => {
      const openRel = (type: RelationType) => {
        const linked = new Set((i.relations ?? []).map((r) => `${r.type}:${r.issue_id}`));
        const items = (board?.issues ?? [])
          .filter((x) => x.id !== i.id && !x.archived && !linked.has(`${type}:${x.id}`))
          .map((x) => ({ value: x.id, label: titleText(x.title), sub: x.key || colLabel(x.column), keywords: x.key }));
        pick({
          anchor,
          title: `添加关联：${RELATION_LABEL[type]}`,
          placeholder: '搜任务标题或单号',
          header: (
            <div className="pop-seg" role="radiogroup" aria-label="关联类型">
              {RELATION_TYPES.map((t) => (
                <button key={t} type="button" className={t === type ? 'facet on' : 'facet'} aria-pressed={t === type} onClick={() => openRel(t)}>
                  {RELATION_LABEL[t]}
                </button>
              ))}
            </div>
          ),
          groups: [{ label: '任务', items }],
          onPick: (v) => void act(() => createRelation(i.id, { type, issue_id: v }), { ok: `已关联（${RELATION_LABEL[type]}）` }),
        });
      };
      openRel(first);
    },
    [board, pick, act],
  );

  const move = useCallback(
    (anchor: HTMLElement, i: Issue, w: Workspace) => {
      const ps = (board?.projects ?? []).filter((p) => !p.archived).map((p) => ({ value: `project:${p.id}`, label: projectName(p), icon: swatch(p.color || '#738496'), keywords: p.key }));
      const iss = (board?.issues ?? []).filter((x) => !x.archived && x.id !== i.id).map((x) => ({ value: `issue:${x.id}`, label: titleText(x.title), sub: x.key || colLabel(x.column), keywords: x.key }));
      pick({
        anchor,
        title: '把这个对话移到',
        placeholder: '搜需求或任务',
        groups: [
          { label: '需求', items: ps },
          { label: '任务', items: iss },
          { items: [{ value: 'inbox', label: '未归类', icon: swatch('#738496') }, { value: 'release', label: '恢复自动（按规则重新分组）' }] },
        ],
        onPick: (v) => void act(() => moveSession({ session: `${w.source}:${w.native_id}`, target: v === 'release' ? null : v }), { ok: v === 'release' ? '已恢复自动分组' : '已移过去（手动固定）' }),
      });
    },
    [board, pick, act],
  );

  return useMemo(() => ({ project, column, priority, category, tags, parent, relation, move }), [project, column, priority, category, tags, parent, relation, move]);
}
