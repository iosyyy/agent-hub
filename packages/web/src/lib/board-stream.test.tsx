import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { boardPushed, useBoardStream } from './board-stream';

class FakeSource {
  static all: FakeSource[] = [];
  readyState = 1;
  onerror: (() => void) | null = null;
  private on: (() => void)[] = [];
  constructor(public url: string) {
    FakeSource.all.push(this);
  }
  addEventListener(_: string, f: () => void) {
    this.on.push(f);
  }
  say() {
    this.on.forEach((f) => f());
  }
  close() {
    this.readyState = 2;
  }
}

const hide = (v: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: v });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('board stream', () => {
  const qc = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const asked = vi.spyOn(qc, 'invalidateQueries');
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeSource);
    FakeSource.all = [];
    asked.mockClear();
  });
  afterEach(() => {
    hide(false);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('fetches the board on each change, and polls again while the stream is down', () => {
    const { unmount } = renderHook(() => useBoardStream(true), { wrapper });
    expect(boardPushed()).toBe(false);
    act(() => FakeSource.all[0]!.say());
    expect(boardPushed()).toBe(true);
    expect(asked).toHaveBeenCalledTimes(1);
    // the server refuses: back to polling at once, a new try after 15 s
    FakeSource.all[0]!.readyState = 2;
    act(() => FakeSource.all[0]!.onerror!());
    expect(boardPushed()).toBe(false);
    expect(asked).toHaveBeenCalledTimes(2);
    act(() => void vi.advanceTimersByTime(15_000));
    expect(FakeSource.all).toHaveLength(2);
    unmount();
    expect(FakeSource.all[1]!.readyState).toBe(2);
  });

  it('holds no connection while the tab is hidden or the page shows sample data', () => {
    renderHook(() => useBoardStream(false), { wrapper });
    expect(FakeSource.all).toHaveLength(0);
    renderHook(() => useBoardStream(true), { wrapper });
    act(() => hide(true));
    expect(FakeSource.all[0]!.readyState).toBe(2);
    act(() => hide(false));
    expect(FakeSource.all).toHaveLength(2);
  });
});
