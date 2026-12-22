'use client';

import { Button, Dialog, useSkin } from '@agent-hub/ui';

import { t } from '@/i18n';

import { sizeText } from '../workspace-tabs/workspace';
import type { CleanupReply, WorktreeRow } from './types';
import { makerLabel, rowSize, skipReason } from './worktrees';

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
  onClose,
  onConfirm,
}: {
  dry: CleanupReply | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (paths: string[]) => void;
}) {
  const m3 = useSkin() === 'material3';
  const go = dry?.would_remove ?? [];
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
            {t('Clean up {n}', { n: go.length })}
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
