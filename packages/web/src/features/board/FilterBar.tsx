'use client';

import { TextField, useSkin } from '@agent-hub/ui';
import type { PickerItem } from '@agent-hub/ui/components/Picker';
import type { Board, Issue } from '@shared/types';
import {
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { AgentLogo, hasAgentLogo } from '@/components/AgentLogo';
import { useShell } from '@/components/shell-context';
import { t } from '@/i18n';
import {
  agentMark,
  AV_B,
  type Filters,
  prioOf,
  PRIORITIES,
  profileLetter,
  repoFacets,
  tagById,
} from '@/lib/board';
import { useUrlState } from '@/lib/url-state';

/** The "/" shortcut asks the filter row to open its menu (or the phone sheet) and focus the text filter. */
export const FILTER_FOCUS = 'agent-hub:filter-focus';

const PHONE = '(max-width: 760px)';
const subscribePhone = (fn: () => void) => {
  const m = typeof window.matchMedia === 'function' ? window.matchMedia(PHONE) : null;
  m?.addEventListener('change', fn);
  return () => m?.removeEventListener('change', fn);
};
const isPhone = () => typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches;
/** True at phone width (≤ 760 px), where the filter row is one button that opens a sheet. */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribePhone, isPhone, () => false);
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
const GearGlyph = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1" />
  </svg>
);

const icon = (d: string, size = 16) => (
  <svg className="fic" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d={d} />
  </svg>
);
const Caret = icon('M7 10l5 5 5-5z');
const Chevron = icon('M9.3 6.3 8 7.6l4.4 4.4L8 16.4l1.3 1.3L15 12z');
const Cross = icon(
  'M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12 19 6.4 17.6 5 12 10.6z',
  14,
);

/** The agent's display name: its label, else its profile id. */
const agentName = (a: { label?: string | null; profile: string }) => a.label || a.profile;

/** The agents as a stack of overlapping round logos: a click shows only that agent's tasks, again clears it; the
 *  selected one has a ring; the tooltip names it. Same markup in both skins. */
