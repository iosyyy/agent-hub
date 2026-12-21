import type { ChatMessage } from '@shared/types';

import {
  ChatStream,
  fromHistory,
  initialView,
  reduce,
  reduceAll,
  type SourceLike,
  type StreamEvent,
} from './stream';

const ev = (event: string, data: Record<string, unknown> = {}, id?: number): StreamEvent => ({
  event,
  data,
  id,
});

describe('fromHistory', () => {
  const msgs: ChatMessage[] = [
    { role: 'user', text: 'Split store' },
    { role: 'assistant', text: 'Look at the callers first.' },
    { role: 'tool', text: 'Bash · rg -n store', name: 'Bash' },
    { role: 'tool_result', text: 'agent_hub/board.py:12' },
    { role: 'user', text: 'Go on' },
    { role: 'assistant', text: 'Half an answer' },
  ];

  it('turns transcript rows into items and attaches a tool result to its call', () => {
    const items = fromHistory(msgs, false);
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tool', 'user', 'assistant']);
    expect(items[2]).toMatchObject({
      kind: 'tool',
      name: 'Bash',
      input: 'rg -n store',
      result: 'agent_hub/board.py:12',
    });
  });

  it('matches results by tool_use_id when the transcript has ids', () => {
    const items = fromHistory(
      [
        { role: 'tool', text: 'Read · a', name: 'Read', id: 't1' } as ChatMessage,
        { role: 'tool', text: 'Read · b', name: 'Read', id: 't2' } as ChatMessage,
        { role: 'tool_result', text: 'B', tool_use_id: 't2' } as ChatMessage,
        { role: 'tool_result', text: 'A', tool_use_id: 't1', is_error: true } as ChatMessage,
      ],
      false,
    );
    expect(items).toMatchObject([
      { input: 'a', result: 'A', isError: true },
      { input: 'b', result: 'B' },
    ]);
  });

  it('while a turn runs, drops what follows the last user message (the stream replays the whole turn)', () => {
    expect(fromHistory(msgs, true).map((i) => i.kind)).toEqual([
      'user',
      'assistant',
      'tool',
      'user',
    ]);
  });
});

describe('reduce', () => {
  const live = () => initialView([], 'running', 0);

  it('coalesces deltas into one streaming assistant message, closed by a tool call', () => {
    let v = reduceAll(live(), [
      ev('delta', { text: 'Look at ' }, 1),
      ev('delta', { text: 'the callers first' }, 2),
    ]);
    expect(v.items).toEqual([{ kind: 'assistant', text: 'Look at the callers first', streaming: true }]);
    v = reduce(v, ev('tool', { id: 't1', name: 'Bash', input_summary: 'rg store' }, 3));
    v = reduce(
      v,
      ev('tool_result', { tool_use_id: 't1', summary: 'board.py:12', is_error: false }, 4),
    );
    v = reduce(v, ev('delta', { text: 'Done' }, 5));
    expect(v.items).toEqual([
      { kind: 'assistant', text: 'Look at the callers first', streaming: false },
      {
        kind: 'tool',
        id: 't1',
        name: 'Bash',
        input: 'rg store',
        result: 'board.py:12',
        isError: false,
      },
      { kind: 'assistant', text: 'Done', streaming: true },
    ]);
  });

  it('a result ends the turn with its cost; state carries the running total', () => {
    let v = reduceAll(live(), [
      ev('delta', { text: 'x' }, 1),
      ev(
        'result',
        { cost_usd: 0.0123, total_cost_usd: 0.42, duration: 1.5, interrupted: false },
        2,
      ),
    ]);
    expect(v.cost).toBe(0.42);
    expect(v.items[1]).toEqual({
      kind: 'result',
      cost: 0.0123,
      total: 0.42,
      duration: 1.5,
      interrupted: false,
      isError: false,
    });
    v = reduce(v, ev('state', { state: 'idle', cost_usd: 0.42 }, 3));
    expect(v.state).toBe('idle');
    expect(v.items[0]).toMatchObject({ streaming: false });
  });

  it('errors show the server message ({message}) and stop the streaming text', () => {
    const v = reduceAll(live(), [
      ev('delta', { text: 'x' }),
      ev('error', { message: 'Budget used up; this turn was stopped' }),
    ]);
    expect(v.items).toEqual([
      { kind: 'assistant', text: 'x', streaming: false },
      { kind: 'error', text: 'Budget used up; this turn was stopped' },
    ]);
  });

  it('a batch copies the item list once, not once per delta, and the list is capped', () => {
    const before = live();
    const evs = Array.from({ length: 50 }, (_, k) => ev('delta', { text: String(k % 10) }, k + 1));
    const after = reduceAll(before, evs);
    expect(before.items).toEqual([]); // the input view is not changed
    expect(after.items).toHaveLength(1);
    expect((after.items[0] as { text: string }).text).toHaveLength(50);
    const many = reduceAll(
      live(),
      Array.from({ length: 2100 }, (_, k) =>
        ev('tool', { id: `t${k}`, name: 'Read', input_summary: String(k) }, k + 1),
      ),
    );
    expect(many.items.length).toBeLessThanOrEqual(2000);
    expect(many.items.at(-1)).toMatchObject({ input: '2099' });
  });

  it('opened on an idle chat: the replayed last turn is skipped until a new turn starts', () => {
    let v = initialView(
      [
        { kind: 'user', text: 'a' },
        { kind: 'assistant', text: 'b' },
      ],
      'idle',
      0.1,
    );
    v = reduceAll(v, [
      ev('state', { state: 'idle' }),
      ev('delta', { text: 'b' }, 7),
      ev('result', { cost_usd: 0.1 }, 8),
    ]);
    expect(v.items).toHaveLength(2);
    v = reduceAll(v, [ev('state', { state: 'running' }, 9), ev('delta', { text: 'New one' }, 10)]);
    expect(v.items[2]).toEqual({ kind: 'assistant', text: 'New one', streaming: true });
  });
});

