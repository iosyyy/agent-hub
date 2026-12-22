'use client';

import { Button, Dialog, useSkin } from '@agent-hub/ui';

import { t } from '@/i18n';

import { sizeText } from '../workspace-tabs/workspace';
import type { CleanupReply, WorktreeRow } from './types';
import { makerLabel, rowSize, skipReason, unpushedText } from './worktrees';

function Items({ title, rows, maker }: { title: string; rows: WorktreeRow[]; maker?: boolean }) {
  if (!rows.length) return null;
  return (
    <section className="wt-sec" aria-label={title}>
      <h3>
        {title} <span>{rows.length}</span>
      </h3>
      {rows.map((w) => (
        <div className="wt-it" key={w.path}>
          <span className="mono" title={w.path}>
            {w.short}
          </span>
          {maker ? <span className="wt-who">{makerLabel(w.maker)}</span> : null}
          <b>{rowSize(w)}</b>
          {w.unpushed ? <span className="wt-kept">{unpushedText(w)}</span> : null}
          {w.local === null ? (
            <span className="wt-local">{t('Could not check for ignored files')}</span>
          ) : w.local?.length ? (
            <span className="wt-local" title={w.local.join('\n')}>
              {t('Also deletes ignored files: {names}', { names: w.local.join(', ') })}
              {(w.local_count ?? 0) > w.local.length
                ? ` ${t('{n} more', { n: (w.local_count ?? 0) - w.local.length })}`
                : ''}
            </span>
          ) : null}
        </div>
      ))}
    </section>
  );
}

/**
 * The dry run of a clean-up: what would be removed (the hub's own and other tools' under separate headings), how
 * much that frees, and what is skipped and why. Nothing is removed until the confirm button.
 */
export function CleanupDialog({
  dry,
  busy,
  progress,
  onClose,
  onConfirm,
}: {
  dry: CleanupReply | null;
  busy: boolean;
  progress: { done: number; of: number } | null;
  onClose: () => void;
  onConfirm: (paths: string[]) => void;
}) {
  const m3 = useSkin() === 'material3';
  // rows that take ignored files with them come first: they are the ones to read
  const all = dry?.would_remove ?? [];
  const risky = all.filter((w) => w.local === null || w.local?.length);
  const go = [...risky, ...all.filter((w) => !risky.includes(w))];
  const skipped = dry?.skipped ?? [];
  return (
    <Dialog
      open={!!dry}
      onClose={onClose}
      title={t('Clean up worktrees')}
      className="wt-dlg"
      actions={
        <>
          <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button
            variant="danger"
            onClick={() => onConfirm(go.map((w) => w.path))}
            disabled={busy || !go.length}
          >
            {progress
              ? t('Cleaning up… {done}/{of}', progress)
              : t('Clean up {n}', { n: go.length })}
          </Button>
        </>
      }
    >
      <div className="hint wt-dry">
        {go.length
          ? t('Dry run: removes {n}, frees {size}. Branches stay', {
              n: go.length,
              size: sizeText(dry?.freed_kb ?? 0),
            })
          : t('Dry run: nothing can be removed')}
        {risky.length ? (
          <b className="wt-risk">
            {t('{n} of them hold ignored files that go too', { n: risky.length })}
          </b>
        ) : null}
      </div>
      <div className="wt-secs">
        <Items title={t('Made by Agent Hub')} rows={go.filter((w) => w.maker === 'hub')} />
        <Items title={t('Made by other tools')} rows={go.filter((w) => w.maker !== 'hub')} maker />
        {skipped.length ? (
          <section className="wt-sec" aria-label={t('Skipped')}>
            <h3>
              {t('Skipped')} <span>{skipped.length}</span>
            </h3>
            {skipped.map((w) => (
              <div className="wt-it skip" key={w.path}>
                <span className="mono" title={w.path}>
                  {w.short}
                </span>
                <span className="wt-why">{skipReason(w)}</span>
              </div>
            ))}
          </section>
        ) : null}
      </div>
    </Dialog>
  );
}
