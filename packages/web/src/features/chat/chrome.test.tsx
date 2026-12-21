import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it } from 'vitest';

import { atBottomOf, FullscreenButton, JumpToLatest, useChatFullscreen, useStickToBottom } from './chrome';

function List({ n }: { n: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const { atBottom, toBottom } = useStickToBottom(ref, [n]);
  const fs = useChatFullscreen();
  return (
    <aside className={fs.full ? 'chat chat-full' : 'chat'} data-testid="chat">
      <FullscreenButton full={fs.full} onToggle={fs.toggle} />
      <div className="msgs" ref={ref} data-testid="msgs">
        {Array.from({ length: n }, (_, i) => (
          <p key={i}>m{i}</p>
        ))}
        <JumpToLatest show={!atBottom} onClick={toBottom} />
      </div>
    </aside>
  );
}

/** jsdom has no layout: give the list a fixed size and a scroll position. */
function metrics(el: HTMLElement, scrollHeight: number, clientHeight: number) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight });
}

describe('chat chrome', () => {
  it('atBottomOf allows a small gap', () => {
    expect(atBottomOf({ scrollHeight: 1000, scrollTop: 560, clientHeight: 400 })).toBe(true);
    expect(atBottomOf({ scrollHeight: 1000, scrollTop: 100, clientHeight: 400 })).toBe(false);
  });

  it('shows ↓ Latest after scrolling up, follows new messages only at the bottom, and jumps back', () => {
    const { rerender } = render(<List n={3} />);
    const msgs = screen.getByTestId('msgs');
    metrics(msgs, 1000, 400);
    expect(screen.queryByRole('button', { name: /Latest/ })).toBeNull();
    act(() => {
      msgs.scrollTop = 100;
      fireEvent.scroll(msgs);
    });
    const jump = screen.getByRole('button', { name: /Latest/ });
    rerender(<List n={4} />); // a new message while scrolled up: the position stays
    expect(msgs.scrollTop).toBe(100);
    fireEvent.click(jump);
    expect(msgs.scrollTop).toBe(1000);
    expect(screen.queryByRole('button', { name: /Latest/ })).toBeNull();
    rerender(<List n={5} />); // back at the bottom: new messages are followed
    expect(msgs.scrollTop).toBe(1000);
  });

  it('full screen toggles with the header button and leaves with Esc, keeping the same list', () => {
    const { container } = render(<List n={2} />);
    const fsButton = () => container.querySelector('[aria-label="Full screen"], [aria-label="Exit full screen (Esc)"]')!;
    const chat = screen.getByTestId('chat');
    const before = screen.getByTestId('msgs');
    fireEvent.click(fsButton());
    expect(chat).toHaveClass('chat-full');
    expect(document.documentElement).toHaveClass('chat-full-open');
    expect(screen.getByTestId('msgs')).toBe(before);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(chat).not.toHaveClass('chat-full');
    fireEvent.click(fsButton());
    expect(fsButton()).toHaveAttribute('aria-label', 'Exit full screen (Esc)');
    fireEvent.click(fsButton());
    expect(chat).not.toHaveClass('chat-full');
  });
});
