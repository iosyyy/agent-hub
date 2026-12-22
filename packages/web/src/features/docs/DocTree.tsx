'use client';

import './docs.css';

import { cx } from '@agent-hub/ui';
import type { DocItem, DocsTree } from '@shared/types';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ChoiceChips } from '@/components/ChoiceChips';
import { useShell } from '@/components/shell-context';
import { toggleDocGroup, useOpenDocGroups } from '@/features/board/lane-fold';
import { t } from '@/i18n';
import {
  docGroups,
  GROUP_MORE,
  GROUP_PAGE,
  MAIN_TYPES,
  matches,
  newestFirst,
  RECENT_ROWS,
  recentDocs,
  typeCounts,
  typeWord,
  visibleDocs,
  whenText,
  writer,
  writtenAt,
} from '@/lib/docs';
import { errorMessage } from '@/lib/mutations';

export const docHref = (id: string) => `/docs?doc=${encodeURIComponent(id)}`;

type Props = {
  tree: DocsTree | undefined;
  /** The clock "today" and "last 7 days" count from. */
  now: number;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  selected: string;
  filter: string;
  onFilter: (q: string) => void;
  type: string;
  onType: (type: string) => void;
  onSelect: (id: string) => void;
};

/**
 * The docs list (design U2, 340 px): the text filter, the type chips with their counts, "Last 7 days", then the docs by
 * requirement: folded groups (the open ones are remembered in this browser), the docs of no requirement in one group
 * per project. A group opens with GROUP_PAGE rows and grows by "Show N more"; the selected doc is always among them.
 */
export function DocTree({
  tree,
  now,
  loading,
  error,
  onRetry,
  selected,
  filter,
  onFilter,
  type,
  onType,
  onSelect,
}: Props) {
  const opened = useOpenDocGroups();
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [allRecent, setAllRecent] = useState(false);
  // the group of a selected doc that is in no other list opens by itself; folded by hand, it stays so for this doc
  const [shut, setShut] = useState('');
  const q = filter.trim();
  const found = useMemo(() => newestFirst(tree).filter((d) => matches(d, q)), [tree, q]);
  const shown = useMemo(() => (type ? found.filter((d) => d.type === type) : found), [found, type]);
  const recent = useMemo(() => recentDocs(shown, now), [shown, now]);
  const groups = useMemo(() => {
    const keep = new Set(shown.map((d) => d.id));
    return docGroups(tree, (d) => keep.has(d.id));
  }, [tree, shown]);
  const names = useMemo(() => new Map((tree?.spaces ?? []).map((s) => [s.key, s.name])), [tree]);
  const scanning = !!tree?.scan.scanning;
  const recentRows = allRecent ? recent : recent.slice(0, RECENT_ROWS);
  const autoOpen =
    selected && !recentRows.some((d) => d.id === selected)
      ? (groups.find((g) => g.docs.some((d) => d.id === selected))?.key ?? '')
      : '';
  // Bring the selected doc into view once the list has it (a deep link, ⌘K, Open notes); not on every poll.
  const asideRef = useRef<HTMLElement>(null);
  const loaded = !!tree;
  useEffect(() => {
    if (!loaded || !selected) return;
    asideRef.current?.querySelector<HTMLElement>('.drow.on')?.scrollIntoView?.({ block: 'nearest' });
  }, [loaded, selected]);
  const row = (d: DocItem, withProject: boolean) => (
    <DocRow
      key={d.id}
      doc={d}
      now={now}
      project={withProject ? (names.get(d.space ?? '') ?? '') : ''}
      on={d.id === selected}
      onSelect={onSelect}
    />
  );
  return (
    <aside className="dtree" aria-label={t('Page tree')} ref={asideRef}>
      <div className="dtop">
        <label className="dfilter">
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
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <input
            value={filter}
            onChange={(e) => onFilter(e.target.value)}
            placeholder={t('Filter pages')}
            aria-label={t('Filter pages')}
            data-keep="filter"
          />
        </label>
        {tree ? <TypeChips docs={found} type={type} onType={onType} /> : null}
      </div>
      {scanning && !tree?.total ? <div className="dmsg">{t('Scanning docs…')}</div> : null}
      {tree?.scan.error ? (
        <div className="dmsg bad">
          {t('Last scan failed: ')}
          {tree.scan.error}
        </div>
      ) : null}
      {error && !tree ? (
        <div className="dmsg bad" role="alert">
          {t('Couldn\'t load docs: ')}
          {errorMessage(error, t('empty response'))}{' '}
          <button type="button" className="linkbtn" onClick={onRetry}>
            {t('Retry')}
          </button>
        </div>
      ) : null}
      {loading && !tree ? (
        <div className="dskel" aria-label={t('Loading')}>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <i key={i} />
          ))}
        </div>
      ) : null}
      {tree && !shown.length ? (
        <div className="dmsg">
          {q
            ? t('No docs match "{v0}"', { v0: q })
            : scanning || type
              ? t('No docs yet')
              : t('No docs yet. Add folders in Settings → Doc directories')}
        </div>
      ) : null}
      {recent.length ? (
        <section aria-label={t('Last 7 days')}>
          <h2 className="dsec">{t('Last 7 days')}</h2>
          {recentRows.map((d) => row(d, true))}
          {recent.length > RECENT_ROWS ? (
            <button
              type="button"
              className="dmore"
              aria-expanded={allRecent}
              onClick={() => setAllRecent((x) => !x)}
            >
              {allRecent ? t('Show less') : t('Show all {n}', { n: recent.length })}
            </button>
          ) : null}
        </section>
      ) : null}
      {groups.length ? (
        <section aria-label={t('By requirement')}>
          <h2 className="dsec">{t('By requirement')}</h2>
          {groups.map((g) => {
            const auto = g.key === autoOpen && shut !== `${g.key} ${selected}`;
            const open = !!q || opened.has(g.key) || auto;
            const { shown: rows, hidden } = visibleDocs(
              g.docs,
              limits[g.key] ?? GROUP_PAGE,
              g.key === autoOpen ? selected : '',
            );
            return (
              <div className="dgroup" key={g.key} data-group={g.key}>
                <button
                  type="button"
                  className="dgh"
                  aria-expanded={open}
                  title={q ? t('Expanded while filtering') : g.title}
                  onClick={() => {
                    if (q) return;
                    if (open) setShut(`${g.key} ${selected}`);
                    if (opened.has(g.key) || !open) toggleDocGroup(g.key);
                  }}
                >
                  <span className="car" aria-hidden="true">
                    ›
                  </span>
                  <span className="gn">{g.title}</span>
                  <span className="gc">{g.docs.length}</span>
                </button>
                {open ? rows.map((d) => row(d, false)) : null}
                {open && hidden ? (
                  <button
                    type="button"
                    className="dmore"
                    onClick={() => setLimits((m) => ({ ...m, [g.key]: rows.length + GROUP_MORE }))}
                  >
                    {t('Show')} {Math.min(hidden, GROUP_MORE)} {t('more')}
                    {hidden > GROUP_MORE ? t(' ({hidden} more)', { hidden }) : ''}
                  </button>
                ) : null}
              </div>
            );
          })}
        </section>
      ) : null}
    </aside>
  );
}

