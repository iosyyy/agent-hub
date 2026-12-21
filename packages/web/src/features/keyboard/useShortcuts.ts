'use client';

import { useEffect, useRef } from 'react';

import { isTypingTarget, KEY_IDLE, type KeyAction, resolveKey } from '@/lib/keyboard';

/** Feeds window keydown events through resolveKey and calls `onAction`. `modal()` says whether an overlay is open. */
export function useShortcuts(
  onAction: (a: KeyAction, e: KeyboardEvent) => void,
  modal: () => boolean,
) {
  const state = useRef(KEY_IDLE);
  const act = useRef(onAction);
  const isModal = useRef(modal);
  useEffect(() => {
    act.current = onAction;
    isModal.current = modal;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      const r = resolveKey(state.current, {
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        typing: isTypingTarget(e.target) || isTypingTarget(document.activeElement),
        modal: isModal.current() || !!document.querySelector('md-dialog[open], .ov.on, .pal.pop'),
        now: Date.now(),
      });
      state.current = r.state;
      if (r.action) act.current(r.action, e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** Cards on the board or rows in the list, in DOM order. */
export function focusables(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>('#main .card[data-issue], #main tr.lr[data-issue]'),
  ];
}
