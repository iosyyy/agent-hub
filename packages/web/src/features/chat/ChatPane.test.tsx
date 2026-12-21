import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { apiError, newClient, renderUi, stubApi } from '../workspace-tabs/test-utils';
import { ChatPane } from './ChatPane';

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

const chat = (over: Record<string, unknown> = {}) => ({
  id: 'c_1',
  executor: 'claude',
  profile: 'sonnet',
  model: 'claude-sonnet-5-5',
  dir: '/Users/me/code/agent-hub/.claude/worktrees/hub-hub-12-actions',
  issue_id: 'i_hub12',
  session_id: 's',
  state: 'idle',
  permission_mode: 'acceptEdits',
  cost_usd: 0,
  budget_usd: 3,
  created_at: 1,
  last_at: 1,
  ...over,
});

function setup(extra: Record<string, unknown> = {}) {
  return stubApi({
    'GET /api/v2/settings': {
      profiles: {
        opus: {
          name: 'opus',
          label: 'Claude Opus 5.5',
          executor: 'claude',
          model: 'claude-opus-5-5',
          cap: 1,
          extra_args: [],
          mcp_config: null,
          use_for: '',
        },
        sonnet: {
          name: 'sonnet',
          label: 'Claude Sonnet 5.5',
          executor: 'claude',
          model: 'claude-sonnet-5-5',
          cap: 1,
          extra_args: [],
          mcp_config: null,
          use_for: '',
        },
        codex: {
          name: 'codex',
          label: 'Codex',
          executor: 'codex',
          model: 'gpt-6.3-astra',
          cap: 1,
          extra_args: [],
          mcp_config: null,
          use_for: '',
        },
      },
      default_profile: 'sonnet',
      editor: null,
      terminal_app: 'Terminal',
      switches: {},
    },
    'GET /api/v2/chats?issue_id=i_hub12': { chats: [] },
    'POST /api/v2/chats': ({ body }) => ({
      ok: true,
      chat: chat({ permission_mode: (body as { permission_mode: string }).permission_mode }),
    }),
    'POST /api/v2/chats/c_1/messages': { ok: true, chat: chat({ state: 'running' }) },
    'POST /api/v2/chats/c_1/interrupt': { ok: true, chat: chat() },
    ...extra,
  });
}

