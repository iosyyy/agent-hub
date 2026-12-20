'use client';

import type { ReactNode } from 'react';

import { useSkin } from '../lib/skin';

/** board-v2: the native `title` tooltip (as the draft); material3: an M3 plain tooltip on hover / focus. */
export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  const skin = useSkin();
  if (skin === 'material3') {
    return (
      <span className="m3-tip" data-tip={text}>
        {children}
      </span>
    );
  }
  return <span title={text}>{children}</span>;
}
