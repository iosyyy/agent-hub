import type { Workspace } from '@shared/types';

import { fixtureBoard } from './api';
import {
  agentLabel,
  agentMark,
  handlingWorkspace,
  repoSide,
  subtaskCount,
  taskId,
  wsMark,
} from './board';

const b = fixtureBoard();
const ws = (x: Partial<Workspace>): Workspace => ({
  id: 'w',
  source: 'desktop',
  native_id: 'n',
  model: '',
  state: 'idle',
  live: false,
  branch: '',
  worktree: '',
  open_url: '',
  progress: null,
  prs: [],
  report: '',
  last_at: 0,
  ...x,
});

describe('card meta row (Jira-like)', () => {
  it('side from the repo: frontend / backend by name or name part, else the repo, nothing without one', () => {
    for (const r of ['h5', 'web', 'front', 'ui', 'app', 'next', 'acme/acme-h5', 'admin-web'])
      expect(repoSide(r)?.kind).toBe('front');
    for (const r of [
      'backend',
      'server',
      'api',
      'data',
      'java',
      'service',
      'worker',
      'signer',
      'dwh',
      'acme-data',
      'acme/acme-backend',
      'pay-service',
    ])
      expect(repoSide(r)?.kind).toBe('back');
    expect(repoSide('h5')?.label).toBe('Frontend · h5');
    expect(repoSide('acme/acme-backend')?.label).toBe('Backend · backend');
    expect(repoSide('agent-hub')).toEqual({ kind: 'other', label: 'agent-hub' });
    expect(repoSide('')).toBeNull();
    expect(repoSide(null)).toBeNull();
  });

  it('task ID: SPACE-seq first, then the ticket key, then #num, else nothing', () => {
    expect(taskId({ key: 'ACME-1', num: 7, space: 'SHOP', seq: 12 })).toBe('SHOP-12');
    expect(taskId({ key: 'ACME-1', num: 7, space: 'LAB', seq: 0 })).toBe('LAB-0');
    expect(taskId({ key: 'ACME-1', num: 7, space: 'HUB' })).toBe('ACME-1'); // seq missing
    expect(taskId({ key: '', num: 0 })).toBe('');
    expect(taskId({ key: '', num: 7 })).toBe('#7');
    expect(taskId({ key: '' })).toBe('');
  });

  it('the handling agent: the live workspace, else the most recent', () => {
    const a = ws({ id: 'a', last_at: 30 });
    const l = ws({ id: 'l', live: true, last_at: 10 });
    const c = ws({ id: 'c', last_at: 20 });
    expect(handlingWorkspace({ workspaces: [a, l, c] })?.id).toBe('l');
    expect(handlingWorkspace({ workspaces: [c, a] })?.id).toBe('a');
    expect(handlingWorkspace({ workspaces: [] })).toBeUndefined();
  });

  it('agent mark, vendor and label', () => {
    expect(agentMark('Opus 5.5')).toEqual({ mark: 'Op', color: '#e2825f', vendor: 'claude' });
    expect(agentMark('claude-sonnet-5-5')).toMatchObject({
      mark: 'So',
      color: '#b8acf6',
      vendor: 'claude',
    });
    expect(agentMark('Haiku 5.5')).toMatchObject({ mark: 'Ha', color: '#4bce97' });
    expect(agentMark('Codex gpt-6.3')).toMatchObject({
      mark: 'Cx',
      color: '#dcdfe4',
      vendor: 'openai',
    });
    expect(agentMark('gemini-3-pro')).toMatchObject({
      mark: 'Ge',
      color: '#85b8ff',
      vendor: 'gemini',
    });
    expect(agentMark('Qwen 3')).toEqual({ mark: 'Qw', color: '#a9abaf', vendor: null });
    expect(agentMark('')).toBeNull();
    // the source names the vendor when the model does not: an Antigravity sub-agent without a model is Gemini
    expect(agentMark('', 'gemini')).toEqual({ mark: 'Ge', color: '#85b8ff', vendor: 'gemini' });
    expect(agentMark('helper-x', 'gemini')).toMatchObject({ mark: 'He', vendor: 'gemini' });
    expect(agentMark('Opus 5.5', 'gemini')).toMatchObject({ vendor: 'claude' }); // the model wins
    expect(agentMark('', '')).toBeNull();
    expect(agentMark('', 'other')).toBeNull();
    expect(wsMark(ws({ model: '', vendor: 'gemini' }))?.vendor).toBe('gemini');
    expect(wsMark(undefined)).toBeNull();
    expect(agentLabel(ws({ model: 'Opus 5.5', source: 'desktop', title: 'Board card' }))).toBe(
      'Opus 5.5 · Desktop · Conversation "Board card"',
    );
    expect(agentLabel(ws({ model: 'Sonnet 5.5', source: 'claude-cli' }))).toBe(
      'Sonnet 5.5 · CLI',
    );
    expect(agentLabel(ws({ model: 'Codex gpt-6.3', source: 'codex' }))).toBe(
      'Codex gpt-6.3 · Codex',
    );
    expect(agentLabel(ws({ model: 'Opus 5.5', source: 'hub-run' }))).toBe('Opus 5.5 · Dispatch');
    expect(agentLabel(ws({ model: 'Opus 5.5', source: 'chat' }))).toBe('Opus 5.5 · Board chat');
  });

  it('sub-task count: done / total over the children on the board', () => {
    expect(
      subtaskCount(
        b,
        b.issues.find((i) => i.id === 'i_hub12')!,
      ),
    ).toEqual({ done: 2, total: 2 });
    expect(
      subtaskCount(
        b,
        b.issues.find((i) => i.id === 'i_hub14')!,
      ),
    ).toEqual({ done: 0, total: 0 });
  });
});