/** All, the four main types, then "More": the other types in a menu; the one picked there takes the chip's place. */
function TypeChips({ docs, type, onType }: { docs: DocItem[]; type: string; onType: (type: string) => void }) {
  const { pick } = useShell();
  const counts = typeCounts(docs);
  const rest = counts.slice(MAIN_TYPES);
  const picked = rest.find((x) => x.id === type);
  return (
    <ChoiceChips
      label={t('Doc type')}
      items={[{ id: '', label: t('All'), count: docs.length }, ...counts.slice(0, MAIN_TYPES)]}
      value={type}
      onChange={onType}
    >
      <button
        type="button"
        className={cx('pchip', !!picked && 'on')}
        aria-haspopup="dialog"
        aria-pressed={!!picked}
        data-id="more"
        onClick={(e) =>
          pick({
            anchor: e.currentTarget,
            title: t('Doc type'),
            search: false,
            groups: [{ items: rest.map((x) => ({ value: x.id, label: x.label, sub: String(x.count) })) }],
            onPick: onType,
          })
        }
      >
        {picked ? picked.label : t('More')}
        {picked ? <span className="pcn">{picked.count}</span> : null} ▾
      </button>
    </ChoiceChips>
  );
}

/** Two lines: the type and the title; then "task ID · who wrote it · when". A doc of no task says its project instead,
 *  where the list does not already. */
function DocRow({
  doc: d,
  now,
  project,
  on,
  onSelect,
}: {
  doc: DocItem;
  now: number;
  project: string;
  on: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <a
      className={cx('drow', on && 'on')}
      href={docHref(d.id)}
      aria-current={on ? 'page' : undefined}
      title={d.title}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        onSelect(d.id);
      }}
    >
      <span className="dty" data-type={d.type}>
        {typeWord(d.type, d.type_label)}
      </span>
      <span className="dtx">
        <span className="tt">{d.title}</span>
        <span className="dsub">
          {[d.task?.key || project, writer(d), whenText(writtenAt(d), now)].filter(Boolean).join(' · ')}
        </span>
      </span>
    </a>
  );
}