describe('two assistant messages in one turn', () => {
  it('a delta marked new starts its own bubble', () => {
    let v = initialView([], 'idle', null);
    v = reduceAll(v, [
      ev('state', { state: 'running' }, 1),
      ev('delta', { text: 'First ', new: true }, 2),
      ev('delta', { text: 'paragraph' }, 3),
      ev('delta', { text: 'Second paragraph', new: true }, 4),
    ]);
    expect(v.items).toEqual([
      { kind: 'assistant', text: 'First paragraph', streaming: false },
      { kind: 'assistant', text: 'Second paragraph', streaming: true },
    ]);
  });
});

class FakeSource implements SourceLike {
  static all: FakeSource[] = [];
  readyState = 0;
  onerror: ((e: Event) => void) | null = null;
  onopen: ((e: Event) => void) | null = null;
  listeners = new Map<string, Array<(e: MessageEvent) => void>>();
  closed = false;
  constructor(public url: string) {
    FakeSource.all.push(this);
  }
  addEventListener(name: string, fn: (e: MessageEvent) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  /** What the browser's EventSource does on a network error: a plain Event('error') to every 'error' listener. */
  nativeError() {
    for (const fn of this.listeners.get('error') ?? []) fn(new Event('error') as MessageEvent);
    this.onerror?.(new Event('error'));
  }
  emit(name: string, data: unknown, lastEventId = '') {
    const e = { data: JSON.stringify(data), lastEventId } as MessageEvent;
    for (const fn of this.listeners.get(name) ?? []) fn(e);
    // like the browser: a server event named "error" is also handed to onerror (with its data)
    if (name === 'error') this.onerror?.(e as unknown as Event);
  }
  open() {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }
  fail(closed: boolean) {
    this.readyState = closed ? 2 : 0;
    this.onerror?.(new Event('error'));
  }
}

describe('ChatStream', () => {
  beforeEach(() => (FakeSource.all = []));

  function make() {
    const got: StreamEvent[][] = [];
    const statuses: string[] = [];
    const tasks: Array<() => void> = [];
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const s = new ChatStream({
      url: '/api/v2/chats/c_1/stream',
      onEvents: (evs) => got.push(evs),
      onStatus: (x) => statuses.push(x),
      create: (u) => new FakeSource(u),
      schedule: (fn) => tasks.push(fn),
      backoffMs: () => 50,
      timers: { set: (fn, ms) => timers.push({ fn, ms }), clear: () => {} },
    });
    return { s, got, statuses, tasks, timers, flush: () => tasks.splice(0).forEach((t) => t()) };
  }

  it('batches events per frame and remembers the last event id', () => {
    const { s, got, flush } = make();
    s.start();
    const es = FakeSource.all[0]!;
    expect(es.url).toBe('/api/v2/chats/c_1/stream');
    es.emit('state', { state: 'running' });
    es.emit('delta', { text: 'First' }, '1');
    es.emit('delta', { text: 'Look' }, '2');
    expect(got).toHaveLength(0);
    flush();
    expect(got).toHaveLength(1);
    expect(got[0]!.map((e) => e.event)).toEqual(['state', 'delta', 'delta']);
    expect(s.lastId).toBe(2);
  });

  it('drops replayed events it has seen, but never the state snapshot that repeats the last id', () => {
    const { s, got, flush } = make();
    s.start();
    const es = FakeSource.all[0]!;
    es.emit('delta', { text: 'a' }, '5');
    flush();
    // the browser reconnects by itself and repeats id 5 on the id-less state frame, then replays
    es.emit('state', { state: 'running' }, '5');
    es.emit('delta', { text: 'a' }, '5');
    es.emit('delta', { text: 'b' }, '6');
    flush();
    expect(got[1]!.map((e) => `${e.event}:${String(e.data.text ?? e.data.state)}`)).toEqual([
      'state:running',
      'delta:b',
    ]);
  });

  it('when the browser gives up (CLOSED), reopens with ?last_id= after a back-off', () => {
    const { s, statuses, timers } = make();
    s.start();
    const es = FakeSource.all[0]!;
    es.emit('delta', { text: 'a' }, '12');
    es.fail(false); // still CONNECTING: the browser retries itself
    expect(FakeSource.all).toHaveLength(1);
    es.fail(true);
    expect(es.closed).toBe(true);
    expect(statuses).toContain('reconnecting');
    expect(timers).toHaveLength(1);
    timers[0]!.fn();
    expect(FakeSource.all).toHaveLength(2);
    expect(FakeSource.all[1]!.url).toBe('/api/v2/chats/c_1/stream?last_id=12');
  });

  it('a native error Event (no data) is a connection problem, not a chat error item', () => {
    const { s, got, flush, statuses } = make();
    s.start();
    const es = FakeSource.all[0]!;
    es.emit('delta', { text: 'a' }, '1');
    es.nativeError();
    es.emit('error', { message: 'Budget used up' }, '2');
    flush();
    expect(got.flat().map((e) => `${e.event}:${String(e.data.text ?? e.data.message)}`)).toEqual([
      'delta:a',
      'error:Budget used up',
    ]);
    expect(statuses).toContain('reconnecting');
  });

  it('the hub’s own error event (a failed turn) does not look like a dropped connection', () => {
    const { s, got, flush, statuses } = make();
    s.start();
    const es = FakeSource.all[0]!;
    es.open();
    es.emit('error', { message: 'codex error: spend cap' }, '3');
    flush();
    expect(got.flat().map((e) => e.event)).toEqual(['error']);
    expect(statuses).toEqual(['open']);
    expect(FakeSource.all).toHaveLength(1);
  });

  it('stop() closes the source and ignores late events', () => {
    const { s, got, flush } = make();
    s.start();
    const es = FakeSource.all[0]!;
    s.stop();
    es.emit('delta', { text: 'late' }, '1');
    flush();
    expect(es.closed).toBe(true);
    expect(got).toHaveLength(0);
  });
});

describe('live conversation events', () => {
  it('user and note events add their own items and end the streaming text', () => {
    let v = initialView([], 'running', null);
    v = reduceAll(v, [
      { event: 'note', data: { text: 'Dispatch · Opus' } },
      { event: 'delta', data: { text: 'Take a look first', new: true } },
      { event: 'user', data: { text: 'One more change' } },
      { event: 'delta', data: { text: 'OK', new: true } },
      { event: 'note', data: { text: '' } },
    ]);
    expect(v.items).toEqual([
      { kind: 'note', text: 'Dispatch · Opus' },
      { kind: 'assistant', text: 'Take a look first', streaming: false },
      { kind: 'user', text: 'One more change' },
      { kind: 'assistant', text: 'OK', streaming: false },
    ]);
  });
});

describe('images in the stream', () => {
  const IMG = 'data:image/png;base64,AAAA';
  it('keeps images of user messages and tool results from the history and from live events', () => {
    const items = fromHistory(
      [
        { role: 'user', text: 'look', images: [IMG] },
        { role: 'tool', text: 'Read · a.png', name: 'Read' },
        { role: 'tool_result', text: 'a.png', images: [IMG] } as never,
      ],
      false,
    );
    expect(items[0]).toEqual({ kind: 'user', text: 'look', images: [IMG] });
    expect(items[1]).toMatchObject({ kind: 'tool', name: 'Read', images: [IMG] });
    let v = initialView([], 'running', null);
    v = reduce(v, { event: 'user', data: { text: '', images: [IMG] } });
    v = reduce(v, { event: 'tool', data: { id: 't', name: 'Read', input_summary: 'b.png' } });
    v = reduce(v, { event: 'tool_result', data: { tool_use_id: 't', summary: 'b.png', images: [IMG] } });
    expect(v.items[0]).toEqual({ kind: 'user', text: '', images: [IMG] });
    expect(v.items[1]).toMatchObject({ kind: 'tool', result: 'b.png', images: [IMG] });
  });
});
