'use client';

import type { DocAuthor, DocTypeInfo } from '@shared/types';

import { AgentLogo, hasAgentLogo } from '@/components/AgentLogo';
import { agentMark } from '@/lib/board';
import { typeStyle } from '@/lib/docs';

/** D1's type chip: the type's own background / text colour (docs/design-d1.md). */
export function TypeChip({ types, type, label }: { types: DocTypeInfo[] | undefined; type: string; label?: string }) {
  const t = typeStyle(types, type, label);
  return (
    <span className="dchip" style={{ background: t.bg, color: t.fg }}>
      {t.label}
    </span>
  );
}

/** The author as the cards draw the agent: its vendor logo (Claude / OpenAI), else its two-letter mark; "你" for a
 *  file no agent wrote. */
export function DocAvatar({ author }: { author: Pick<DocAuthor, 'name' | 'model'> | undefined }) {
  const m = agentMark(author?.model || (author?.name && author.name !== '你' ? author.name : ''));
  const label = author?.model || author?.name || '你';
  if (!m)
    return (
      <span className="dav you" title="你写的（没有 agent 写过这个文件）" aria-label="你">
        你
      </span>
    );
  if (hasAgentLogo(m.vendor))
    return (
      <span className="dav logo" title={label} aria-label={label} data-vendor={m.vendor}>
        <AgentLogo vendor={m.vendor} size={20} />
      </span>
    );
  return (
    <span className="dav" style={{ background: m.color }} title={label} aria-label={label}>
      {m.mark}
    </span>
  );
}

export function DocIcon({ kind }: { kind: 'page' | 'blog' }) {
  return kind === 'page' ? (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M7 3h7l5 5v13H7z" />
      <path d="M14 3v5h5" />
    </svg>
  ) : (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M4 5h16M4 10h16M4 15h10M4 20h7" />
    </svg>
  );
}
