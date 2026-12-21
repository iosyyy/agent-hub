// What every chat view shares around its message list: follow new messages only while the reader is at the bottom,
// a floating "↓ Latest" button once they scrolled up, and a full-viewport mode (the same element, so the
// conversation, the scroll position and the composer stay as they are).
import './chat-extras.css';

import { IconButton } from '@agent-hub/ui';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { t } from '@/i18n';

const NEAR = 48; // px from the bottom that still counts as "at the bottom"

export const atBottomOf = (el: { scrollHeight: number; scrollTop: number; clientHeight: number }) =>
  el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR;

/**
 * Keeps the list pinned to the newest message while the reader is at the bottom; once they scroll up it stays put
 * and `atBottom` turns false. `deps` change when messages arrive or grow.
 */
export function useStickToBottom(ref: RefObject<HTMLElement | null>, deps: unknown[]) {
  const [atBottom, setAtBottom] = useState(true);
  const stick = useRef(true);
  // While "↓ Latest" scrolls smoothly, the scroll events on the way down are not the reader scrolling up: ignore them
  // until the list reaches the bottom (or a short timeout), so messages arriving meanwhile still pull it down.
  const jumping = useRef(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = () => {
      const b = atBottomOf(el);
      if (jumping.current && !b && Date.now() < jumping.current) return;
      jumping.current = 0;
      stick.current = b;
      setAtBottom(b);
    };
    el.addEventListener('scroll', on, { passive: true });
    return () => el.removeEventListener('scroll', on);
  }, [ref]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps are the message list's size
  }, deps);
  const toBottom = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    stick.current = true;
    setAtBottom(true);
    jumping.current = Date.now() + 1000;
    el.scrollTo?.({ top: el.scrollHeight, behavior: 'smooth' });
    if (!el.scrollTo) el.scrollTop = el.scrollHeight;
  }, [ref]);
  return { atBottom, toBottom };
}

export function JumpToLatest({ show, onClick }: { show: boolean; onClick: () => void }) {
  if (!show) return null;
  return (
    <button type="button" className="chat-jump" onClick={onClick}>
      ↓ {t('Latest')}
    </button>
  );
}

/** Full-viewport chat: toggled by the header button, left with Esc or the same button. */
export function useChatFullscreen() {
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.stopPropagation();
      setFull(false);
    };
    window.addEventListener('keydown', on);
    document.documentElement.classList.add('chat-full-open');
    return () => {
      window.removeEventListener('keydown', on);
      document.documentElement.classList.remove('chat-full-open');
    };
  }, [full]);
  return { full, toggle: () => setFull((x) => !x) };
}

export function FullscreenButton({ full, onToggle }: { full: boolean; onToggle: () => void }) {
  return (
    <IconButton
      icon={full ? 'close_fullscreen' : 'open_in_full'}
      glyph={full ? '⤡' : '⤢'}
      label={full ? t('Exit full screen (Esc)') : t('Full screen')}
      onClick={onToggle}
      className="chat-fs"
    />
  );
}
