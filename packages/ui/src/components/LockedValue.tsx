'use client';

import { useSkin } from '../lib/skin';
import { useUiText } from '../lib/text';
import { Icon } from './Icon';

export type LockedValueProps = { value: string; note?: string; title?: string };

/**
 * A setting shown read-only because it can only be changed in the config file (docs/api-v3.md § I, file-only
 * fields): `.lockv` with a lock, the value in mono and the reason on the right.
 */
export function LockedValue({ value, note, title }: LockedValueProps) {
  const text = useUiText();
  const m3 = useSkin() === 'material3';
  return (
    <div className="lockv" title={title}>
      {m3 ? <Icon name="lock" /> : <span aria-hidden="true">🔒</span>}
      <span className="mono">{value}</span>
      <span className="grow" />
      <span className="why">{note ?? text.lockedNote}</span>
    </div>
  );
}
