import type { Conversation } from '@shared/types';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import { elapsed, LiveChat, statusLine } from './LiveChat';
import { initialView, reduceAll } from './stream';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

class FakeES {
  static all: FakeES[] = [];
  readyState = 1;
  onerror: ((e: Event) => void) | null = null;
  onopen: ((e: Event) => void) | null = null;
  private ls = new Map<string, Array<(e: MessageEvent) => void>>();
  constructor(public url: string) {
    FakeES.all.push(this);
  }
  addEventListener(n: string, fn: (e: MessageEvent) => void) {
    this.ls.set(n, [...(this.ls.get(n) ?? []), fn]);
  }
  close() {
    this.readyState = 2;
  }
  emit(n: string, data: unknown, id?: number) {
    for (const fn of this.ls.get(n) ?? [])
      fn({ data: JSON.stringify(data), lastEventId: id ? String(id) : '' } as MessageEvent);
  }
}

const runInfo = (over: Record<string, unknown> = {}) => ({
  id: 'r_1',
  state: 'running',
  started_at: 1000,
  cost_usd: 0.42,
  budget_usd: null,
  needs: '',
  turn: 1,
  pending: 0,
  permission_mode: 'auto',
  error: '',
  ...over,
});

const conv = (over: Partial<Conversation> = {}): Conversation => ({
  wid: 'w_hub-run_r_1',
  source: 'hub-run',
  kind: 'run',
  available: true,
  send: 'run',
  live: true,
  state: 'running',
  title: 'Split the board card',
  issue_id: 'i_1',
  session_id: 's-1',
  executor: 'claude',
  model: 'claude-opus-5-5',
  run: runInfo(),
  ...over,
});

