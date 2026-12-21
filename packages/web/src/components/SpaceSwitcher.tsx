'use client';

import { Menu, type MenuItem, useSkin } from '@agent-hub/ui';
import type { Board, Space } from '@shared/types';
import { useEffect, useRef, useState } from 'react';

import { t } from '@/i18n';
import { spaceByKey, spaceMark } from '@/lib/board';
import { useUrlState } from '@/lib/url-state';

/** A space's mark (24 px on the button, 18 px in the menu): its own logo when it has one, a four-square grid for All projects, a folder for Other, else two letters on its colour. */
function Mark({ space, small }: { space?: Space; small?: boolean }) {
  const cls = small ? 'spmk sm' : 'spmk';
  const px = small ? 18 : 24;
  if (space?.logo)
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        className={`${cls} img`}
        src={`/api/v2/spaces/${encodeURIComponent(space.key)}/logo`}
        alt=""
        width={px}
        height={px}
        aria-hidden="true"
      />
    );
  if (!space || space.key === 'MISC')
    return (
      <svg className={`${cls} svg`} viewBox="0 0 24 24" width={px} height={px} aria-hidden="true">
        <rect width="24" height="24" rx="6" fill="#5e6470" />
        {space ? (
          <path
            d="M6 8.5a1.5 1.5 0 0 1 1.5-1.5h3l1.5 1.5h4.5A1.5 1.5 0 0 1 18 10v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 15.5z"
            fill="#fff"
          />
        ) : (
          <g fill="#fff">
            <rect x="6" y="6" width="5" height="5" rx="1.2" />
            <rect x="13" y="6" width="5" height="5" rx="1.2" />
            <rect x="6" y="13" width="5" height="5" rx="1.2" />
            <rect x="13" y="13" width="5" height="5" rx="1.2" />
          </g>
        )}
      </svg>
    );
  return (
    <span className={cls} style={{ background: space.color }} aria-hidden="true">
      {spaceMark(space)}
    </span>
  );
}

/**
 * The project switcher (design P2, picked 2026-12-20; canvas SpaceSwitcher.dc.html): the sidebar's top button shows the
 * current space ("SH Shop ⇅"); its menu lists All projects and every space (colour square, name, waiting count in yellow
 * when > 0, issue count), the current one highlighted. The choice is the `space` filter in the URL, so the board,
 * list, PR, timeline, inbox and docs all follow it, and a view switch keeps it.
 */
export function SpaceSwitcher({ board }: { board: Board | undefined }) {
  const m3 = useSkin() === 'material3';
  const space = useUrlState((s) => s.space);
  const set = useUrlState((s) => s.setFilters);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  // board-v2's menu is a plain popover: a press outside or Esc closes it (md-menu does that itself)
  useEffect(() => {
    if (!open || m3) return;
    const down = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open, m3]);
  const spaces = board?.spaces ?? [];
  const cur = spaceByKey(board, space);
  const total = (board?.issues ?? []).filter((i) => !i.archived).length;
  const pick = (key: string) => {
    set({ space: key });
    setOpen(false);
  };
  const items: MenuItem[] = [
    {
      id: '',
      label: t('All projects'),
      lead: <Mark small />,
      trail: <span className="spn">{board ? total : ''}</span>,
      selected: !space,
      onSelect: () => pick(''),
    },
    ...spaces.map((x) => ({
      id: x.key,
      label: x.name,
      lead: <Mark space={x} small />,
      trail: (
        <>
          {x.waiting > 0 ? (
            <span className="spw" title={t('{waiting} waiting for you', { waiting: x.waiting })}>
              {x.waiting}
            </span>
          ) : null}
          <span className="spn">{x.issue_count}</span>
        </>
      ),
      selected: x.key === space,
      onSelect: () => pick(x.key),
    })),
  ];
  const name = cur?.name ?? (space || t('All projects'));
  return (
    <div className="spsw-wrap" ref={wrap}>
      <button
        type="button"
        id="spacebtn"
        className="spsw"
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('Project: {name} (click to switch)', { name })}
        onClick={() => setOpen((o) => !o)}
      >
        <Mark space={cur} />
        <span className="spname">{name}</span>
        <span className="car" aria-hidden="true">
          {m3 ? <span className="sym">unfold_more</span> : '⇅'}
        </span>
        {m3 ? <md-ripple /> : null}
      </button>
      <Menu
        open={open}
        anchorId="spacebtn"
        items={items}
        onClose={() => setOpen(false)}
        label={t('Switch project')}
        className="spmenu"
      />
    </div>
  );
}
