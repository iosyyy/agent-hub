'use client';

import { IconButton, Tabs, useSkin } from '@agent-hub/ui';
import type { Board, Column, Issue } from '@shared/types';
import { useRouter } from 'next/navigation';
import { type CSSProperties, type ReactNode, type RefObject, useRef, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { ActiveFilters, FilterBar } from '@/features/board/FilterBar';
import { layoutKey, useCardFlip } from '@/features/board/flip';
import { toggleLane, useFoldedLanes, useLaneOrder } from '@/features/board/lane-fold';
import { useBoardDnd } from '@/features/board/useBoardDnd';
import { useLaneDrag } from '@/features/board/useLaneDrag';
import { Danmaku } from '@/features/danmaku/Danmaku';
import { ThemeLabel } from '@/features/hierarchy/bits';
import { t } from '@/i18n';
import { COLS, type Filters, splitDone } from '@/lib/board';
import { applyLaneOrder, buildLanes, buildParentLanes, INBOX_LANE, type Lane } from '@/lib/lanes';
import { carryQuery, useUrlState } from '@/lib/url-state';

import { FixtureTag, Sym } from './bits';
import { IssueCard } from './IssueCard';

export { ActiveFilters, FilterBar };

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

/**
 * The head of the four board views (board R1): no breadcrumb and no big title (the page's name stays as a heading for
 * screen readers); the view tabs on the left, then the page's own tags, then the filter controls on the right of the
 * same row; under it the active filters as removable chips, only when one is set.
 */
export function BoardHead({
  active,
  title,
  board,
  filters = true,
  grouping = false,
  fixture = false,
  error,
  extra,
}: {
  active: string;
  title: string;
  board: Board | undefined;
  /** The filter controls and the chip row (PRs & CI has none). */
  filters?: boolean;
  /** The board's "Group: …" button. */
  grouping?: boolean;
  fixture?: boolean;
  error?: string;
  /** The page's own tags (e.g. the open-PR count), after the tabs. */
  extra?: ReactNode;
}) {
  return (
    <div className="head bhead">
      <h1 className="sr-only">{title}</h1>
      <div className="bhrow">
        <BoardTabs active={active} />
        <div className="bhx">
          <FixtureTag on={fixture} />
          {error ? <span className="tag guess">{error}</span> : null}
          {extra}
        </div>
        {filters ? (
          <FilterBar issues={board?.issues ?? []} board={board} grouping={grouping} />
        ) : null}
      </div>
      {filters ? <ActiveFilters board={board} /> : null}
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

/** Done's "Show N done earlier" / "Done in last 24 h" switch. */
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
        ? t('Done in last 24 h')
        : t('Show {hidden} older', { hidden })}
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
          {t('Press C to create one')}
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
  const cols = COLS.map(([id, label]) => {
    const all = issues.filter((i) => i.column === id);
    const { shown, hidden } =
      id === 'done' ? splitDone(all, board.now, filters.older) : { shown: all, hidden: 0 };
    return { id, label, shown, hidden };
  });
  const thin = thinColumns(cols.map((c) => [c.id, c.shown.length + c.hidden]));
  return (
    <div className="board" data-scroll="board" ref={boardRef} style={gridOf(thin)}>
      {cols.map(({ id, label, shown: cards, hidden }) => {
        const drop = dnd.column(id);
        const slim = thin.has(id);
        return (
          <section
            className={`col${drop.over ? ' drop' : ''}${slim ? ' thin' : ''}`}
            key={id}
            data-col={id}
            aria-label={label}
          >
            <ColHead board={board} id={id} label={label} n={cards.length} thin={slim} cls="colh" />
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

/** Width of a column that has no card: a strip with the column's name written vertically. */
export const THIN_COL = 44;

/** The columns drawn as a strip: those with no card on the whole board (cards behind "Show older" count), so the
 *  columns that have cards get the width. A board with no card at all keeps its five columns. */
export function thinColumns(counts: ReadonlyArray<readonly [Column, number]>): Set<Column> {
  if (counts.every(([, n]) => !n)) return new Set();
  return new Set(counts.filter(([, n]) => !n).map(([id]) => id));
}

/** The board's column tracks as a CSS variable (`--bcols`): a strip per empty column, the skin's `--bcol` otherwise. */
function gridOf(thin: ReadonlySet<Column>): CSSProperties {
  return {
    '--bcols': COLS.map(([id]) => (thin.has(id) ? `${THIN_COL}px` : 'var(--bcol)')).join(' '),
  } as CSSProperties;
}

/** A column's head: name, count, WIP limit and (To do) the + button. An empty column's head is the strip's vertical
 *  "Name · 0"; its limit moves to the tooltip. */
function ColHead({
  board,
  id,
  label,
  n,
  thin,
  cls,
}: {
  board: Board | undefined;
  id: Column;
  label: string;
  n: number;
  thin: boolean;
  cls: 'colh' | 'lh';
}) {
  const max = board?.wip?.[id];
  if (thin)
    return (
      <div
        className={`${cls} thin`}
        data-col={id}
        title={max ? `${label} · ${t('Column limit {max}', { max })}` : label}
      >
        <span className="vt">
          {label} · <b>{n}</b>
        </span>
      </div>
    );
  return (
    <div className={wipOver(board, id, n) ? `${cls} wipover` : cls} data-col={id}>
      {label} <b>{n}</b>
      <Wip board={board} col={id} n={n} />
      {id === 'todo' ? <AddButton /> : null}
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
          ? t('Over limit {max}', { max })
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
  const hiddenDone = lanes.reduce(
    (n, l) => n + (cells.get(l.key)?.find((c) => c.id === 'done')?.hidden ?? 0),
    0,
  );
  const thin = thinColumns(
    COLS.map(([id]) => [id, count(id) + (id === 'done' ? hiddenDone : 0)] as const),
  );
  return (
    <div className="board lanes" data-scroll="board" ref={boardRef} style={gridOf(thin)}>
      <div className="lheads">
        {COLS.map(([id, label]) => (
          <ColHead
            key={id}
            board={board}
            id={id}
            label={label}
            n={count(id)}
            thin={thin.has(id)}
            cls="lh"
          />
        ))}
      </div>
      {lanes.length ? null : <div className="lnone">{t('No matching tasks')}</div>}
      {lanes.map((l) => {
        // a lane whose tasks are all done starts folded; opening it
        // is remembered as open:<key>, folding a busy lane as <key>
        const allDone = l.issues.length > 0 && l.issues.every((i) => i.column === 'done');
        const open = allDone ? folded.has(`open:${l.key}`) : !folded.has(l.key);
        const flip = () => toggleLane(allDone ? `open:${l.key}` : l.key);
        const total = l.issues.length;
        const done = l.issues.filter((i) => i.column === 'done').length;
        return (
          <section className="lane" key={l.key} data-lane={l.key} aria-label={l.label}>
            <button
              type="button"
              className="lhd"
              aria-expanded={open}
              onClick={() => (drag.dragged() ? undefined : flip())}
              onPointerDown={drag.onHead(l.key)}
              onKeyDown={drag.onKey(l.key)}
              title={t('{v0} · drag to reorder (Alt+↑/↓)', {
                v0: open ? t('Collapse') : t('Expand'),
              })}
            >
              <span className="car" aria-hidden="true">
                {m3 ? (
                  <Sym name={open ? 'expand_more' : 'chevron_right'} />
                ) : (
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d={open ? 'm6 9 6 6 6-6' : 'm9 6 6 6-6 6'} />
                  </svg>
                )}
              </span>
              <LaneMark board={board} lane={l} />
              <span className="ln">{l.label}</span>
              {l.project ? <ThemeLabel theme={l.project.theme} /> : null}
              <span className="n" title={t('{done}/{n} done', { done, n: total })}>
                {done}/{total}
              </span>
              <span className={done === total ? 'lprog full' : 'lprog'} aria-hidden="true">
                <i style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
              </span>
              {l.waiting ? (
                <span className="w">{t('{waiting} waiting for you', { waiting: l.waiting })}</span>
              ) : null}
            </button>
            {open ? (
              <div className="lrow">
                {(cells.get(l.key) ?? []).map((c) => {
                  const label = COLS.find((x) => x[0] === c.id)?.[1] ?? c.id;
                  const drop = dnd.column(c.id, l.key);
                  const bare = !c.shown.length && !c.hidden && !c.older;
                  return (
                    <div
                      className={`cell${drop.over ? ' drop' : ''}${thin.has(c.id) ? ' thin' : ''}${bare ? ' bare' : ''}`}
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
                          noReq={by === 'project'}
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

/** The lane's one mark: the inbox sign for Unsorted, the project's own logo (found in its repos by the server), else
 *  the requirement's colour square. */
function LaneMark({ board, lane: l }: { board: Board; lane: Lane }) {
  if (l.key === INBOX_LANE)
    // Unsorted has no project: the same inbox mark the sidebar uses
    return (
      <svg className="llogo llinbox" viewBox="0 0 16 16" width={18} height={18} aria-hidden="true">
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
  const sp = (board.spaces ?? []).find((x) => x.key === (l.project?.space ?? l.parent?.space));
  return sp?.logo ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="llogo"
      src={`/api/v2/spaces/${encodeURIComponent(sp.key)}/logo`}
      alt=""
      width={18}
      height={18}
      title={sp.name}
    />
  ) : (
    <i className="sq llogo" style={{ background: l.color }} />
  );
}