describe('ChatPane', () => {
  beforeEach(() => {
    FakeES.all = [];
    vi.stubGlobal('EventSource', FakeES);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.head.innerHTML = '';
  });

  it('starts a chat (fork of the run’s conversation), streams text and a collapsible tool call, shows the cost', async () => {
    const api = setup({
      'GET /api/v2/chats/c_1': { chat: chat({ permission_mode: 'approve' }), messages: [] },
    });
    const onCreated = vi.fn();
    const { container } = renderUi(<ChatPane inline wid="w_r_hub12a" issueId="i_hub12" />);
    // new-chat choices: continue the run's conversation (a copy) or a new chat in the directory
    expect(await screen.findByRole('radio', { name: /Continue ".*" \(as a copy\)/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('sonnet'));
    expect(screen.getByLabelText('Permissions')).toHaveValue('acceptEdits');
    expect(screen.getByLabelText('Budget $')).toHaveValue(''); // empty = no cap (or the configured default)
    fireEvent.change(screen.getByLabelText('Permissions'), { target: { value: 'approve' } });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Split store into two files' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start chat' }));
    await waitFor(() => expect(FakeES.all).toHaveLength(1));
    expect(onCreated).not.toHaveBeenCalled();
    const create = api.calls.find((c) => c.method === 'POST' && c.url === '/api/v2/chats')!;
    expect(create.body).toEqual({
      executor: 'claude',
      profile: 'sonnet',
      wid: 'w_r_hub12a',
      issue_id: 'i_hub12',
      permission_mode: 'approve',
      resume_session: 'hub12a-0000-4000-8000-000000000000',
      fork: true,
    });
    expect(api.calls.find((c) => c.url === '/api/v2/chats/c_1/messages')!.body).toEqual({
      text: 'Split store into two files',
    });
    expect(FakeES.all[0]!.url).toBe('/api/v2/chats/c_1/stream');
    await screen.findByText('Split store into two files');

    const es = FakeES.all[0]!;
    act(() => {
      es.emit('state', { state: 'running', cost_usd: 0 });
      es.emit('delta', { text: 'Look at the current' }, 2);
      es.emit('delta', { text: ' store.py first.' }, 3);
    });
    await screen.findByText('Look at the current store.py first.');
    expect(container.querySelectorAll('.msg.a')).toHaveLength(1);
    expect(container.querySelector('.typing')).toBeNull(); // text is streaming
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    act(() => {
      es.emit(
        'tool',
        { id: 't1', name: 'Bash', input_summary: 'rg -n "from .store import" agent_hub' },
        4,
      );
    });
    const tool = (await screen.findByText('rg -n "from .store import" agent_hub')).closest(
      'details',
    )!;
    expect(tool).not.toHaveAttribute('open');
    expect(tool.querySelector('summary b')).toHaveTextContent('Bash');
    expect(container.querySelector('.typing')).toHaveTextContent('Writing…');
    act(() => {
      es.emit(
        'tool_result',
        { tool_use_id: 't1', summary: 'agent_hub/board.py:12', is_error: false },
        5,
      );
      es.emit('delta', { text: 'Split done.' }, 6);
      es.emit(
        'result',
        { cost_usd: 0.0123, total_cost_usd: 0.0123, duration: 2.5, interrupted: false },
        7,
      );
      es.emit('state', { state: 'idle', cost_usd: 0.0123 }, 8);
    });
    await screen.findByText('This turn finished · Cost $0.01 · 2.5 s');
    expect(tool.querySelector('pre')).toHaveTextContent('agent_hub/board.py:12');
    expect(container.querySelector('.cost')).toHaveTextContent('Spent $0.01 / cap $3');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    // the open chat hides the new-chat choices
    expect(screen.queryByLabelText('Model')).toBeNull();
    expect(screen.queryByLabelText('Permissions')).toBeNull();
    expect(screen.queryByLabelText('Budget (dollars)')).toBeNull();
  });

  it('shows the chat’s pending approval inline and decides it with the page token', async () => {
    document.head.innerHTML = '<meta name="agent-hub-token" content="tok">';
    const api = setup({
      'GET /api/v2/chats/c_1': {
        chat: chat({ state: 'running', permission_mode: 'approve' }),
        messages: [{ role: 'user', text: 'Run the tests' }],
      },
      'GET /api/v2/approvals': {
        approvals: [
          {
            id: 'ap_1',
            run_id: 'chat:c_1',
            tool: 'Bash',
            input_summary: 'python3 -m unittest',
            state: 'pending',
          },
        ],
      },
      'POST /api/v2/approvals/ap_1': { ok: true, approval: {} },
    });
    renderUi(<ChatPane chatId="c_1" />);
    const box = await screen.findByRole('group', { name: 'Waiting for your approval: Bash' });
    expect(box).toHaveTextContent('python3 -m unittest');
    fireEvent.click(within(box).getByRole('button', { name: 'Allow for this conversation' }));
    await screen.findByText('Bash is allowed for the rest of this conversation');
    const call = api.calls.find((c) => c.url === '/api/v2/approvals/ap_1')!;
    expect(call.headers['X-Agent-Hub-Token']).toBe('tok');
    expect(call.body).toEqual({ decision: 'allow', remember: true });
  });

  it('a new chat with no workspace behind it picks a repo (the task’s repo first) and sends it', async () => {
    const api = setup();
    renderUi(<ChatPane inline />);
    const h5 = await screen.findByRole('radio', { name: /New chat in acme-h5/ });
    expect(h5).toHaveAttribute('aria-checked', 'true');
    // repos without a local path cannot host a chat
    expect(screen.queryByRole('radio', { name: /PromptKit/ })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /New chat in agent-hub/ }));
    await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('sonnet'));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Read the README' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start chat' }));
    await waitFor(() =>
      expect(api.calls.some((c) => c.url === '/api/v2/chats/c_1/messages')).toBe(true),
    );
    const create = api.calls.find((c) => c.method === 'POST' && c.url === '/api/v2/chats')!;
    expect(create.body).toMatchObject({ executor: 'claude', repo: 'agent-hub' });
    expect(create.body).not.toHaveProperty('wid');
  });

  it('a failed first message is not left behind: the retry shows the user message once', async () => {
    let fail = true;
    setup({
      'POST /api/v2/chats/c_1/messages': () => {
        if (fail) {
          fail = false;
          throw apiError(500, 'The process cannot take messages; this turn was not sent');
        }
        return { ok: true, chat: chat({ state: 'running' }) };
      },
      'GET /api/v2/chats/c_1': { chat: chat(), messages: [] },
    });
    const { container } = renderUi(<ChatPane inline wid="w_r_hub12a" issueId="i_hub12" />);
    await screen.findByRole('radio', { name: /Continue/ });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Say it once' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start chat' }));
    await screen.findByText('The process cannot take messages; this turn was not sent');
    await waitFor(() => expect(FakeES.all.length).toBeGreaterThan(0));
    expect(container.querySelectorAll('.msg.u')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(container.querySelectorAll('.msg.u')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(container.querySelectorAll('.msg.u')).toHaveLength(1);
  });

  it('reopening a chat reads its history again (a turn that finished while it was closed shows up)', async () => {
    let messages = [
      { role: 'user', text: 'First question' },
      { role: 'assistant', text: 'First answer' },
    ];
    setup({ 'GET /api/v2/chats/c_1': () => ({ chat: chat(), messages }) });
    const client = newClient();
    const first = renderUi(<ChatPane chatId="c_1" />, 'board-v2', client);
    await screen.findByText('First answer');
    first.unmount();
    messages = [
      ...messages,
      { role: 'user', text: 'Second question' },
      { role: 'assistant', text: 'Second answer (finished elsewhere)' },
    ];
    renderUi(<ChatPane chatId="c_1" />, 'board-v2', client);
    await screen.findByText('Second answer (finished elsewhere)');
    expect(screen.getAllByText('First answer')).toHaveLength(1);
    // a finished chat with history does not ask the server to replay its last turn on top of it
    await waitFor(() => expect(FakeES.all.length).toBeGreaterThan(0));
    expect(FakeES.all.at(-1)!.url).toBe('/api/v2/chats/c_1/stream?replay=0');
  });

  it('after a result the chat is read again in the background (the cache matches the transcript)', async () => {
    let reads = 0;
    setup({
      'GET /api/v2/chats/c_1': () => (
        reads++,
        { chat: chat({ state: 'running' }), messages: [{ role: 'user', text: 'hi' }] }
      ),
    });
    renderUi(<ChatPane chatId="c_1" />);
    await screen.findByText('hi');
    await waitFor(() => expect(FakeES.all).toHaveLength(1));
    const before = reads;
    act(() => {
      FakeES.all[0]!.emit('delta', { text: 'OK' }, 2);
      FakeES.all[0]!.emit('result', { cost_usd: 0.01, total_cost_usd: 0.01, duration: 1 }, 3);
    });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    expect(screen.getAllByText('OK')).toHaveLength(1);
  });

  it('stop interrupts the running turn; material3 uses Material controls', async () => {
    const api = setup({
      'GET /api/v2/chats/c_1': {
        chat: chat({ state: 'running' }),
        messages: [{ role: 'user', text: 'hi' }],
      },
    });
    const { container } = renderUi(<ChatPane chatId="c_1" />, 'material3');
    await screen.findByText('hi');
    // an existing conversation hides the new-chat choices (model / permission / budget)
    expect(container.querySelector('md-outlined-select[label="Model"]')).toBeNull();
    expect(container.querySelector('md-outlined-select[label="Permissions"]')).toBeNull();
    expect(container.querySelector('md-filled-icon-button[aria-label="Send"]')).not.toBeNull();
    expect(container.querySelector('.typing md-circular-progress')).not.toBeNull();
    fireEvent.click(container.querySelector('md-outlined-button')!);
    await waitFor(() =>
      expect(api.calls.some((c) => c.url === '/api/v2/chats/c_1/interrupt')).toBe(true),
    );
  });
});
