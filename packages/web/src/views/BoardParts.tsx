'use client';

import { Chip, ChipSet, IconButton, Tabs, TextField, useSkin } from '@agent-hub/ui';
import type { PickerItem } from '@agent-hub/ui/components/Picker';
import type { Board, Column, Issue } from '@shared/types';
import { useRouter } from 'next/navigation';
import { type ReactNode, type RefObject, useRef, useState } from 'react';

import { AgentLogo, hasAgentLogo } from '@/components/AgentLogo';
import { useShell } from '@/components/shell-context';
import { layoutKey, useCardFlip } from '@/features/board/flip';
import { toggleLane, useFoldedLanes, useLaneOrder } from '@/features/board/lane-fold';
import { useBoardDnd } from '@/features/board/useBoardDnd';
import { useLaneDrag } from '@/features/board/useLaneDrag';
import { Danmaku } from '@/features/danmaku/Danmaku';
import { ThemeLabel } from '@/features/hierarchy/bits';
import { t } from '@/i18n';
import {
  agentMark,
  AV_B,
  COLS,
  type Filters,
  prioOf,
  PRIORITIES,
  profileLetter,
  repoFacets,
  splitDone,
  tagById,
} from '@/lib/board';
import { applyLaneOrder, buildLanes, buildParentLanes, INBOX_LANE, type Lane } from '@/lib/lanes';
import { carryQuery, useUrlState } from '@/lib/url-state';

import { Sym } from './bits';
import { IssueCard } from './IssueCard';

const svg = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  'aria-hidden': true,
} as const;
/** Design B's view-tab icons (board, list, PR, clock); board-v2 only. */
const TAB_ICONS: Record<string, ReactNode> = {
  board: (
    <svg {...svg}>
      <rect x="3" y="4" width="5" height="16" rx="1" />
      <rect x="10" y="4" width="5" height="11" rx="1" />
      <rect x="17" y="4" width="4" height="7" rx="1" />
    </svg>
  ),
  list: (
    <svg {...svg}>
      <path d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  ),
  prs: (
    <svg {...svg}>
      <circle cx="6" cy="6" r="2" />
      <circle cx="6" cy="18" r="2" />
      <circle cx="18" cy="18" r="2" />
      <path d="M6 8v8M18 16V9a3 3 0 0 0-3-3h-4" />
    </svg>
  ),
  timeline: (
    <svg {...svg}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l3 2" />
    </svg>
  ),
};

export const BOARD_TABS = [
  {
    id: 'board',
    get label() {
      return t('Board');
    },
    href: '/',
  },
  {
    id: 'list',
    get label() {
      return t('List');
    },
    href: '/list',
  },
  {
    id: 'prs',
    get label() {
      return t('PRs & CI');
    },
    href: '/prs',
  },
  {
    id: 'timeline',
    get label() {
      return t('Timeline');
    },
    href: '/timeline',
  },
];

export function BoardTabs({ active }: { active: string }) {
  const router = useRouter();
  const m3 = useSkin() === 'material3';
  const s = useUrlState();
  const q = carryQuery(s);
  const items = BOARD_TABS.map((tv) => ({
    ...tv,
    href: `${tv.href}${q}`,
    icon: m3 ? undefined : TAB_ICONS[tv.id],
  }));
  return (
    <Tabs
      label={t('View')}
      items={items}
      active={active}
      onChange={(id) => router.push(items.find((tv) => tv.id === id)?.href ?? '/')}
    />
  );
}

/** A facet that opens a picker (repo / priority / tag / grouping): `.facet` in board-v2, md-filter-chip with an icon in M3. */
function FacetMenu({
  label,
  selected,
  icon,
  onOpen,
  id,
}: {
  label: string;
  selected: boolean;
  icon: string;
  onOpen: (anchor: HTMLElement) => void;
  id: string;
}) {
  const m3 = useSkin() === 'material3';
  if (m3)
    return (
      <md-filter-chip
        id={id}
        label={label}
        selected={selected}
        aria-haspopup="dialog"
        onClick={(e: React.MouseEvent<HTMLElement>) => {
          e.preventDefault();
          onOpen(e.currentTarget);
        }}
      >
        <span className="sym" slot="icon" aria-hidden="true">
          {icon}
        </span>
      </md-filter-chip>
    );
  return (
    <button
      id={id}
      type="button"
      className={selected ? 'facet on' : 'facet'}
      aria-pressed={selected}
      aria-haspopup="dialog"
      onClick={(e) => onOpen(e.currentTarget)}
    >
      {label}
    </button>
  );
}