/** Types into the board-v2 textarea or the material3 md-outlined-text-field (an `input` event with its value). */
function type(el: HTMLElement, text: string) {
  if (el instanceof HTMLTextAreaElement) fireEvent.change(el, { target: { value: text } });
  else {
    Object.defineProperty(el, 'value', { value: text, configurable: true, writable: true });
    act(() => {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
}

describe('LiveChat', () => {
  beforeEach(() => {
    FakeES.all = [];
    vi.stubGlobal('EventSource', FakeES);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(['board-v2', 'material3'] as const)(
    'follows a dispatched run live and queues a message into the same run (%s)',
    async (skin) => {
      const api = stubApi({
        'POST /api/v2/runs/r_1/message': { ok: true, run: { state: 'running', turn: 1 } },
        'GET /api/v2/workspaces/w_hub-run_r_1/conversation': { conversation: conv() },
        'GET /api/v2/approvals': { approvals: [] },
      });
      const { container } = renderUi(
        <LiveChat
          wid="w_hub-run_r_1"
          issueId="i_1"
          conv={conv()}
          onOpenChat={vi.fn()}
          onNewChat={vi.fn()}
        />,
        skin,
      );
      await waitFor(() => expect(FakeES.all).toHaveLength(1));
      const es = FakeES.all[0]!;
      expect(es.url).toBe('/api/v2/workspaces/w_hub-run_r_1/conversation/stream');
      act(() => {
        es.emit('state', { state: 'running', run: runInfo(), turn_at: Date.now() / 1000 - 65 });
        es.emit('note', { text: 'Dispatch · Opus · budget no cap · permissions auto' }, 100);
        es.emit('delta', { text: 'Read the code first', new: true }, 200);
        es.emit('tool', { id: 't1', name: 'Bash', input_summary: 'rg -n board' }, 201);
      });
      await screen.findByText('Read the code first');
      expect(screen.getByText('Dispatch · Opus · budget no cap · permissions auto')).toHaveClass('msg', 'sys');
      expect(container.querySelector('.livestat .doing')).toHaveTextContent('Running Bash');
      expect(container.querySelector('.livestat')).toHaveTextContent(/1 min 0\d s/);
      expect(container.querySelector('.livestat .cost')).toHaveTextContent('Spent $0.42 / no cap');
      act(() => es.emit('tool_result', { tool_use_id: 't1', summary: 'board.py:1' }, 300));
      await waitFor(() =>
        expect(container.querySelector('.livestat .doing')).toHaveTextContent('Thinking'),
      );
      // there is no model / permission / budget choice in an existing conversation
      expect(screen.queryByLabelText('Model')).toBeNull();
      type(screen.getByLabelText('Message'), 'Add the tests while at it');
      fireEvent.click(
        container.querySelector('[aria-label="Queue"]') ??
          screen.getByRole('button', { name: 'Queue' }),
      );
      await waitFor(() =>
        expect(api.calls.some((c) => c.url === '/api/v2/runs/r_1/message')).toBe(true),
      );
      expect(api.calls.find((c) => c.url === '/api/v2/runs/r_1/message')!.body).toEqual({
        text: 'Add the tests while at it',
      });
      // the run ends: the same conversation continues (no copy)
      act(() => es.emit('state', { state: 'idle', run: runInfo({ state: 'done' }) }));
      await waitFor(() =>
        expect(container.querySelector('.livestat .doing')).toHaveTextContent('This turn is done'),
      );
      expect(screen.getByText('Continue this session (the same session, not a copy)')).toBeInTheDocument();
    },
  );

  it('a CLI session that is not running continues in place; Desktop forks', async () => {
    const api = stubApi({
      'POST /api/v2/chats': { ok: true, chat: { id: 'c_9' } },
      'POST /api/v2/chats/c_9/messages': { ok: true, chat: { id: 'c_9' } },
    });
    const onOpenChat = vi.fn();
    const cli = conv({
      wid: 'w_cli',
      source: 'claude-cli',
      kind: 'claude',
      send: 'resume',
      live: false,
      state: 'idle',
      run: null,
      session_id: 'sess-1',
    });
    const { unmount } = renderUi(
      <LiveChat wid="w_cli" conv={cli} onOpenChat={onOpenChat} onNewChat={vi.fn()} />,
    );
    expect(screen.getByText('Sending continues this conversation directly (the same session, not a copy)')).toBeInTheDocument();
    act(() => {
      FakeES.all[0]!.emit('user', { text: 'Start' }, 100);
    });
    await screen.findByText('Start');
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Go on' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(onOpenChat).toHaveBeenCalledWith('c_9'));
    expect(api.calls.find((c) => c.method === 'POST' && c.url === '/api/v2/chats')!.body).toEqual({
      executor: 'claude',
      wid: 'w_cli',
      resume_session: 'sess-1',
      fork: false,
    });
    unmount();
    const desk = { ...cli, source: 'desktop', send: 'fork' as const, session_id: 'local_1' };
    renderUi(<LiveChat wid="w_cli" conv={desk} onOpenChat={onOpenChat} onNewChat={vi.fn()} />);
    expect(screen.getByText(/Sending continues a copy \(--fork-session\)/)).toBeInTheDocument();
  });

  it('an Antigravity conversation is followed read-only, with the Gemini mark', async () => {
    stubApi({});
    const ag = conv({
      wid: 'w_ag_1',
      source: 'antigravity',
      kind: 'antigravity',
      send: 'none',
      executor: 'antigravity',
      model: 'gemini-test-pro',
      state: 'idle',
      live: false,
      run: null,
      session_id: 'aaaaaaaa-1',
    });
    const { container } = renderUi(
      <LiveChat wid="w_ag_1" conv={ag} onOpenChat={vi.fn()} onNewChat={vi.fn()} />,
    );
    act(() => {
      FakeES.all[0]!.emit('user', { text: 'Fix the cart' }, 100);
    });
    await screen.findByText('Fix the cart');
    expect(screen.getByText('Read-only here. Continue in Antigravity.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Message')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(container.querySelector('.ch .agent-logo[data-vendor="gemini"]')).not.toBeNull();
    expect(screen.getByText('Antigravity · gemini-test-pro')).toBeInTheDocument();
  });
});

describe('statusLine', () => {
  it('says what the run is doing, how long and what it cost', () => {
    const v = reduceAll(initialView([], 'running', null), [
      { event: 'tool', data: { id: 'a', name: 'Edit', input_summary: 'x' } },
    ]);
    const live = { run: runInfo({ pending: 2 }), turnAt: 100, live: true };
    expect(statusLine(v, conv(), live, false, 145)).toEqual({
      doing: 'Running Edit',
      time: '45 s',
      cost: 'Spent $0.42 / no cap',
      pending: '2 messages queued; sent when this turn ends',
    });
    expect(statusLine(v, conv(), live, true, 145).doing).toBe('Waiting for your approval');
    const idle = { ...v, state: 'idle' };
    expect(
      statusLine(
        idle,
        conv(),
        { ...live, run: runInfo({ state: 'done', needs: 'Open a PR?' }) },
        false,
        0,
      ).doing,
    ).toBe('Waiting for your reply: Open a PR?');
    expect(elapsed(3725)).toBe('1 h 2 min');
  });
});
