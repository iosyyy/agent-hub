'use client';

import type { PickerItem } from '@agent-hub/ui/components/Picker';
import type { Board, Category, Issue, Priority, RelationType, Workspace } from '@shared/types';
import { useCallback, useMemo } from 'react';

import { useShell } from '@/components/shell-context';
import { t } from '@/i18n';
import { addIssueTag, createRelation, moveSession, patchIssue, patchIssueMeta } from '@/lib/api';
import {
  colLabel,
  COLS,
  descendants,
  PRIORITIES,
  projectName,
  RELATION_LABEL,
  RELATION_TYPES,
  withColumn,
  withIssue,
} from '@/lib/board';
import { CATEGORIES, categoryOf } from '@/lib/hierarchy';
import { useAction } from '@/lib/mutations';
import { markUserMove } from '@/lib/user-moves';
import { PrioChip, titleText } from '@/views/bits';

import { CategoryIcon } from '../hierarchy/bits';

const swatch = (color: string, round = false) => (
  <i className="swc" style={{ background: color, borderRadius: round ? '50%' : undefined }} />
);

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
      const items: PickerItem[] = ps.map((p) => ({
        value: p.id,
        label: projectName(p),
        icon: swatch(p.color || '#738496'),
        sub: p.id === i.project_id ? t('current') : '',
        keywords: p.key,
      }));
      const more: PickerItem[] = [
        {
          value: 'inbox',
          label: t('Unsorted'),
          icon: swatch('#738496'),
          sub: i.project_id ? '' : t('current'),
        },
      ];
      if (i.membership?.locked)
        more.push({ value: 'release', label: t('Follow automatic (unpin)'), keywords: t('auto') });
      more.push({ value: 'new', label: t('+ New requirement…'), keywords: t('new') });
      pick({
        anchor,
        title: t('Move to a requirement'),
        groups: [{ label: t('Requirements'), items }, { items: more }],
        onPick: (v) => {
          if (v === 'new')
            return openProject(
              (pid) =>
                void act(() => patchIssue(i.id, { project_id: pid }), {
                  ok: t('Moved to the new requirement'),
                }),
            );
          const project_id = v === 'release' ? null : v;
          void act(() => patchIssue(i.id, { project_id }), {
            ok:
              v === 'release'
                ? t('Back to automatic grouping')
                : v === 'inbox'
                  ? t('Moved back to Unsorted')
                  : t('Requirement changed (pinned by hand)'),
            optimistic:
              v === 'release'
                ? undefined
                : (b) =>
                    withIssue(b, i.id, {
                      project_id: v === 'inbox' ? null : v,
                      membership: { source: 'manual', evidence: t('placed by you'), locked: true },
                    }),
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
        title: t('Which column'),
        search: false,
        groups: [
          {
            items: [
              { value: 'auto', label: t('Follow automatic'), sub: manual ? '' : t('current') },
              ...COLS.map(([id, l]) => ({
                value: id,
                label: l,
                sub: manual && i.column === id ? t('current') : '',
              })),
            ],
          },
        ],
        onPick: (v) => {
          if (v === 'auto') return void act(() => patchIssue(i.id, { column: null }));
          const col = v as Issue['column'];
          void act(() => patchIssue(i.id, { column: col }), {
            optimistic: (b) => (markUserMove(i.id), withColumn(b, i.id, col)),
          });
        },
      });
    },
    [pick, act],
  );

  const priority = useCallback(
    (anchor: HTMLElement, i: Issue) => {
      pick({
        anchor,
        title: t('Priority'),
        search: false,
        groups: [
          {
            items: [
              ...PRIORITIES.map(([id]) => ({
                value: id,
                label: '',
                icon: <PrioChip p={id} />,
                sub: i.priority === id ? t('current') : '',
              })),
              { value: 'none', label: t('Not set'), sub: i.priority ? '' : t('current') },
            ],
          },
        ],
        onPick: (v) => {
          const priority = v === 'none' ? null : (v as Priority);
          void act(() => patchIssueMeta(i.id, { priority }), {
            optimistic: (b) => withIssue(b, i.id, { priority }),
          });
        },
      });
    },
    [pick, act],
  );

  /** Type (design H1): the user's pick always wins over the agent's; Follow automatic hands it back to agent / AI / rules. */
  const category = useCallback(
    (anchor: HTMLElement, i: Issue) => {
      const { cat, src } = categoryOf(i);
      const mine = src === 'user';
      pick({
        anchor,
        title: t('Type'),
        note: mine
          ? t('A type you chose; agents will not change it')
          : t('Once you choose, agents will not change it'),
        groups: [
          {
            items: CATEGORIES.map(([id, , long]) => ({
              value: id,
              label: long,
              icon: <CategoryIcon cat={id} />,
              sub: id === cat ? t('current') : '',
              keywords: id,
            })),
          },
          {
            items: mine
              ? [
                  {
                    value: 'auto',
                    label: t('Follow automatic (agent / AI / rules)'),
                    keywords: t('auto'),
                  },
                ]
              : [],
          },
        ],
        onPick: (v) => {
          const next = v === 'auto' ? null : (v as Category);
          void act(() => patchIssueMeta(i.id, { category: next }), {
            ok: next ? t('Type changed') : t('Type handed back to automatic'),
            optimistic: next
              ? (b) => withIssue(b, i.id, { category: next, category_source: 'user' })
              : undefined,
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
      const items = () =>
        all.map((tv) => ({
          value: tv.id,
          label: tv.name,
          icon: swatch(tv.color, true),
          checked: cur.includes(tv.id),
          sub: String(tv.count ?? ''),
        }));
      const open = () =>
        pick({
          anchor,
          title: t('Tags'),
          note: t('multiple choice'),
          placeholder: t('Filter or type a new tag name'),
          stayOpen: true,
          groups: [{ items: items() }],
          extra: (q) =>
            q && !all.some((tv) => tv.name.toLowerCase() === q.toLowerCase())
              ? [{ value: `new:${q}`, label: t('+ New tag "{q}"', { q }) }]
              : [],
          onPick: (v) => {
            if (v.startsWith('new:')) {
              void act(() => addIssueTag(i.id, { name: v.slice(4) }), {
                ok: t('Tag "{v0}" added', { v0: v.slice(4) }),
              });
              return;
            }
            cur = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
            const next = [...cur];
            void act(() => patchIssueMeta(i.id, { tags: next }), {
              optimistic: (b) => withIssue(b, i.id, { tags: next }),
            });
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
        .map((x) => ({
          value: x.id,
          label: titleText(x.title),
          sub: x.id === i.parent_id ? t('current') : x.key || colLabel(x.column),
          keywords: x.key,
        }));
      pick({
        anchor,
        title: t('Parent task'),
        placeholder: t('Search task titles or keys'),
        groups: [
          { items: i.parent_id ? [{ value: 'none', label: t('No parent task') }] : [] },
          { label: t('Tasks'), items },
        ],
        onPick: (v) => {
          const parent_id = v === 'none' ? null : v;
          void act(() => patchIssueMeta(i.id, { parent_id }), {
            ok: parent_id ? t('Parent task set') : t('Parent task removed'),
            optimistic: (b) => withIssue(b, i.id, { parent_id }),
          });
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
          .map((x) => ({
            value: x.id,
            label: titleText(x.title),
            sub: x.key || colLabel(x.column),
            keywords: x.key,
          }));
        pick({
          anchor,
          title: t('Add a relation: {v0}', { v0: RELATION_LABEL[type] }),
          placeholder: t('Search task titles or keys'),
          header: (
            <div className="pop-seg" role="radiogroup" aria-label={t('Relation type')}>
              {RELATION_TYPES.map((tv) => (
                <button
                  key={tv}
                  type="button"
                  className={tv === type ? 'facet on' : 'facet'}
                  aria-pressed={tv === type}
                  onClick={() => openRel(tv)}
                >
                  {RELATION_LABEL[tv]}
                </button>
              ))}
            </div>
          ),
          groups: [{ label: t('Tasks'), items }],
          onPick: (v) =>
            void act(() => createRelation(i.id, { type, issue_id: v }), {
              ok: t('Related ({v0})', { v0: RELATION_LABEL[type] }),
            }),
        });
      };
      openRel(first);
    },
    [board, pick, act],
  );

  const move = useCallback(
    (anchor: HTMLElement, i: Issue, w: Workspace) => {
      const ps = (board?.projects ?? [])
        .filter((p) => !p.archived)
        .map((p) => ({
          value: `project:${p.id}`,
          label: projectName(p),
          icon: swatch(p.color || '#738496'),
          keywords: p.key,
        }));
      const iss = (board?.issues ?? [])
        .filter((x) => !x.archived && x.id !== i.id)
        .map((x) => ({
          value: `issue:${x.id}`,
          label: titleText(x.title),
          sub: x.key || colLabel(x.column),
          keywords: x.key,
        }));
      pick({
        anchor,
        title: t('Move this conversation to'),
        placeholder: t('Search requirements or tasks'),
        groups: [
          { label: t('Requirements'), items: ps },
          { label: t('Tasks'), items: iss },
          {
            items: [
              { value: 'inbox', label: t('Unsorted'), icon: swatch('#738496') },
              { value: 'release', label: t('Back to automatic (regroup by the rules)') },
            ],
          },
        ],
        onPick: (v) =>
          void act(
            () =>
              moveSession({
                session: `${w.source}:${w.native_id}`,
                target: v === 'release' ? null : v,
              }),
            { ok: v === 'release' ? t('Back to automatic grouping') : t('Moved (pinned by hand)') },
          ),
      });
    },
    [board, pick, act],
  );

  return useMemo(
    () => ({ project, column, priority, category, tags, parent, relation, move }),
    [project, column, priority, category, tags, parent, relation, move],
  );
}