/** Design B's agent pills (logo + Opus / Sonnet / Codex): a click shows only the tasks of that tier, again clears it.
 *  Same markup in both skins; material3 draws them as M3 filter-chip-like pills with a ripple. */
function AgentFilter({ board }: { board: Board | undefined }) {
  const m3 = useSkin() === 'material3';
  const agent = useUrlState((s) => s.agent);
  const set = useUrlState((s) => s.setFilters);
  const agents = board?.agents ?? [];
  if (!agents.length) return null;
  const pick = (p: string) => set({ agent: agent === p ? '' : p });
  return (
    <div className="agents" role="group" aria-label={t('Filter by agent profile')}>
      {agents.map((a) => {
        const L = profileLetter(a.profile);
        const on = agent === a.profile;
        const mk = agentMark(`${a.label} ${a.profile}`);
        const name = a.label || a.profile;
        return (
          <button
            key={a.profile}
            type="button"
            className={on ? 'agav on' : 'agav'}
            aria-pressed={on}
            aria-label={t('Only tasks of the {name} profile', { name })}
            title={
              on
                ? t('Only {name} (click to clear)', { name })
                : t('Only tasks of the {name} profile', { name })
            }
            onClick={() => pick(a.profile)}
          >
            {mk && hasAgentLogo(mk.vendor) ? (
              <AgentLogo vendor={mk.vendor} size={20} />
            ) : (
              <i style={{ background: mk?.color ?? AV_B[L] ?? '#9fadbc' }}>{mk?.mark ?? L}</i>
            )}
            <span>{tierName(name)}</span>
            {m3 ? <md-ripple /> : null}
          </button>
        );
      })}
    </div>
  );
}

/** "Claude Opus 5.5" -> "Opus", "Codex gpt-6.3" -> "Codex": the short tier word for the filter pill. */
export function tierName(label: string): string {
  const m = /(opus|sonnet|haiku|codex|gemini)/i.exec(label);
  const w = m?.[1] ?? '';
  return w
    ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
    : (label.split(/\s+/)[0] ?? label);
}

const SearchGlyph = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    aria-hidden="true"
  >
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

/** The filter row (all mirrored to the URL). board-v2 (design B): filter box, agent avatars, Repo ▾, Priority ▾, Tags ▾,
 *  [Group ▾ on the board], then Only mine to handle and Show archived on the right. material3: the same filters as M3 filter chips. */
