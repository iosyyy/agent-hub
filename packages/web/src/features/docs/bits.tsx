'use client';

import type { DocTypeInfo } from '@shared/types';

import { typeStyle } from '@/lib/docs';

/** D1's type chip: the type's own background / text colour (docs/design-d1.md). */
export function TypeChip({
  types,
  type,
  label,
}: {
  types: DocTypeInfo[] | undefined;
  type: string;
  label?: string;
}) {
  const tv = typeStyle(types, type, label);
  return (
    <span className="dchip" style={{ background: tv.bg, color: tv.fg }}>
      {tv.label}
    </span>
  );
}

export function DocIcon({ kind }: { kind: 'page' | 'blog' }) {
  return kind === 'page' ? (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M7 3h7l5 5v13H7z" />
      <path d="M14 3v5h5" />
    </svg>
  ) : (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M4 5h16M4 10h16M4 15h10M4 20h7" />
    </svg>
  );
}
