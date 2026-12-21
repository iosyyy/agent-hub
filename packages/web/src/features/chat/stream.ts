// Chat stream (docs/api-v3.md § K): history + SSE events folded into a list of items, and an EventSource wrapper
// that reconnects with the last event id. Framework-free so it can be tested without a browser.
import type { ChatMessage } from '@shared/types';

import { t } from '@/i18n';

export type ChatItem =
  | { kind: 'user'; text: string; images?: string[] }
  | { kind: 'assistant'; text: string; streaming?: boolean; images?: string[] }
  | {
      kind: 'tool';
      id: string;
      name: string;
      input: string;
      result?: string;
      isError?: boolean;
      /** Images the tool returned (Read on a .png, a screenshot tool). */
      images?: string[];
    }
  | {
      kind: 'result';
      cost: number | null;
      total: number | null;
      duration: number | null;
      interrupted: boolean;
      isError: boolean;
    }
  | { kind: 'error'; text: string }
  /** A hub line in a run's stream (dispatched, setup, a queued message): a muted line. */
  | { kind: 'note'; text: string };

export type ChatView = {
  items: ChatItem[];
  /** idle | running | closed | error (the server's chat state). */
  state: string;
  cost: number | null;
  /** True while the replayed events of an already finished turn must be skipped (they are in the history). */
  skipping: boolean;
};

export type StreamEvent = { event: string; data: Record<string, unknown>; id?: number | null };

const s = (v: unknown) =>
  typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v);
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** Image URLs a message or event carries (data URLs from the transcript, or uploads). */
const imgs = (v: unknown): string[] | undefined => {
  const a = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
  return a.length ? a : undefined;
};
const withImages = <T extends object>(it: T, images: string[] | undefined): T => (images ? { ...it, images } : it);

/** "Bash · rg -n …" (the transcript's tool text) -> name and input. */
function splitTool(m: ChatMessage): { name: string; input: string } {
  const name = m.name || s(m.text).split(' · ')[0] || t('Tool');
  const text = s(m.text);
  const input =
    m.input_summary ?? (text.startsWith(`${name} · `) ? text.slice(name.length + 3) : text);
  return { name, input };
}

/**
 * Items from GET /api/v2/chats/<id> (read back from the CLI's own session file). When a turn is still running, the
 * file may hold part of it: everything after the last user message is dropped, because the stream replays the
 * whole current turn.
 */
export function fromHistory(messages: ChatMessage[], running: boolean): ChatItem[] {
  let msgs = messages;
  if (running) {
    const lastUser = msgs.map((m) => m.role).lastIndexOf('user');
    msgs = lastUser >= 0 ? msgs.slice(0, lastUser + 1) : [];
  }
  const items: ChatItem[] = [];
  for (const m of msgs) {
    const raw = m as ChatMessage & { id?: string; tool_use_id?: string; is_error?: boolean };
    if (m.role === 'user') items.push(withImages({ kind: 'user', text: s(m.text) }, imgs(m.images)));
    else if (m.role === 'assistant')
      items.push(withImages({ kind: 'assistant', text: s(m.text) }, imgs(m.images)));
    else if (m.role === 'tool') {
      const { name, input } = splitTool(m);
      items.push({ kind: 'tool', id: s(raw.id), name, input });
    } else if (m.role === 'tool_result')
      attachResult(items, s(raw.tool_use_id), s(m.summary ?? m.text), !!raw.is_error, imgs(m.images));
    else if (m.role === 'system' && m.text) items.push({ kind: 'error', text: s(m.text) });
  }
  return items;
}

function attachResult(
  items: ChatItem[],
  toolId: string,
  summary: string,
  isError: boolean,
  images?: string[],
) {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === 'tool' && (toolId ? it.id === toolId : it.result === undefined)) {
      items[i] = withImages({ ...it, result: summary, isError }, images);
      return;
    }
  }
}

export function initialView(history: ChatItem[], state: string, cost: number | null): ChatView {
  return { items: history, state, cost, skipping: state !== 'running' };
}

/** At most this many items stay in the view (a very long chat keeps its latest part; the history has the rest). */
export const MAX_ITEMS = 2000;

