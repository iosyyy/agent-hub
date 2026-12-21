import type { Claim, Issue } from '@shared/types';
import { render } from '@testing-library/react';

import { fixtureBoard } from '@/lib/api';
import { claimText } from '@/lib/board';
import { Wrap } from '@/test-utils';

import { PanelRows } from './PanelParts';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const b = fixtureBoard();
const base = b.issues.find((i) => i.id === 'i_local_0f0f0f0f')!;
const claim: Claim = {
  session: 'sess-1',
  agent: 'codex',
  issue_id: base.id,
  issue_key: 'HUB-1',
  requirement_id: 'p_x',
  requirement: '模仿 Jira 看板',
  theme: '前端',
  text: '在写测试',
  state: 'running',
  claimed_at: b.now - 120,
  updated_at: b.now - 120,
  forced: false,
  title: '看板',
  live: true,
};

describe.each(['board-v2', 'material3'] as const)(
  'PanelRows state source and claims (%s)',
  (skin) => {
    it('shows "hook 上报" instead of 状态为推断 and one 由 agent 自己声明 line per claim', () => {
      const issue: Issue = { ...base, state_guessed: true, state_source: 'hook', claims: [claim] };
      const { container } = render(
        <Wrap skin={skin}>
          <PanelRows board={b} issue={issue} />
        </Wrap>,
      );
      expect(container.textContent).toContain('hook 上报');
      expect(container.textContent).not.toContain('状态为推断');
      expect(container.textContent).toContain('由 agent 自己声明');
      expect(container.textContent).toContain(
        'Codex「看板」 · 认领 HUB-1，归入需求「模仿 Jira 看板」（前端） · “在写测试” · 2 分钟前',
      );
    });

    it('keeps 状态为推断 and no 声明 row without hooks or claims', () => {
      const issue: Issue = { ...base, state_guessed: true, state_source: 'inferred', claims: [] };
      const { container } = render(
        <Wrap skin={skin}>
          <PanelRows board={b} issue={issue} />
        </Wrap>,
      );
      expect(container.textContent).toContain('状态为推断');
      expect(container.textContent).not.toContain('声明');
    });
  },
);

describe('claimText', () => {
  it('names a session that is no longer running', () => {
    expect(
      claimText(
        { ...claim, agent: 'claude', title: '', issue_key: '', theme: null, text: '', live: false },
        b.now,
      ),
    ).toBe('Claude · 归入需求「模仿 Jira 看板」 · 2 分钟前 · 对话已不在跑');
  });
});
