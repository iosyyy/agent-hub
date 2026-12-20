import { act, render } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { useDomEvent } from './events';

// A component whose element only appears after a later render (as M3 parts do once the skin flips after hydration).
function Late({ on, show }: { on: (e: Event) => void; show: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useDomEvent(ref, 'change', on);
  return show ? <section ref={ref} data-testid="el" /> : <div />;
}

describe('useDomEvent', () => {
  it('binds to an element that mounts after the first render', () => {
    const on = vi.fn();
    const r = render(<Late on={on} show={false} />);
    r.rerender(<Late on={on} show />);
    act(() => {
      r.getByTestId('el').dispatchEvent(new Event('change'));
    });
    expect(on).toHaveBeenCalledTimes(1);
  });

  it('moves to a new element and leaves the old one', () => {
    const on = vi.fn();
    function Swap() {
      const ref = useRef<HTMLElement>(null);
      const [k, setK] = useState(0);
      useDomEvent(ref, 'change', on);
      return (
        <>
          <section key={k} ref={ref} data-testid="el" />
          <button type="button" onClick={() => setK(1)}>
            swap
          </button>
        </>
      );
    }
    const r = render(<Swap />);
    const old = r.getByTestId('el');
    act(() => r.getByText('swap').click());
    const now = r.getByTestId('el');
    act(() => {
      old.dispatchEvent(new Event('change'));
      now.dispatchEvent(new Event('change'));
    });
    expect(on.mock.calls.map(([e]) => (e as Event).target)).toEqual([now]);
  });

  it('stops listening on unmount', () => {
    const on = vi.fn();
    const r = render(<Late on={on} show />);
    const el = r.getByTestId('el');
    r.unmount();
    el.dispatchEvent(new Event('change'));
    expect(on).not.toHaveBeenCalled();
  });
});
