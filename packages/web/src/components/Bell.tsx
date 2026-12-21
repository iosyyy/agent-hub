'use client';

import { Button, useSkin, useTheme } from '@agent-hub/ui';
import type { Board, BoardEvent } from '@shared/types';
import { useRouter } from 'next/navigation';

import { foldChurn } from '@/features/timeline/Timeline';
import { t } from '@/i18n';
import { themeLabel } from '@/i18n/labels';
import { ago, keyOfRef } from '@/lib/board';
import { useUrlState } from '@/lib/url-state';

const TONE: Record<string, [string, string]> = {
  // event kind -> [board-v2 colour, material3 colour]
  attention: ['var(--yellow)', 'var(--md-sys-color-warning)'],
  needs_attention: ['var(--yellow)', 'var(--md-sys-color-warning)'],
  ci_red: ['var(--red)', 'var(--md-sys-color-error)'],
  run_failed: ['var(--red)', 'var(--md-sys-color-error)'],
  major: ['var(--green)', 'var(--md-sys-color-primary)'],
  run_done: ['var(--green)', 'var(--md-sys-color-primary)'],
};

/** The draft's notification popover (screen 7). Read marks stay in this browser until the write API lands. */
export function Bell({
  board,
  open,
  isUnread,
  onRead,
  onClose,
}: {
  board: Board | undefined;
  open: boolean;
  isUnread: (e: BoardEvent) => boolean;
  onRead: (ids: number[]) => void;
  onClose: () => void;
}) {
  const skin = useSkin();
  const router = useRouter();
  const { theme, cycle } = useTheme();
  const setSkinPreview = useUrlState((s) => s.setSkinPreview);
  const evs = (board?.events ?? []).slice().sort((a, b) => b.ts - a.ts || b.id - a.id);
  const rows = foldChurn(evs);
  const now = board?.now ?? 0;
  const col = (e: BoardEvent) =>
    (TONE[e.kind] ?? ['var(--blue)', 'var(--md-sys-color-tertiary)'])[skin === 'material3' ? 1 : 0];
  return (
    <div
      className={open ? 'bell on' : 'bell'}
      id="ov-bell"
      role="dialog"
      aria-label={t('Notifications')}
      hidden={!open}
    >
      <div className="h">
        {t('Notifications')}
        <button className="link linkbtn" type="button" onClick={() => onRead(evs.map((e) => e.id))}>
          {t('Mark all as read')}
        </button>
      </div>
      <div className="bell-list">
        {rows.length ? (
          rows.map(({ e, folded }) => {
            const key = keyOfRef(board, e.ref);
            const iid = e.ref.startsWith('issue:') ? e.ref.slice(6) : '';
            const unread = isUnread(e) || folded.some(isUnread);
            return (
              <button
                key={e.id}
                type="button"
                className={unread ? 'ev unread' : 'ev'}
                onClick={() => {
                  onRead([e.id, ...folded.map((x) => x.id)]);
                  onClose();
                  if (iid) router.push(`/?issue=${encodeURIComponent(iid)}`);
                }}
              >
                <span className="dot" style={{ background: col(e), marginTop: 6 }} />
                <div>
                  {e.text}
                  <div className="m">
                    {key ? `${key} · ` : ''}
                    {ago(e.ts, now)}
                    {folded.length ? t(' · {n} earlier', { n: folded.length }) : ''}
                  </div>
                </div>
              </button>
            );
          })
        ) : (
          <div className="ev">{t('No notifications')}</div>
        )}
      </div>
      {/* narrow screens hide the top bar's theme / skin buttons (as phase 1); they live here instead */}
      <div className="bell-tools">
        <Button onClick={cycle}>
          {t('Theme: ')}
          {themeLabel(theme)}
        </Button>
        <Button onClick={() => setSkinPreview(skin === 'material3' ? 'board-v2' : 'material3')}>
          {t('Skin: ')}
          {skin === 'material3' ? 'Material 3' : 'board-v2'}
        </Button>
      </div>
      <div className="hint" style={{ margin: '10px 14px' }}>
        {t('Browser notifications and sound: ')}
        <b>{t('not on yet')}</b>
        {t(' (this switch is added only after you agree).')}
      </div>
    </div>
  );
}
