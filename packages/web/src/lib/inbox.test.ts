import type { Board, Issue } from '@shared/types';

import { fixtureBoard } from './api';
import { agentName, groupRows, inboxRows, ONEOFF_ID, rowTasks, toggleSelection } from './inbox';

function sample(): { b: Board; ids: string[]; pid: string; other: string } {
  const b = fixtureBoard();
  const live = b.issues.filter((i) => !i.archived);
  const picked = live.slice(0, 6);
  picked.forEach((i, n) => {
    i.project_id = null;
    i.last_at = b.now - n * 60;
    i.membership = { source: 'inbox', evidence: '', locked: false };
  });
  for (const i of live.slice(6)) if (!i.project_id) i.archived = true;
  const [pid, other] = [b.projects[0]!.id, b.projects[1]!.id];
  const ids = picked.map((i) => i.id);
  b.inbox_suggestions = [
    { issue_id: ids[0]!, project_id: other, evidence: 'same branch' },
    { issue_id: ids[1]!, project_id: pid, evidence: 'AI: a', source: 'ai', action: 'project' },
    { issue_id: ids[2]!, project_id: pid, evidence: 'AI: b', source: 'ai', action: 'project' },
    {
      issue_id: ids[3]!,
      project_id: '',
      evidence: 'AI: c',
      source: 'ai',
      action: 'new',
      new_title: 'Cart copy',
    },
    { issue_id: ids[4]!, project_id: 'p_gone', evidence: 'AI: d', source: 'ai', action: 'project' },
  ];
  return { b, ids, pid, other };
}

describe('inboxRows', () => {
  it('splits Unsorted into tasks with a usable suggestion and tasks without one', () => {
    const { b, ids } = sample();
    const { sug, none, filed } = inboxRows(b);
    expect(sug.map((r) => r.issue.id)).toEqual(ids.slice(0, 4));
    // a suggestion that names a requirement that is gone is no suggestion
    expect(none.map((r) => r.issue.id)).toEqual([ids[4], ids[5]]);
    expect(filed).toEqual([]);
  });

  it('lists what the hub filed itself, and follows the space', () => {
    const { b, ids, pid } = sample();
    const i = b.issues.find((x) => x.id === ids[5])!;
    i.project_id = pid;
    i.membership = {
      source: 'ai',
      evidence: 'Filed by AI: same repo',
      locked: false,
      filed_at: b.now,
    };
    i.space = 'HUB';
    expect(inboxRows(b).filed.map((x) => x.id)).toEqual([ids[5]]);
    expect(inboxRows(b, 'HUB').filed).toHaveLength(1);
    expect(inboxRows(b, 'NOPE')).toEqual({ sug: [], none: [], filed: [] });
  });
});

describe('groupRows', () => {
  it('groups by destination: requirements (larger first), new ones, archive last', () => {
    const { b, ids, pid, other } = sample();
    const fold = b.issues.find((x) => x.id === ids[5])! as Issue;
    fold.id = ONEOFF_ID;
    fold.collapsed = { count: 12 };
    b.inbox_suggestions.push({
      issue_id: ONEOFF_ID,
      project_id: '',
      evidence: 'No branch',
      action: 'archive',
      confidence: 'high',
    });
    const groups = groupRows(inboxRows(b).sug);
    expect(groups.map((g) => g.key)).toEqual([
      `project:${pid}`,
      `project:${other}`,
      'new:cart copy',
      'archive:oneoff',
    ]);
    expect(groups.map((g) => g.rows.length)).toEqual([2, 1, 1, 1]);
    expect(groups.map((g) => g.tasks)).toEqual([2, 1, 1, 12]); // the folded card stands for its runs
    expect(rowTasks(groups[3]!.rows[0]!)).toBe(12);
  });
});

describe('toggleSelection', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  it('flips one row', () => {
    expect([...toggleSelection(order, new Set(), 'b')]).toEqual(['b']);
    expect([...toggleSelection(order, new Set(['b']), 'b')]).toEqual([]);
  });
  it('shift takes every row between the anchor and the click, either direction', () => {
    expect([...toggleSelection(order, new Set(['b']), 'd', { shift: true, anchor: 'b' })]).toEqual([
      'b',
      'c',
      'd',
    ]);
    expect(
      [...toggleSelection(order, new Set(['d']), 'a', { shift: true, anchor: 'd' })].sort(),
    ).toEqual(['a', 'b', 'c', 'd']);
    // clicking a selected row with shift clears the range
    expect([
      ...toggleSelection(order, new Set(['a', 'b', 'c']), 'c', { shift: true, anchor: 'a' }),
    ]).toEqual([]);
    // an anchor that is no longer listed: just the row
    expect([...toggleSelection(order, new Set(), 'c', { shift: true, anchor: 'zz' })]).toEqual([
      'c',
    ]);
  });
});

describe('agentName', () => {
  it('names the app or the vendor', () => {
    expect(agentName({ source: 'codex', model: '' })).toBe('Codex');
    expect(agentName({ source: 'antigravity', model: 'gemini-test-pro' })).toBe('Antigravity');
    expect(agentName({ source: 'desktop', model: 'Opus 5.5' })).toBe('Claude');
    expect(agentName({ source: 'hub-run', model: 'Codex gpt-test' })).toBe('Codex');
    expect(agentName({ source: 'desktop', model: '' })).toBe('');
    expect(agentName(undefined)).toBe('');
  });
});
