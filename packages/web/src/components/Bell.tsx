'use client';

import '@/features/notifications/bell.css';

import { useSkin } from '@agent-hub/ui';
import type { Board, BoardEvent } from '@shared/types';
import { useRouter } from 'next/navigation';

import { t } from '@/i18n';
import { ago, taskId } from '@/lib/board';
import {
  groupIds,
  type NoticeKind,
  type NoticeRow,
  notices,
  rowIds,
} from '@/lib/notifications';
import { titleText } from '@/views/bits';

const TONE: Record<NoticeKind, [string, string]> = {
  // what the event is -> [board-v2 colour, material3 colour]
  needs: ['var(--yellow)', 'var(--md-sys-color-warning)'],
  ci: ['var(--red)', 'var(--md-sys-color-error)'],
  run: ['var(--green)', 'var(--md-sys-color-primary)'],
  other: ['var(--line2)', 'var(--md-sys-color-outline)'],
};

/**
 * The notification popover, grouped by task ("KEY · title" with its events under it), then Other. Only three kinds
 * count as unread (lib/notifications.ts). Read marks are kept by the server (POST /api/v2/events/seen) through
 * `onRead`: opening a row or a task marks it, "Mark all as read" marks everything listed.
 */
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
  const { groups, other, unread } = notices(board, isUnread);
  const all = (board?.events ?? []).map((e) => e.id);
  const anyUnread = unread > 0 || (board?.events ?? []).some(isUnread);
  const now = board?.now ?? 0;
  const col = (r: NoticeRow) =>
    (r.e.kind === 'run_failed' ? TONE.ci : TONE[r.kind])[skin === 'material3' ? 1 : 0];
  const go = (ids: number[], iid: string | undefined) => {
    onRead(ids);
    onClose();
    if (iid) router.push(`/?issue=${encodeURIComponent(iid)}`);
  };
  const row = (r: NoticeRow, withTask: boolean) => {
    const i = r.issue;
    const where = withTask && i ? [taskId(i), titleText(i.title)] : [];
    return (
      <button
        key={r.e.id}
        type="button"
        className={r.unread ? 'ev unread' : 'ev'}
        data-kind={r.kind}
        onClick={() => go(rowIds(r), i?.id)}
      >
        <span className="dot" style={{ background: col(r), marginTop: 6 }} />
        <div>
          {r.text}
          <div className="m">
            {[...where.filter(Boolean), ago(r.e.ts, now)].join(' · ')}
            {r.folded.length ? t(' · {n} earlier', { n: r.folded.length }) : ''}
          </div>
        </div>
      </button>
    );
  };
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
        <button
          className="link linkbtn"
          type="button"
          disabled={!anyUnread}
          onClick={() => onRead(all)}
        >
          {t('Mark all as read')}
        </button>
      </div>
      <div className="bell-list">
        {groups.map((g) => {
          const title = titleText(g.issue.title);
          return (
            <section
              className="evg"
              key={g.issue.id}
              aria-label={g.id ? `${g.id} · ${title}` : title}
              data-task={g.issue.id}
            >
              <button
                type="button"
                className="evh"
                title={t('Open task and mark as read')}
                onClick={() => go(groupIds(g), g.issue.id)}
              >
                {g.id ? <span className="evk">{g.id}</span> : null}
                <span className="evt">{title}</span>
                {g.unread ? (
                  <span className="evn" aria-label={t('{n} unread', { n: g.unread })}>
                    {g.unread}
                  </span>
                ) : null}
              </button>
              {g.rows.map((r) => row(r, false))}
            </section>
          );
        })}
        {other.length ? (
          <section className="evg other" aria-label={t('Other')}>
            <div className="evo">{t('Other')}</div>
            {other.map((r) => row(r, true))}
          </section>
        ) : null}
        {!groups.length && !other.length ? <div className="ev">{t('No notifications')}</div> : null}
      </div>
      <div className="hint" style={{ margin: '10px 14px' }}>
        {t('Notifications and sound: ')}
        <b>{t('Off')}</b>
      </div>
    </div>
  );
}