function AgentStack({ board }: { board: Board | undefined }) {
  const agent = useUrlState((s) => s.agent);
  const set = useUrlState((s) => s.setFilters);
  const agents = board?.agents ?? [];
  if (!agents.length) return null;
  return (
    <div className="agents" role="group" aria-label={t('Filter by agent profile')}>
      {agents.map((a) => {
        const L = profileLetter(a.profile);
        const on = agent === a.profile;
        const mk = agentMark(`${a.label} ${a.profile}`);
        const name = agentName(a);
        return (
          <button
            key={a.profile}
            type="button"
            className={on ? 'agav on' : 'agav'}
            aria-pressed={on}
            aria-label={t('Only {name}', { name })}
            title={name}
            data-agent={a.profile}
            onClick={() => set({ agent: on ? '' : a.profile })}
          >
            {mk && hasAgentLogo(mk.vendor) ? (
              <AgentLogo vendor={mk.vendor} size={22} />
            ) : (
              <i style={{ background: mk?.color ?? AV_B[L] ?? '#9fadbc' }}>{mk?.mark ?? L}</i>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** One picker row of the Filter menu (Repo / Priority / Tag): opens its picker; with a value set, a click clears it. */
function FacetRow({
  id,
  label,
  value,
  onOpen,
}: {
  id: string;
  label: string;
  value: string;
  onOpen: (anchor: HTMLElement) => void;
}) {
  return (
    <button
      id={id}
      type="button"
      className={value ? 'frow on' : 'frow'}
      aria-haspopup="dialog"
      aria-pressed={!!value}
      title={value ? t('Clear') : undefined}
      onClick={(e) => onOpen(e.currentTarget)}
    >
      <span className="fl">{label}</span>
      <span className="fv">{value}</span>
      {value ? Cross : Chevron}
    </button>
  );
}

/** The Filter menu's rows: the board's text filter first ("/" focuses it), then the Repo / Priority / Tag pickers. */
function FilterRows({
  issues,
  board,
  focus,
}: {
  issues: Issue[];
  board: Board | undefined;
  focus: number;
}) {
  const f = useUrlState();
  const set = useUrlState((s) => s.setFilters);
  const { pick } = useShell();
  const m3 = useSkin() === 'material3';
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    const id = requestAnimationFrame(() =>
      box.current?.querySelector<HTMLElement>('[data-keep="filter"]')?.focus(),
    );
    return () => cancelAnimationFrame(id);
  }, [focus]);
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
    const items: PickerItem[] = repoFacets(issues).map(([r, n]) => ({
      value: r,
      label: r,
      sub: String(n),
    }));
    pick({
      anchor,
      title: t('Filter by repo'),
      search: items.length > 8,
      groups: [{ items }],
      onPick: (v) => set({ repo: v }),
    });
  };
  return (
    <div className="frows" ref={box}>
      <div className="ftext">
        {m3 ? (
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
        )}
      </div>
      <FacetRow id="facet-repo" label={t('Repo')} value={f.repo} onOpen={pickRepo} />
      {board ? (
        <>
          <FacetRow
            id="facet-prio"
            label={t('Priority')}
            value={f.prio ? (f.prio === 'none' ? t('Not set') : (pr?.[1] ?? f.prio)) : ''}
            onOpen={pickPrio}
          />
          <FacetRow
            id="facet-tag"
            label={t('Tag')}
            value={f.tag ? (tag?.name ?? f.tag) : ''}
            onOpen={pickTag}
          />
        </>
      ) : null}
    </div>
  );
}

/** The View menu's rows: "Only in progress" and "Show archived", as toggle buttons. */
function ViewRows() {
  const active = useUrlState((s) => s.active);
  const archived = useUrlState((s) => s.archived);
  const set = useUrlState((s) => s.setFilters);
  const row = (label: string, on: boolean, flip: () => void) => (
    <button type="button" className={on ? 'frow on' : 'frow'} aria-pressed={on} onClick={flip}>
      <span className="ck" aria-hidden="true">
        ✓
      </span>
      <span className="fl">{label}</span>
    </button>
  );
  return (
    <div className="frows">
      {row(t('Only in progress'), active, () => set({ active: !active }))}
      {row(t('Show archived'), archived, () => set({ archived: !archived }))}
    </div>
  );
}

/** "Group: …" — the board's lanes (requirement / subtasks / none), a picker. */
function GroupButton({ wide = false }: { wide?: boolean }) {
  const lanes = useUrlState((s) => s.lanes);
  const setLanes = useUrlState((s) => s.setLanes);
  const { pick } = useShell();
  const pickGroup = (anchor: HTMLElement) => {
    const items: PickerItem[] = [
      { value: 'project', label: t('Requirement'), sub: lanes ? '' : t('current') },
      { value: 'parent', label: t('Subtasks'), sub: lanes === 'parent' ? t('current') : '' },
      { value: 'none', label: t('No grouping'), sub: lanes === 'none' ? t('current') : '' },
    ];
    pick({
      anchor,
      title: t('Board grouping'),
      search: false,
      groups: [{ items }],
      onPick: (v) => setLanes(v === 'none' ? 'none' : v === 'parent' ? 'parent' : ''),
    });
  };
  return (
    <button
      id="facet-group"
      type="button"
      className={wide ? 'fbtn wide' : 'fbtn'}
      aria-haspopup="dialog"
      onClick={(e) => pickGroup(e.currentTarget)}
    >
      <span className="fl">
        {t('Group: {v0}', {
          v0:
            lanes === 'none'
              ? t('No grouping')
              : lanes === 'parent'
                ? t('Subtasks')
                : t('Requirement'),
        })}
      </span>
      {Caret}
    </button>
  );
}

/** The filters that are set, for the chip row and the counts: one entry per filter with the patch that clears it. */
function useActiveFilters(board: Board | undefined) {
  const f = useUrlState();
  const out: Array<{ key: string; label: string; clear: Partial<Filters>; view?: boolean }> = [];
  if (f.agent) {
    const a = board?.agents?.find((x) => x.profile === f.agent);
    out.push({ key: 'agent', label: a ? agentName(a) : f.agent, clear: { agent: '' } });
  }
  if (f.repo) out.push({ key: 'repo', label: t('Repo: {repo}', { repo: f.repo }), clear: { repo: '' } });
  if (f.prio)
    out.push({
      key: 'prio',
      label: t('Priority: {v0}', {
        v0: f.prio === 'none' ? t('Not set') : (prioOf(f.prio)?.[1] ?? f.prio),
      }),
      clear: { prio: '' },
    });
  if (f.tag)
    out.push({
      key: 'tag',
      label: t('Tag: {v0}', { v0: tagById(board, f.tag)?.name ?? f.tag }),
      clear: { tag: '' },
    });
  if (f.q) out.push({ key: 'q', label: t('Contains: {q}', { q: f.q }), clear: { q: '' } });
  if (f.active)
    out.push({ key: 'active', label: t('Only in progress'), clear: { active: false }, view: true });
  if (f.archived)
    out.push({ key: 'archived', label: t('Show archived'), clear: { archived: false }, view: true });
  return out;
}

/** The second row, only when a filter is set: one removable chip per filter, then "Clear". */
export function ActiveFilters({ board }: { board: Board | undefined }) {
  const set = useUrlState((s) => s.setFilters);
  const on = useActiveFilters(board);
  if (!on.length) return null;
  return (
    <div className="fchips" role="group" aria-label={t('Active filters')}>
      {on.map((x) => (
        <button
          key={x.key}
          type="button"
          className="fchip"
          data-filter={x.key}
          title={t('Remove {name}', { name: x.label })}
          aria-label={t('Remove {name}', { name: x.label })}
          onClick={() => set(x.clear)}
        >
          <span className="fcl">{x.label}</span>
          <span aria-hidden="true">×</span>
        </button>
      ))}
      <button
        type="button"
        className="fclear"
        onClick={() => set(Object.assign({}, ...on.map((x) => x.clear)))}
      >
        {t('Clear')}
      </button>
    </div>
  );
}

/** A popover under a filter-row button: closes on a press outside (the pickers it opens are not outside) and on Esc. */
function Popover({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const el = e.target as Element | null;
      if (box.current?.parentElement?.contains(el) || el?.closest?.('.pal.pop')) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      // a picker opened from a row closes itself first
      if (e.key !== 'Escape' || document.querySelector('.pal.pop')) return;
      e.preventDefault(); // this Esc closes the menu only, not the task panel under it
      onClose();
      box.current?.parentElement?.querySelector<HTMLElement>('.fbtn')?.focus();
    };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('keydown', key, true);
    };
  }, [onClose]);
  return (
    <div className="fpop" role="dialog" aria-label={label} ref={box}>
      {children}
    </div>
  );
}

/** Phone width: every control of the filter row in one sheet from the bottom. */
function Sheet({
  issues,
  board,
  grouping,
  focus,
  onClose,
}: {
  issues: Issue[];
  board: Board | undefined;
  grouping: boolean;
  focus: number;
  onClose: () => void;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.pal.pop')) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [onClose]);
  return (
    <>
      <div className="fscrim" onClick={onClose} />
      <div className="fsheet" role="dialog" aria-modal="true" aria-label={t('Filter')}>
        <div className="fsh">
          <b>{t('Filter')}</b>
          <button type="button" className="fshx" aria-label={t('Close')} onClick={onClose}>
            {Cross}
          </button>
        </div>
        <FilterRows issues={issues} board={board} focus={focus} />
        <AgentStack board={board} />
        {grouping ? <GroupButton wide /> : null}
        <ViewRows />
      </div>
    </>
  );
}

/**
 * The filter controls on the tab row (board R1), all mirrored to the URL: the agent logos as a stack, one "Filter"
 * menu (text filter, Repo / Priority / Tag) with a count, [Group on the board] and a "View" menu (Only in progress,
 * Show archived). At phone width the row is one "Filter" button that opens the same controls in a sheet.
 * Same markup in both skins.
 */
export function FilterBar({
  issues,
  board,
  grouping = false,
}: {
  issues: Issue[];
  board?: Board;
  grouping?: boolean;
}) {
  const phone = usePhone();
  const on = useActiveFilters(board);
  const filters = on.filter((x) => !x.view).length;
  const [menu, setMenu] = useState<'' | 'filter' | 'view'>('');
  const [sheet, setSheet] = useState(false);
  // bumps when the text filter should take the focus (the Filter menu opens, or "/" is pressed)
  const [focus, setFocus] = useState(0);
  const close = () => setMenu('');
  const closeSheet = () => setSheet(false);
  useEffect(() => {
    const onSlash = () => {
      if (isPhone()) setSheet(true);
      else setMenu('filter');
      setFocus((n) => n + 1);
    };
    window.addEventListener(FILTER_FOCUS, onSlash);
    return () => window.removeEventListener(FILTER_FOCUS, onSlash);
  }, []);
  const count = (n: number) =>
    n ? (
      <b className="fcount" aria-label={t('{n} active', { n })}>
        {n}
      </b>
    ) : null;
  return (
    <div className="fbar" data-filter-bar="">
      {phone ? null : (
        <div className="fctl">
          <AgentStack board={board} />
          <div className="fwrap">
            <button
              id="filterbtn"
              type="button"
              className={menu === 'filter' ? 'fbtn open' : 'fbtn'}
              aria-haspopup="dialog"
              aria-expanded={menu === 'filter'}
              onClick={() => {
                setMenu((m) => (m === 'filter' ? '' : 'filter'));
                setFocus((n) => n + 1);
              }}
            >
              <span className="fl">{t('Filter')}</span>
              {count(filters)}
              {Caret}
            </button>
            {menu === 'filter' ? (
              <Popover label={t('Filter')} onClose={close}>
                <FilterRows issues={issues} board={board} focus={focus} />
              </Popover>
            ) : null}
          </div>
          {grouping && board ? <GroupButton /> : null}
          <div className="fwrap">
            <button
              id="viewbtn"
              type="button"
              className={menu === 'view' ? 'fbtn open' : 'fbtn'}
              aria-haspopup="dialog"
              aria-expanded={menu === 'view'}
              onClick={() => setMenu((m) => (m === 'view' ? '' : 'view'))}
            >
              {GearGlyph}
              <span className="fl">{t('View')}</span>
            </button>
            {menu === 'view' ? (
              <Popover label={t('View')} onClose={close}>
                <ViewRows />
              </Popover>
            ) : null}
          </div>
        </div>
      )}
      <button
        id="filtersheet"
        type="button"
        className="fbtn fphone"
        aria-haspopup="dialog"
        aria-expanded={sheet && phone}
        onClick={() => {
          setFocus(0); // a tap opens the sheet without raising the keyboard
          setSheet(true);
        }}
      >
        <span className="fl">{t('Filter')}</span>
        {count(on.length)}
      </button>
      {sheet && phone ? (
        <Sheet
          issues={issues}
          board={board}
          grouping={grouping && !!board}
          focus={focus}
          onClose={closeSheet}
        />
      ) : null}
    </div>
  );
}