export function FilterBar({
  issues,
  board,
  search = true,
  padLeft = true,
  grouping = false,
}: {
  issues: Issue[];
  board?: Board;
  search?: boolean;
  padLeft?: boolean;
  grouping?: boolean;
}) {
  const f = useUrlState();
  const set = useUrlState((s) => s.setFilters);
  const setLanes = useUrlState((s) => s.setLanes);
  const { pick } = useShell();
  const m3 = useSkin() === 'material3';
  const facets = repoFacets(issues);
  const pr = prioOf(f.prio);
  const tag = tagById(board, f.tag);
  const pickPrio = (anchor: HTMLElement) => {
    if (f.prio) return set({ prio: '' });
    const n = (p: string) =>
      issues.filter((i) => !i.archived && (p === 'none' ? !i.priority : i.priority === p)).length;
    const items: PickerItem[] = [
      ...PRIORITIES.map(([id, l, g]) => ({
        value: id,
        label: m3 ? l : `${g} ${l}`,
        sub: String(n(id)),
      })),
      { value: 'none', label: t('Not set'), sub: String(n('none')) },
    ];
    pick({
      anchor,
      title: t('Filter by priority'),
      search: false,
      groups: [{ items }],
      onPick: (v) => set({ prio: v }),
    });
  };
  const pickTag = (anchor: HTMLElement) => {
    if (f.tag) return set({ tag: '' });
    const items: PickerItem[] = (board?.tags ?? []).map((tv) => ({
      value: tv.id,
      label: tv.name,
      sub: String(tv.count ?? ''),
      icon: <i className="swc" style={{ background: tv.color, borderRadius: '50%' }} />,
    }));
    pick({
      anchor,
      title: t('Filter by tag'),
      groups: [{ items }],
      onPick: (v) => set({ tag: v }),
    });
  };
  const pickRepo = (anchor: HTMLElement) => {
    if (f.repo) return set({ repo: '' });
    const items: PickerItem[] = facets.map(([r, n]) => ({ value: r, label: r, sub: String(n) }));
    pick({
      anchor,
      title: t('Filter by repo'),
      search: items.length > 8,
      groups: [{ items }],
      onPick: (v) => set({ repo: v }),
    });
  };
  const pickGroup = (anchor: HTMLElement) => {
    const items: PickerItem[] = [
      { value: 'project', label: t('Requirement'), sub: f.lanes ? '' : t('current') },
      { value: 'parent', label: t('Subtasks'), sub: f.lanes === 'parent' ? t('current') : '' },
      { value: 'none', label: t('No grouping'), sub: f.lanes === 'none' ? t('current') : '' },
    ];
    pick({
      anchor,
      title: t('Board grouping'),
      search: false,
      groups: [{ items }],
      onPick: (v) => setLanes(v === 'none' ? 'none' : v === 'parent' ? 'parent' : ''),
    });
  };
  const prioLabel = f.prio
    ? t('Priority: {v0}', { v0: f.prio === 'none' ? t('Not set') : (pr?.[1] ?? f.prio) })
    : t('Priority');
  const tagLabel = f.tag ? t('Tag: {v0}', { v0: tag?.name ?? f.tag }) : t('Tag');
  const groupLabel = t('Group: {v0}', {
    v0:
      f.lanes === 'none'
        ? t('No grouping')
        : f.lanes === 'parent'
          ? t('Subtasks')
          : t('Requirement'),
  });
  return (
    <div className="bar" style={padLeft ? undefined : { paddingLeft: 0 }}>
      {search ? (
        m3 ? (
          <TextField
            variant="filter"
            value={f.q}
            onChange={(q) => set({ q })}
            placeholder={t('Filter the board (/)')}
            ariaLabel={t('Filter the board')}
            leadingIcon="filter_list"
            dataKeep="filter"
          />
        ) : (
          <label className="bsearch-w">
            {SearchGlyph}
            <TextField
              variant="filter"
              value={f.q}
              onChange={(q) => set({ q })}
              placeholder={t('Filter the board')}
              ariaLabel={t('Filter the board (/)')}
              dataKeep="filter"
            />
          </label>
        )
      ) : null}
      {search ? <AgentFilter board={board} /> : null}
      <ChipSet label={t('Repo')}>
        <FacetMenu
          label={
            m3
              ? f.repo
                ? t('Repo: {repo}', { repo: f.repo })
                : t('Repo')
              : f.repo
                ? t('Repo: {repo} ✕', { repo: f.repo })
                : t('Repo ▾')
          }
          selected={!!f.repo}
          icon={f.repo ? 'close' : 'arrow_drop_down'}
          onOpen={pickRepo}
          id="facet-repo"
        />
        {board ? (
          <>
            <FacetMenu
              label={m3 ? prioLabel : f.prio ? `${prioLabel} ✕` : t('Priority ▾')}
              selected={!!f.prio}
              icon={f.prio ? (pr?.[3] ?? 'close') : 'arrow_drop_down'}
              onOpen={pickPrio}
              id="facet-prio"
            />
            <FacetMenu
              label={m3 ? tagLabel : f.tag ? `${tagLabel} ✕` : t('Tag ▾')}
              selected={!!f.tag}
              icon={f.tag ? 'close' : 'arrow_drop_down'}
              onOpen={pickTag}
              id="facet-tag"
            />
            {grouping ? (
              <FacetMenu
                label={m3 ? groupLabel : `${groupLabel} ▾`}
                selected={!f.lanes}
                icon="arrow_drop_down"
                onOpen={pickGroup}
                id="facet-group"
              />
            ) : null}
          </>
        ) : null}
      </ChipSet>
      {search ? (
        <>
          <span className="grow" />
          <ChipSet label={t('Scope')}>
            <Chip
              label={t('Only in progress')}
              selected={f.active}
              onClick={() => set({ active: !f.active })}
            />
            <Chip
              label={t('Only mine to handle')}
              selected={f.mine}
              onClick={() => set({ mine: !f.mine })}
            />
            <Chip
              label={t('Show archived')}
              selected={f.archived}
              onClick={() => set({ archived: !f.archived })}
            />
          </ChipSet>
        </>
      ) : null}
    </div>
  );
}

