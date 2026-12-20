'use client';

import { cx } from '@agent-hub/ui';
import type { DocsTree } from '@shared/types';
import { useEffect, useMemo, useRef, useState } from 'react';

import { toggleDocGroup, useFoldedDocGroups } from '@/features/board/lane-fold';
import { buildTree, GROUP_MORE, GROUP_PAGE, visibleDocs } from '@/lib/docs';
import { errorMessage } from '@/lib/mutations';

import { TypeChip } from './bits';

export const docHref = (id: string) => `/docs?doc=${encodeURIComponent(id)}`;

type Props = {
  tree: DocsTree | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  selected: string;
  filter: string;
  onFilter: (q: string) => void;
  onSelect: (id: string) => void;
};

/**
 * D1's page tree (300 px): the filter box, then per space its requirements (caret, colour square, name; folds,
 * remembered in this browser) with their docs (type chip + title; the selected one blue), 未归类 last in each space.
 * A group shows GROUP_PAGE docs and a "再显示 N 个" row; the selected doc is always shown.
 */
export function DocTree({ tree, loading, error, onRetry, selected, filter, onFilter, onSelect }: Props) {
  const folded = useFoldedDocGroups();
  const [limits, setLimits] = useState<Record<string, number>>({});
  const spaces = useMemo(() => buildTree(tree, filter), [tree, filter]);
  const filtering = !!filter.trim();
  const scanning = !!tree?.scan.scanning;
  // Bring the selected doc into view once the tree has it (a deep link, ⌘K, 打开纪要); not on every poll.
  const asideRef = useRef<HTMLElement>(null);
  const loaded = !!tree;
  useEffect(() => {
    if (!loaded || !selected) return;
    asideRef.current?.querySelector<HTMLElement>('.drow.on')?.scrollIntoView?.({ block: 'center' });
  }, [loaded, selected]);
  return (
    <aside className="dtree" aria-label="页面树" ref={asideRef}>
      <label className="dfilter">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input value={filter} onChange={(e) => onFilter(e.target.value)} placeholder="筛选页面" aria-label="筛选页面" data-keep="filter" />
      </label>
      {scanning ? <div className="dmsg">正在收录文档…{tree?.total ? `（已收录 ${tree.total} 篇）` : ''}</div> : null}
      {tree?.scan.error ? <div className="dmsg bad">上次收录出错：{tree.scan.error}</div> : null}
      {error && !tree ? (
        <div className="dmsg bad" role="alert">
          读不到文档：{errorMessage(error, '没有读到')}{' '}
          <button type="button" className="linkbtn" onClick={onRetry}>
            重试
          </button>
        </div>
      ) : null}
      {loading && !tree ? (
        <div className="dskel" aria-label="正在加载">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <i key={i} />
          ))}
        </div>
      ) : null}
      {tree && !spaces.length ? (
        <div className="dmsg">
          {filtering ? `没有标题或路径含「${filter.trim()}」的文档` : scanning ? '还没有找到文档，收录完会出现在这里' : '还没有收录到文档。可以在 设置 → 文档目录 里加目录。'}
        </div>
      ) : null}
      {spaces.map((sp) => (
        <section className="dspace" key={sp.key || '_'} aria-label={sp.name}>
          <div className="dsh">
            <span className="sq" style={{ background: sp.color }} aria-hidden="true" />
            <span className="sn">{sp.name}</span>
          </div>
          {sp.groups.map((g) => {
            const open = filtering || !folded.has(g.key);
            const { shown, hidden } = visibleDocs(g.docs, limits[g.key] ?? GROUP_PAGE, selected);
            return (
              <div className="dgroup" key={g.key}>
                <button type="button" className="dgh" aria-expanded={open} onClick={() => !filtering && toggleDocGroup(g.key)} title={filtering ? '筛选时全部展开' : open ? '收起' : '展开'}>
                  <span className="car" aria-hidden="true">
                    {open ? '▾' : '▸'}
                  </span>
                  <span className="sq" style={{ background: g.color }} aria-hidden="true" />
                  <span className="gn">{g.title}</span>
                </button>
                {open
                  ? shown.map((d) => (
                      <a
                        key={d.id}
                        className={cx('drow', d.id === selected && 'on')}
                        href={docHref(d.id)}
                        aria-current={d.id === selected ? 'page' : undefined}
                        title={d.title}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                          e.preventDefault();
                          onSelect(d.id);
                        }}
                      >
                        <TypeChip types={tree?.types} type={d.type} label={d.type_label} />
                        <span className="tt">{d.title}</span>
                      </a>
                    ))
                  : null}
                {open && hidden ? (
                  <button type="button" className="dmore" onClick={() => setLimits((m) => ({ ...m, [g.key]: shown.length + GROUP_MORE }))}>
                    再显示 {Math.min(hidden, GROUP_MORE)} 个{hidden > GROUP_MORE ? `（还有 ${hidden} 个）` : ''}
                  </button>
                ) : null}
              </div>
            );
          })}
        </section>
      ))}
    </aside>
  );
}
