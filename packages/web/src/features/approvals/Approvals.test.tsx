import { fireEvent, render, waitFor } from '@testing-library/react';

import { fixtureBoard, NO_TOKEN } from '@/lib/api';
import { Wrap } from '@/test-utils';

import { ApprovalBox, RunRequestBox } from './Approvals';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const b = fixtureBoard();
const waiting = b.issues.find((i) => i.id === 'i_local_0f0f0f0f')!;
const dwh = b.issues.find((i) => i.id === 'i_codex_ckb')!;

function withToken(t: string) {
  document.head.querySelector('meta[name="agent-hub-token"]')?.remove();
  const m = document.createElement('meta');
  m.name = 'agent-hub-token';
  m.content = t;
  document.head.appendChild(m);
}

describe('approvals', () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const skin of ['board-v2', 'material3'] as const) {
    it(`${skin}: lists the pending call and allows it with the page token`, async () => {
      withToken('tok-1');
      const f = vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true, approval: { id: 'ap_1', state: 'allowed' } }), {
            status: 200,
          }),
      );
      vi.stubGlobal('fetch', f);
      const { container, getByText } = render(
        <Wrap skin={skin}>
          <ApprovalBox board={b} issue={waiting} />
        </Wrap>,
      );
      expect(container.querySelector('.box.appr h3')).toHaveTextContent('Waiting for your approval 1');
      expect(container.querySelector('.ap pre')).toHaveTextContent(
        'pnpm vitest run src/features/merge-queue',
      );
      fireEvent.click(getByText('Always allow in this run Bash'));
      await waitFor(() => expect(f).toHaveBeenCalled());
      const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('/api/v2/approvals/ap_1');
      expect((init.headers as Record<string, string>)['X-Agent-Hub-Token']).toBe('tok-1');
      expect(JSON.parse(String(init.body))).toEqual({ decision: 'allow', remember: true });
    });
  }

  it('run request: approve sends the edited budget', async () => {
    withToken('tok-2');
    const f = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ ok: true, run_request: { id: 'rq_1' }, run: { state: 'running' } }),
          { status: 200 },
        ),
    );
    vi.stubGlobal('fetch', f);
    const { getByText, getByLabelText } = render(
      <Wrap>
        <RunRequestBox board={b} issue={dwh} />
      </Wrap>,
    );
    expect(getByText('Agent dispatch request 1')).toBeInTheDocument();
    fireEvent.change(getByLabelText('Budget cap (dollars; empty = no cap)'), { target: { value: '4.5' } });
    fireEvent.click(getByText('Approve dispatch'));
    await waitFor(() => expect(f).toHaveBeenCalled());
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v2/run-requests/rq_1/approve');
    expect(JSON.parse(String(init.body))).toMatchObject({ budget_usd: 4.5 });
  });

  it('run request: an empty budget approves with no limit (no budget_usd sent)', async () => {
    withToken('tok-4');
    const f = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ ok: true, run_request: { id: 'rq_1' }, run: { state: 'running' } }),
          { status: 200 },
        ),
    );
    vi.stubGlobal('fetch', f);
    const { getByText, getByLabelText } = render(
      <Wrap>
        <RunRequestBox board={b} issue={dwh} />
      </Wrap>,
    );
    fireEvent.change(getByLabelText('Budget cap (dollars; empty = no cap)'), { target: { value: '' } });
    fireEvent.click(getByText('Approve dispatch'));
    await waitFor(() => expect(f).toHaveBeenCalled());
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty('budget_usd');
  });

  it('deny asks for an optional reason and sends it as message', async () => {
    withToken('tok-3');
    const f = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, approval: { id: 'ap_1', state: 'denied' } }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', f);
    const { getByText, getByLabelText, findByText } = render(
      <Wrap>
        <ApprovalBox board={b} issue={waiting} />
      </Wrap>,
    );
    fireEvent.click(getByText('Deny'));
    expect(f).not.toHaveBeenCalled(); // first the reason box
    fireEvent.change(getByLabelText('Reason for denying (optional, passed on to the agent)'), {
      target: { value: 'Only run the tests for the change' },
    });
    fireEvent.click(getByText('Confirm deny'));
    await waitFor(() => expect(f).toHaveBeenCalled());
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v2/approvals/ap_1');
    expect(JSON.parse(String(init.body))).toEqual({ decision: 'deny', message: 'Only run the tests for the change' });
    expect(await findByText('Denied Bash')).toBeInTheDocument();
  });

  it('run request: reject posts to …/reject with the token', async () => {
    withToken('tok-4');
    const f = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, run_request: { id: 'rq_1', state: 'rejected' } }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', f);
    const { getByText, findByText } = render(
      <Wrap>
        <RunRequestBox board={b} issue={dwh} />
      </Wrap>,
    );
    fireEvent.click(getByText('Deny'));
    await waitFor(() => expect(f).toHaveBeenCalled());
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v2/run-requests/rq_1/reject');
    expect((init.headers as Record<string, string>)['X-Agent-Hub-Token']).toBe('tok-4');
    expect(await findByText('Dispatch request denied')).toBeInTheDocument();
  });

  it('without the page token nothing is sent and the user is told why', async () => {
    document.head.querySelector('meta[name="agent-hub-token"]')?.remove();
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    const { getByText, findByText } = render(
      <Wrap>
        <ApprovalBox board={b} issue={waiting} />
      </Wrap>,
    );
    fireEvent.click(getByText('Allow'));
    expect(await findByText(NO_TOKEN())).toBeInTheDocument();
    expect(f).not.toHaveBeenCalled();
  });

  it('nothing pending -> nothing rendered', () => {
    const { container } = render(
      <Wrap>
        <ApprovalBox board={b} issue={dwh} />
        <RunRequestBox board={b} issue={waiting} />
      </Wrap>,
    );
    expect(container.querySelector('.box')).toBeNull();
  });
});