/** The draft's `.dm` row: the danmaku band of major events (toggle in the top bar). */
export function DmRow({ board }: { board: Board | undefined }) {
  return <Danmaku board={board} />;
}

type ColumnsProps = {
  board: Board | undefined;
  issues: Issue[];
  filters: Filters;
  selectedId: string;
  onOpen: (id: string) => void;
  loading: boolean;
  /** Lanes per requirement (board design B, the board's default). */
  lanes?: boolean;
  /** What a lane stands for: a requirement (default) or a parent task (Jira's "Group: Subtask"). */
  laneBy?: 'project' | 'parent';
  /** The page already names the requirement (a project page): cards drop the requirement chip and context ring. */
  grouped?: boolean;
};

function AddButton() {
  const m3 = useSkin() === 'material3';
  const { openNew } = useShell();
  return m3 ? (
    <IconButton icon="add" label={t('New (C)')} className="add" onClick={() => openNew()} />
  ) : (
    <button
      className="add"
      type="button"
      title={t('New (C)')}
      aria-label={t('New task')}
      onClick={() => openNew()}
    >
      +
    </button>
  );
}

/** Done's "Show N done earlier" / "Only those done in the last 24 hours" switch. */
function MoreDone({
  hidden,
  open,
  onToggle,
}: {
  hidden: number;
  open: boolean;
  onToggle: () => void;
}) {
  if (!hidden && !open) return null;
  return (
    <button className="more-done" type="button" onClick={onToggle}>
      {open
        ? t('Only those done in the last 24 hours')
        : t('Show {hidden} done earlier', { hidden })}
    </button>
  );
}