/** Closes the streaming assistant message, in place. */
function endStreaming(items: ChatItem[]) {
  const last = items[items.length - 1];
  if (last && last.kind === 'assistant' && last.streaming)
    items[items.length - 1] = { ...last, streaming: false };
}

/** Applies one event to `v`, whose `items` array this batch owns (it may be changed in place). */
function apply(v: ChatView, ev: StreamEvent): ChatView {
  const d = ev.data ?? {};
  const items = v.items;
  if (ev.event === 'state') {
    const state = s(d.state) || v.state;
    if (state !== 'running') endStreaming(items);
    // a new turn starts with state=running: from here on every event is live
    return {
      ...v,
      state,
      cost: n(d.cost_usd) ?? v.cost,
      skipping: v.skipping && state !== 'running',
    };
  }
  if (v.skipping) return v;
  if (ev.event === 'delta') {
    const text = s(d.text);
    if (!text) return v;
    const last = items[items.length - 1];
    // `new`: the first text of another assistant message in the same turn gets its own bubble
    if (last && last.kind === 'assistant' && last.streaming && !d.new)
      items[items.length - 1] = { ...last, text: last.text + text };
    else {
      endStreaming(items);
      items.push({ kind: 'assistant', text, streaming: true });
    }
    return v;
  }
  if (ev.event === 'tool') {
    endStreaming(items);
    items.push({
      kind: 'tool',
      id: s(d.id),
      name: s(d.name) || t('Tool'),
      input: s(d.input_summary),
    });
    return v;
  }
  if (ev.event === 'tool_result') {
    endStreaming(items);
    attachResult(items, s(d.tool_use_id), s(d.summary), !!d.is_error, imgs(d.images));
    return v;
  }
  if (ev.event === 'result') {
    endStreaming(items);
    const total = n(d.total_cost_usd);
    items.push({
      kind: 'result',
      cost: n(d.cost_usd),
      total,
      duration: n(d.duration),
      interrupted: !!d.interrupted,
      isError: !!d.is_error,
    });
    return { ...v, cost: total ?? v.cost };
  }
  if (ev.event === 'user') {
    // a message the user sent (a run's later turn, a transcript's user line)
    endStreaming(items);
    const text = s(d.text);
    const images = imgs(d.images);
    if (text || images) items.push(withImages({ kind: 'user', text }, images));
    return v;
  }
  if (ev.event === 'note') {
    endStreaming(items);
    const text = s(d.text);
    if (text) items.push({ kind: 'note', text });
    return v;
  }
  if (ev.event === 'error') {
    endStreaming(items);
    items.push({ kind: 'error', text: s(d.message ?? d.error) || t('Something went wrong') });
    return v;
  }
  return v;
}

/**
 * Folds a batch of SSE events (one animation frame's worth) into the view: the item list is copied once per batch,
 * deltas grow the last assistant message in place, and the list is capped at MAX_ITEMS.
 */
export function reduceAll(v: ChatView, evs: StreamEvent[]): ChatView {
  if (!evs.length) return v;
  let out: ChatView = { ...v, items: v.items.slice() };
  for (const ev of evs) out = apply(out, ev);
  if (out.items.length > MAX_ITEMS) out.items.splice(0, out.items.length - MAX_ITEMS);
  return out;
}

export const reduce = (v: ChatView, ev: StreamEvent) => reduceAll(v, [ev]);

// ---------------------------------------------------------------- EventSource with reconnect

export type SourceLike = {
  readyState: number;
  addEventListener: (name: string, fn: (e: MessageEvent) => void) => void;
  close: () => void;
  onerror: ((e: Event) => void) | null;
  onopen: ((e: Event) => void) | null;
};

export const EVENT_NAMES = [
  'state',
  'delta',
  'tool',
  'tool_result',
  'result',
  'error',
  'user',
  'note',
] as const;
const CLOSED = 2;

