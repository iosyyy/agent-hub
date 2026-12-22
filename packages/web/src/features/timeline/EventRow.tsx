'use client';

import './timeline.css';

import { cx } from '@agent-hub/ui';

import { t } from '@/i18n';

import type { EventLine } from './rows';

/** One event (design U1): the time, a dot, the kind in its colour, the text (the task ID first), × N for repeats, and a
 *  grey second line when there is more to say. A state change has the big dot and bold text. It holds no page state:
 *  `href` / `onOpen` say what a click does. */
export function EventRow({
  line,
  href,
  onOpen,
}: {
  line: EventLine;
  href?: string;
  /** A plain click; without it (and with a modifier key) the link's own address opens. */
  onOpen?: (issueId: string) => void;
}) {
  return (
    <div className={cx('tmrow', line.big && 'big')} role="listitem" data-kind={line.kind} data-tone={line.tone}>
      <span className="tmt">{line.time}</span>
      <i className="tmdot" aria-hidden="true" />
      <div className="tmb">
        <div className="tml">
          <span className="tmk">{line.word}</span>
          {!line.text ? null : href ? (
            <a
              className="tms"
              href={href}
              title={line.text}
              onClick={(e) => {
                if (!onOpen || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                onOpen(line.issueId);
              }}
            >
              {line.text}
            </a>
          ) : (
            <span className="tms" title={line.text}>
              {line.text}
            </span>
          )}
          {line.count > 1 ? (
            <span className="tmn" title={t('{count} times in a row', { count: line.count })}>
              × {line.count}
            </span>
          ) : null}
        </div>
        {line.detail ? (
          <div className="tmd" title={line.detail}>
            {line.detail}
          </div>
        ) : null}
      </div>
    </div>
  );
}
