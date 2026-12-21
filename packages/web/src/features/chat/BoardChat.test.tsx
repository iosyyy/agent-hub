import { fireEvent, screen, waitFor } from '@testing-library/react';

import { useUrlState } from '@/lib/url-state';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import { BoardChat } from './BoardChat';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

class FakeES {
  readyState = 1;
  onerror: ((e: Event) => void) | null = null;
  onopen: ((e: Event) => void) | null = null;
  constructor(public url: string) {}
  addEventListener() {}
  close() {
    this.readyState = 2;
  }
}

const row = {
  id: 'c_9',
  executor: 'claude',
  profile: 'sonnet',
  model: 'claude-sonnet-5-5',
  dir: '/Users/me/code/acme-h5',
  issue_id: null,
  session_id: null,
  state: 'idle',
  permission_mode: 'auto',
  cost_usd: 0,
  budget_usd: 3,
  created_at: 1,
  last_at: 1,
};

describe('BoardChat', () => {
  beforeEach(() => vi.stubGlobal('EventSource', FakeES));
  afterEach(() => {
    vi.unstubAllGlobals();
    useUrlState.getState().setChat('');
  });

  it('the message sent from ?chat=new stays on screen once the new chat takes over the URL', async () => {
    stubApi({
      'GET /api/v2/settings': { profiles: {}, default_profile: '', switches: {} },
      'POST /api/v2/chats': { ok: true, chat: row },
      'POST /api/v2/chats/c_9/messages': { ok: true, chat: { ...row, state: 'running' } },
      'GET /api/v2/chats/c_9': { chat: row, messages: [] },
    });
    useUrlState.getState().setChat('new');
    const { container } = renderUi(<BoardChat />);
    await screen.findByRole('radio', { name: /New chat in acme-h5/ });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start chat' }));
    await waitFor(() => expect(useUrlState.getState().chat).toBe('c_9'));
    await waitFor(() => expect(container.querySelectorAll('.msg.u')).toHaveLength(1));
    expect(container.querySelector('.msg.u')!.textContent).toContain('Hello');
  });
});
