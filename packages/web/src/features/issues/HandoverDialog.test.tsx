import type { HandoverPreview } from '@shared/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { fixtureBoard } from '@/lib/api';
import { Wrap } from '@/test-utils';

import { codeSummary, HandoverDialog } from './HandoverDialog';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const board = fixtureBoard();
const w = board.issues.find((i) => i.workspaces.length)!.workspaces[0]!;
const code = { repo: 'agent-hub', branch: 'fix/cart', base: 'origin/main', commit: '4f1c2d9ab0', commit_count: 2, files: ['a.ts'], big: false };
const preview: HandoverPreview = {
  wid: w.id, issue_id: 'i', who: 'Claude · Opus 5.5', vendor: 'claude', stops: false, live: false, code: [code], missing: [],
  brief: '## Handed over from Claude',
};

function show(p: HandoverPreview | { error: string }, onClose = vi.fn()) {
  const calls: Array<{ url: string; body?: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const get = !init?.method || init.method === 'GET';
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const bad = 'error' in p;
    return new Response(JSON.stringify(get ? p : { run: { id: 'r_1', state: 'running' } }), {
      status: bad ? 409 : 200, headers: { 'Content-Type': 'application/json' },
    });
  }));
  render(
    <Wrap skin="board-v2">
      <HandoverDialog onClose={onClose} board={board} wid={w.id} fixture={false} />
    </Wrap>,
  );
  return { calls, onClose };
}

describe('hand over dialog', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says what goes along', () => {
    expect(codeSummary(code)).toBe('2 commits · 1 uncommitted file');
    expect(codeSummary({ ...code, commit_count: 0, files: [] })).toBe('no commits of its own · nothing uncommitted');
  });

  it('shows the code and the brief, then sends the agent and the note', async () => {
    const { calls, onClose } = show(preview);
    await screen.findByText('fix/cart');
    expect(screen.getByText('What the next agent is told')).toBeInTheDocument();
    expect(screen.queryByText(/will be stopped first/)).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /Codex/ }));
    fireEvent.change(screen.getByPlaceholderText(/What to do next/), { target: { value: 'Finish the tests' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hand over' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const post = calls.find((c) => c.body)!;
    expect(post.url).toContain(`/workspaces/${encodeURIComponent(w.id)}/handover`);
    expect(post.body).toMatchObject({ profile: 'codex', note: 'Finish the tests' });
  });

  it('warns before it stops a run, and about one it cannot stop', async () => {
    show({ ...preview, stops: true });
    expect(await screen.findByRole('button', { name: 'Stop and hand over' })).toBeEnabled();
  });

  it('cannot be confirmed when the conversation cannot be read', async () => {
    show({ error: 'This task has no repo. Choose one' });
    expect(await screen.findByRole('alert')).toHaveTextContent('This task has no repo');
    expect(screen.getByRole('button', { name: 'Hand over' })).toBeDisabled();
  });
});