/** Five columns of cards (or lanes of them); loading skeletons; the empty state. */
export function Columns({
  board,
  issues,
  filters,
  selectedId,
  onOpen,
  loading,
  lanes = false,
  laneBy = 'project',
  grouped = false,
}: ColumnsProps) {
  const set = useUrlState((s) => s.setFilters);
  const dnd = useBoardDnd(board);
  const boardRef = useRef<HTMLDivElement>(null);
  useCardFlip(
    boardRef,
    layoutKey(board?.issues ?? [], lanes ? laneBy : ''),
    `${lanes ? laneBy : ''}|${JSON.stringify(filters)}`,
  );
  if (loading) {
    return (
      <div className="board">
        {COLS.map(([id, l]) => (
          <section className="col" key={id}>
            <div className="colh">{l}</div>
            <div className="cards">
              <div className="skel" />
              <div className="skel" />
            </div>
          </section>
        ))}
      </div>
    );
  }
  if (!board?.issues.length) {
    return (
      <div className="board">
        <div className="empty">
          <h3>{t('No tasks yet')}</h3>
          {t('Press C to create one, or wait for agents to start work and they appear here')}
        </div>
      </div>
    );
  }
  if (lanes)
    return (
      <Lanes
        board={board}
        issues={issues}
        filters={filters}
        selectedId={selectedId}
        onOpen={onOpen}
        dnd={dnd}
        by={laneBy}
        boardRef={boardRef}
      />
    );
  return (
    <div className="board" data-scroll="board" ref={boardRef}>
      {COLS.map(([id, label]) => {
        let cards = issues.filter((i) => i.column === id);
        let hidden = 0;
        if (id === 'done') ({ shown: cards, hidden } = splitDone(cards, board.now, filters.older));
        const drop = dnd.column(id);
        return (
          <section
            className={drop.over ? 'col drop' : 'col'}
            key={id}
            data-col={id}
            aria-label={label}
          >
            <div className={wipOver(board, id, cards.length) ? 'colh wipover' : 'colh'}>
              {label} <b>{cards.length}</b>
              <Wip board={board} col={id} n={cards.length} />
              {id === 'todo' ? <AddButton /> : null}
            </div>
            <div className="cards">
              {cards.map((i) => (
                <IssueCard
                  key={i.id}
                  board={board}
                  issue={i}
                  selected={i.id === selectedId}
                  onOpen={onOpen}
                  drag={dnd.card(i.id, i.column)}
                  grouped={grouped}
                />
              ))}
              {id === 'done' ? (
                <MoreDone
                  hidden={hidden}
                  open={filters.older}
                  onToggle={() => set({ older: !filters.older })}
                />
              ) : null}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** A column's WIP limit (Jira column constraints, set in Settings): over it, the head turns red. */
const wipOver = (b: Board | undefined, col: Column, n: number) =>
  !!b?.wip?.[col] && n > b.wip[col]!;
function Wip({ board, col, n }: { board: Board | undefined; col: Column; n: number }) {
  const max = board?.wip?.[col];
  if (!max) return null;
  return (
    <span
      className="wipn"
      title={
        n > max
          ? t('Over the column limit {max} (change it in Settings)', { max })
          : t('Column limit {max}', { max })
      }
    >
      {n > max ? t('Over limit {max}', { max }) : t('Limit {max}', { max })}
    </span>
  );
}

/** Board design B: a shared column-head row, then one lane per requirement (folds, remembered in this browser). */
function Lanes({
  board,
  issues,
  filters,
  selectedId,
  onOpen,
  dnd,
  by,
  boardRef,
}: {
  board: Board;
  issues: Issue[];
  filters: Filters;
  selectedId: string;
  onOpen: (id: string) => void;
  dnd: ReturnType<typeof useBoardDnd>;
  by: 'project' | 'parent';
  boardRef: RefObject<HTMLDivElement | null>;
}) {
  const m3 = useSkin() === 'material3';
  const set = useUrlState((s) => s.setFilters);
  const folded = useFoldedLanes();
  // Show done earlier per lane (this page only); the URL's `older` still opens every lane at once.
  const [olderLanes, setOlderLanes] = useState<ReadonlySet<string>>(new Set());
  const saved = useLaneOrder();
  const lanes = applyLaneOrder(
    by === 'parent' ? buildParentLanes(board, issues) : buildLanes(board, issues),
    saved,
  );
  const drag = useLaneDrag(lanes.map((l) => l.key));
  const cellsOf = (l: Lane) => {
    const older = filters.older || olderLanes.has(l.key);
    return COLS.map(([id]) => {
      const all = l.issues.filter((i) => i.column === id);
      return id === 'done'
        ? { id, ...splitDone(all, board.now, older), older }
        : { id, shown: all, hidden: 0, older: false };
    });
  };
  const cells = new Map(lanes.map((l) => [l.key, cellsOf(l)]));
  const count = (col: Column) =>
    lanes.reduce((n, l) => n + (cells.get(l.key)?.find((c) => c.id === col)?.shown.length ?? 0), 0);
  const flipOlder = (key: string) =>
    setOlderLanes((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  return (
    <div className="board lanes" data-scroll="board" ref={boardRef}>
      <div className="lheads">
        {COLS.map(([id, label]) => (
          <div
            className={wipOver(board, id, count(id)) ? 'lh wipover' : 'lh'}
            key={id}
            data-col={id}
          >
            {label} <b>{count(id)}</b>
            <Wip board={board} col={id} n={count(id)} />
            {id === 'todo' ? <AddButton /> : null}
          </div>
        ))}
      </div>
      {lanes.length ? null : <div className="lnone">{t('No tasks match the filters')}</div>}
      {lanes.map((l) => {
        // a lane whose tasks are all done starts folded; opening it
        // is remembered as open:<key>, folding a busy lane as <key>
        const allDone = l.issues.length > 0 && l.issues.every((i) => i.column === 'done');
        const open = allDone ? folded.has(`open:${l.key}`) : !folded.has(l.key);
        const flip = () => toggleLane(allDone ? `open:${l.key}` : l.key);
        return (
          <section className="lane" key={l.key} data-lane={l.key} aria-label={l.label}>
            <button
              type="button"
              className="lhd"
              aria-expanded={open}
              onClick={() => (drag.dragged() ? undefined : flip())}
              onPointerDown={drag.onHead(l.key)}
              onKeyDown={drag.onKey(l.key)}
              title={t('{v0} this lane · drag to reorder (Alt+↑/↓)', {
                v0: open ? t('Collapse') : t('Expand'),
              })}
            >
              <span className="car" aria-hidden="true">
                {m3 ? <Sym name={open ? 'expand_more' : 'chevron_right'} /> : open ? '▾' : '▸'}
              </span>
              {(() => {
                // the project's own logo (trial, 2026-12-20): found in its repos by the server; none -> nothing
                if (l.key === INBOX_LANE)
                  // Unsorted has no project: the same inbox mark the sidebar uses
                  return (
                    <svg
                      className="llogo llinbox"
                      viewBox="0 0 16 16"
                      width={16}
                      height={16}
                      aria-hidden="true"
                    >
                      <rect width="16" height="16" rx="4" fill="#8a909c" />
                      <path
                        d="M4 5h8v6H4z M4 8.5h2.2l.8 1.2h2l.8-1.2H12"
                        fill="none"
                        stroke="#fff"
                        strokeWidth="1.2"
                        strokeLinejoin="round"
                      />
                    </svg>
                  );
                const sp = (board.spaces ?? []).find(
                  (x) => x.key === (l.project?.space ?? l.parent?.space),
                );
                return sp?.logo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    className="llogo"
                    src={`/api/v2/spaces/${encodeURIComponent(sp.key)}/logo`}
                    alt=""
                    width={16}
                    height={16}
                    title={sp.name}
                  />
                ) : null;
              })()}
              <i className="sq" style={{ background: l.color }} />
              {l.project ? <ThemeLabel theme={l.project.theme} /> : null}
              <span className="ln">{l.label}</span>
              <span className="n">
                {l.issues.length} {l.unit ?? t(' tasks')}
              </span>
              {l.waiting ? (
                <span className="w">
                  · {l.waiting} {t(' waiting for you')}
                </span>
              ) : null}
            </button>
            {open ? (
              <div className="lrow">
                {(cells.get(l.key) ?? []).map((c) => {
                  const label = COLS.find((x) => x[0] === c.id)?.[1] ?? c.id;
                  const drop = dnd.column(c.id, l.key);
                  return (
                    <div
                      className={drop.over ? 'cell drop' : 'cell'}
                      key={c.id}
                      data-col={c.id}
                      aria-label={label}
                      role="group"
                    >
                      {c.shown.map((i) => (
                        <IssueCard
                          key={i.id}
                          board={board}
                          issue={i}
                          selected={i.id === selectedId}
                          onOpen={onOpen}
                          drag={dnd.card(i.id, i.column, l.key)}
                          grouped
                        />
                      ))}
                      {c.id === 'done' ? (
                        <MoreDone
                          hidden={c.hidden}
                          open={c.older}
                          onToggle={() =>
                            filters.older ? set({ older: false }) : flipOlder(l.key)
                          }
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
