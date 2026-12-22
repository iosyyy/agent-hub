'use client';

import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useRef } from 'react';

import { useDomEvent } from '../lib/events';
import { useSkin } from '../lib/skin';

export type DialogProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
  /** Replaces the title line (a breadcrumb, a close button); `title` stays the dialog's accessible name. */
  header?: ReactNode;
};

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const visible = (el: HTMLElement) => !el.hidden && el.getAttribute('aria-hidden') !== 'true';

/**
 * Makes everything outside `box` inert (siblings at every level up to <body>), except live regions such as the
 * toasts. Returns the undo.
 */
function inertOutside(box: HTMLElement): () => void {
  const marked: HTMLElement[] = [];
  for (let el: HTMLElement | null = box; el && el !== document.body; el = el.parentElement) {
    for (const sib of Array.from(el.parentElement?.children ?? [])) {
      const h = sib as HTMLElement;
      if (h === el || h.hasAttribute('inert') || h.matches('script, [aria-live], [role="status"], .toasts')) continue;
      h.setAttribute('inert', '');
      marked.push(h);
    }
  }
  return () => marked.forEach((h) => h.removeAttribute('inert'));
}

/**
 * board-v2: `.ov.on > .dlg` (the draft's overlay) as a real modal: the first field gets focus, Tab stays inside, the
 * page behind is inert, Esc closes it without reaching the page's own shortcuts, focus returns to where it was.
 * material3: md-dialog (a native modal <dialog>) with headline / content / actions slots.
 */
export function Dialog({ open, onClose, title, children, actions, className, header }: DialogProps) {
  const skin = useSkin();
  const mdRef = useRef<HTMLElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useDomEvent(mdRef, 'close', () => onClose());
  useEffect(() => {
    const box = boxRef.current;
    if (!open || skin === 'material3' || !box) return;
    const back = document.activeElement as HTMLElement | null;
    const undo = inertOutside(box.parentElement ?? box);
    const first = box.querySelector<HTMLElement>('input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled])') ?? box.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box).focus();
    return () => {
      undo();
      if (back?.isConnected) back.focus();
    };
  }, [open, skin]);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // the page's Esc (close the issue panel) must not also fire
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !boxRef.current) return;
    const items = Array.from(boxRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(visible);
    if (!items.length) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  if (skin === 'material3') {
    return (
      <md-dialog ref={mdRef} class={className} open={open} aria-label={header ? title : undefined}>
        {header ? (
          <div slot="headline" className="dlghead">
            {header}
          </div>
        ) : (
          <span slot="headline">{title}</span>
        )}
        <div slot="content" className="dlgform">
          {children}
        </div>
        {actions ? <div slot="actions">{actions}</div> : null}
      </md-dialog>
    );
  }
  if (!open) return null;
  return (
    <div className="ov on" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={boxRef} className={className ? `dlg ${className}` : 'dlg'} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onKeyDown={onKeyDown}>
        {header ?? <h2>{title}</h2>}
        {children}
        {actions ? (
          <div className="btnrow" style={{ justifyContent: 'flex-end' }}>
            {actions}
          </div>
        ) : null}
      </div>
    </div>
  );
}
