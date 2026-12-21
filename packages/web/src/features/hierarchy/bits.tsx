'use client';

import type { Category, Column } from '@shared/types';
import type { ReactNode } from 'react';

import { t } from '@/i18n';
import { catLabel, catLong, themeColor } from '@/lib/hierarchy';

/** One glyph per category, drawn in the 24-unit box over a rounded square (like the side / type icons). */
const GLYPH: Record<Category, ReactNode> = {
  // a flag (product: what to build)
  pm: (
    <path
      d="M8.6 17V7.4M8.6 7.9h6.9l-1.6 2.6 1.6 2.6H8.6"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  // a pen nib
  design: (
    <path
      d="M12 7l4 4.2-2 5.3h-4l-2-5.3zM12 7v4.6M10.4 16.5h3.2"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
    />
  ),
  // bars
  data: (
    <path
      d="M8.5 16.5v-3M12 16.5v-8M15.5 16.5v-5.5"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="2"
      strokeLinecap="round"
    />
  ),
  // a server stack
  backend: (
    <path
      d="M7.5 7.5h9v3.5h-9zM7.5 13h9v3.5h-9zM9.6 9.25h.01M9.6 14.75h.01"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  // a browser window
  frontend: (
    <path
      d="M7 8h10v8H7zM7 10.5h10"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="1.8"
      strokeLinejoin="round"
    />
  ),
  // a flask
  qa: (
    <path
      d="M10 7.2h4M10.8 7.2v3.6L8 16.4h8l-2.8-5.6V7.2"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  // a ship-it arrow over a base line
  ops: (
    <path
      d="M12 15V8M9 11l3-3 3 3M8 16.6h8"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  // a page with lines
  docs: (
    <path
      d="M8.6 7h4.8l2 2v8H8.6zM10.4 12h3.2M10.4 14.5h3.2"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="1.6"
      strokeLinejoin="round"
      strokeLinecap="round"
    />
  ),
  // a magnifier
  research: (
    <path
      d="M14.2 14.2 16.6 16.6M11.2 14.4a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
  ),
  // a bug
  bug: (
    <path
      d="M12 9.6a2.6 3.2 0 1 0 0.01 0zM10.6 8.4l-1.2-1.2M13.4 8.4l1.2-1.2M9.4 12.6H7.6M16.4 12.6h-1.8M9.6 15.2l-1.4 1.2M14.4 15.2l1.4 1.2"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  ),
  // two arrows turning
  refactor: (
    <path
      d="M8 10.5h7.5l-2-2M16 13.5H8.5l2 2"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  // a shield
  security: (
    <path
      d="M12 6.8l4.2 1.6v3.2c0 2.6-1.8 4.3-4.2 5.6-2.4-1.3-4.2-3-4.2-5.6V8.4z"
      fill="var(--bg)"
    />
  ),
  // three dots
  misc: (
    <path
      d="M8.4 12h.01M12 12h.01M15.6 12h.01"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="2.6"
      strokeLinecap="round"
    />
  ),
};

/** The card's left icon (design H1): a 16 px rounded square in the category colour with its glyph. Both skins. */
export function CategoryIcon({ cat, title }: { cat: Category; title?: string }) {
  const label = title ?? catLong(cat);
  return (
    <svg
      className="ty catic"
      data-cat={cat}
      width="16"
      height="16"
      viewBox="0 0 24 24"
      role="img"
      aria-label={label}
    >
      <title>{label}</title>
      <rect x="3" y="3" width="18" height="18" rx="4" className="catbg" />
      {GLYPH[cat] ?? GLYPH.misc}
    </svg>
  );
}

/** The Type chip of the requirement page's table (artboard: min-width 34 px, 11 px bold, 4 px radius). */
export function CategoryChip({
  cat,
  onClick,
  title,
}: {
  cat: Category;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  title?: string;
}) {
  if (onClick)
    return (
      <button
        type="button"
        className="catchip"
        data-cat={cat}
        onClick={onClick}
        title={title ?? t('Type: {v0} (click to change)', { v0: catLong(cat) })}
        aria-haspopup="dialog"
      >
        {catLabel(cat)}
      </button>
    );
  return (
    <span className="catchip" data-cat={cat} title={title ?? catLong(cat)}>
      {catLabel(cat)}
    </span>
  );
}

const ST_LABEL: Record<Column, string> = {
  get todo() {
    return t('To do');
  },
  get attention() {
    return t('Needs you');
  },
  get running() {
    return t('In progress');
  },
  get review() {
    return t('In review');
  },
  get done() {
    return t('Complete');
  },
};
/** The Status chip (artboard: Done green, In progress blue, To do grey; Needs you yellow, In review purple). */
export function StatusChip({
  col,
  onClick,
}: {
  col: Column;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  if (onClick)
    return (
      <button
        type="button"
        className="stchip"
        data-col={col}
        onClick={onClick}
        title={t('Change status')}
        aria-haspopup="dialog"
      >
        {ST_LABEL[col]}
      </button>
    );
  return (
    <span className="stchip" data-col={col}>
      {ST_LABEL[col]}
    </span>
  );
}

/** The theme as a small label before a requirement title (sidebar cards, board lanes). */
export function ThemeLabel({ theme }: { theme: string | null | undefined }) {
  if (!theme) return null;
  return (
    <span className="themelbl" title={t('Theme: {theme}', { theme })}>
      <i style={{ background: themeColor(theme) }} />
      {theme}
    </span>
  );
}