export type StreamOptions = {
  url: string;
  onEvents: (evs: StreamEvent[]) => void;
  onStatus?: (s: 'open' | 'reconnecting' | 'closed') => void;
  create?: (url: string) => SourceLike;
  /** Batches events per animation frame (deltas arrive a few characters at a time). */
  schedule?: (fn: () => void) => void;
  backoffMs?: (attempt: number) => number;
  timers?: { set: (fn: () => void, ms: number) => unknown; clear: (tv: unknown) => void };
  /** false: the history was read and the chat is not running, so skip the server's replay of the last turn. */
  replay?: boolean;
};

/**
 * One chat's SSE stream. The browser's EventSource retries a dropped connection itself and sends Last-Event-ID; when
 * it gives up (readyState CLOSED, e.g. the server answered an error), a new one is opened with ?last_id= so the
 * server replays only what was missed.
 */
export class ChatStream {
  lastId: number | null = null;
  private es: SourceLike | null = null;
  private queue: StreamEvent[] = [];
  private flushing = false;
  private attempt = 0;
  private timer: unknown = null;
  private stopped = false;

  constructor(private o: StreamOptions) {}

  start() {
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    if (this.timer !== null) this.timers().clear(this.timer);
    this.timer = null;
    this.es?.close();
    this.es = null;
    this.o.onStatus?.('closed');
  }

  private timers() {
    return (
      this.o.timers ?? {
        set: (fn: () => void, ms: number) => setTimeout(fn, ms),
        clear: (tv: unknown) => clearTimeout(tv as number),
      }
    );
  }

  urlFor() {
    if (this.lastId === null)
      return this.o.replay === false
        ? `${this.o.url}${this.o.url.includes('?') ? '&' : '?'}replay=0`
        : this.o.url;
    return `${this.o.url}${this.o.url.includes('?') ? '&' : '?'}last_id=${this.lastId}`;
  }

  private open() {
    const make = this.o.create ?? ((u: string) => new EventSource(u) as unknown as SourceLike);
    const es = make(this.urlFor());
    this.es = es;
    for (const name of EVENT_NAMES) {
      es.addEventListener(name, (e: MessageEvent) => {
        if (this.es !== es) return;
        // the browser fires a plain Event('error') (no data) on a dropped connection; onerror deals with that
        if (typeof (e as { data?: unknown }).data !== 'string') return;
        const id = e.lastEventId ? Number(e.lastEventId) : null;
        if (id !== null && Number.isFinite(id)) {
          // already seen (a replay after reconnect). The state snapshot that opens every connection carries no id of
          // its own (the browser repeats the last one), so it is never dropped.
          if (name !== 'state' && this.lastId !== null && id <= this.lastId) return;
          if (this.lastId === null || id > this.lastId) this.lastId = id;
        }
        let data: Record<string, unknown> = {};
        try {
          data = JSON.parse(String(e.data ?? '{}')) as Record<string, unknown>;
        } catch {
          data = {};
        }
        this.push({ event: name, data, id });
      });
    }
    es.onopen = () => {
      this.attempt = 0;
      this.o.onStatus?.('open');
    };
    es.onerror = (e: Event) => {
      if (this.es !== es || this.stopped) return;
      // the hub's own `event: error` (a failed turn) also lands here, as a MessageEvent with data, on an open
      // connection: that is a message for the chat, not a dropped connection
      if (typeof (e as { data?: unknown }).data === 'string') return;
      if (es.readyState === CLOSED) {
        es.close();
        this.es = null;
        this.o.onStatus?.('reconnecting');
        const wait = (this.o.backoffMs ?? ((a) => Math.min(15000, 1000 * 2 ** a)))(this.attempt++);
        this.timer = this.timers().set(() => {
          this.timer = null;
          if (!this.stopped) this.open();
        }, wait);
      } else {
        this.o.onStatus?.('reconnecting'); // the browser retries by itself (with Last-Event-ID)
      }
    };
  }

  private push(ev: StreamEvent) {
    this.queue.push(ev);
    if (this.flushing) return;
    this.flushing = true;
    const run = () => {
      this.flushing = false;
      const evs = this.queue;
      this.queue = [];
      if (evs.length && !this.stopped) this.o.onEvents(evs);
    };
    (
      this.o.schedule ??
      ((fn) =>
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(() => fn())
          : setTimeout(fn, 16))
    )(run);
  }
}
