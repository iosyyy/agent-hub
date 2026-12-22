import type { Board, BoardEvent } from '@shared/types';

import { fixtureBoard } from './api';
import { foldChurn, groupIds, noticeKind, notices, noticeText, stillCounts } from './notifications';

function sample() {
  const b: Board = fixtureBoard();
  const live = b.issues.filter((i) => !i.archived);
  const waits = live.find((i) => i.column === 'attention' && !i.ci_red)!;
  const red = live.find((i) => i.ci_red)!;
  const calm = live.find((i) => i.column === 'done' && !i.ci_red)!;
  let id = 0;
  const ev = (kind: string, iid: string, text: string, seen = false): BoardEvent => ({
    id: ++id,
    ts: b.now - id * 60,
    kind,
    ref: `issue:${iid}`,
    text,
    major: false,
    seen,
  });
  return { b, waits, red, calm, ev };
}
const unseen = (e: BoardEvent) => !e.seen;

describe('what counts', () => {
  it('classifies by event kind, never by label', () => {
    expect(['needs_attention', 'ci_red', 'run_done', 'run_failed'].map(noticeKind)).toEqual([
      'needs',
      'ci',
      'run',
      'run',
    ]);
    expect(['turn_done', 'pr_ready', 'major', 'ai_filed', 'something_new'].map(noticeKind)).toEqual(
      Array(5).fill('other'),
    );
  });

  it('needs-you and CI count only while the task still needs you (the sidebar rule); runs always; other never', () => {
    const { waits, red, calm } = sample();
    expect(stillCounts('needs', waits)).toBe(true);
    expect(stillCounts('needs', calm)).toBe(false); // answered since: the event is history
    expect(stillCounts('needs', { ...waits, archived: true })).toBe(false);
    expect(stillCounts('needs', undefined)).toBe(false);
    expect(stillCounts('ci', red)).toBe(true);
    expect(stillCounts('ci', waits)).toBe(false);
    expect(stillCounts('run', calm)).toBe(true);
    expect(stillCounts('run', undefined)).toBe(true);
    expect(stillCounts('other', waits)).toBe(false);
  });
});

describe('notices', () => {
  it('counts three kinds, groups them by task, and lists the rest under Other without counting', () => {
    const { b, waits, red, calm, ev } = sample();
    b.events = [
      ev('needs_attention', waits.id, 'Waiting for your approval · Bash git push'),
      ev('turn_done', calm.id, `Finished · ${calm.title}`),
      ev('ci_red', red.id, 'CI failed · backend#3150'),
      ev('needs_attention', calm.id, `Needs you · ${calm.title}`), // no longer waiting
      ev('run_done', calm.id, `Finished · ${calm.title} ($0.84)`),
      ev('turn_done', calm.id, `Finished · ${calm.title}`),
      ev('pr_ready', red.id, 'Ready to merge · h5#3140'),
      ev('run_failed', waits.id, `Failed · ${waits.title}: tests`, true), // already read
      ev('major', 'i_gone', 'Breakthrough · x'),
      ev('needs_attention', 'i_gone', 'Needs you · a task that left the board'),
    ];
    const n = notices(b, unseen);
    expect(n.unread).toBe(3); // the approval, the red CI, the finished run
    expect(n.groups.map((g) => [g.issue.id, g.unread])).toEqual([
      [waits.id, 1],
      [red.id, 1],
      [calm.id, 1],
    ]);
    const calmRows = n.groups[2]!.rows;
    expect(calmRows.map((r) => [r.kind, r.unread, r.text])).toEqual([
      ['needs', false, 'Needs you'],
      ['run', true, 'Finished ($0.84)'],
    ]);
    expect(n.groups[0]!.rows.map((r) => [r.text, r.unread])).toEqual([
      ['Waiting for your approval · Bash git push', true],
      ['Failed · tests', false],
    ]);
    // Other: turn ends, the PR, and events whose task is not on the board; none unread
    expect(n.other.map((r) => r.e.kind)).toEqual([
      'turn_done',
      'pr_ready',
      'major',
      'needs_attention',
    ]);
    expect(n.other[0]!.folded).toHaveLength(1); // the two turn ends of one task read the same: one row
    expect(n.other.every((r) => !r.unread)).toBe(true);
    expect(n.other[0]!.text).toBe('Finished');
    expect(groupIds(n.groups[0]!)).toEqual([1, 8]);
  });

  it('folds the same thing said again into one row that counts once; read marks clear the badge', () => {
    const { b, waits, ev } = sample();
    b.events = [1, 2, 3].map(() =>
      ev('needs_attention', waits.id, 'Waiting for your approval · Bash rm'),
    );
    const n = notices(b, unseen);
    expect(n.unread).toBe(1);
    expect(n.groups[0]!.rows[0]!.folded).toHaveLength(2);
    expect(notices(b, () => false).unread).toBe(0);
    expect(notices(undefined, unseen)).toEqual({ groups: [], other: [], unread: 0 });
  });
});

describe('noticeText', () => {
  it('drops the conversation title, keeps what follows it, and leaves other texts alone', () => {
    const { waits } = sample();
    const i = {
      ...waits,
      title: 'Why the PR cannot merge',
      workspaces: [{ ...waits.workspaces[0]!, title: 'Codex · acme-h5' }],
    };
    expect(noticeText({ text: 'Needs you · Codex · acme-h5' }, i)).toBe('Needs you');
    expect(noticeText({ text: 'Needs you · Why the PR cannot merge: pick a branch' }, i)).toBe(
      'Needs you · pick a branch',
    );
    expect(noticeText({ text: 'Finished · Why the PR can…' }, i)).toBe('Finished');
    expect(noticeText({ text: 'Finished · Why the PR cannot merge ($0.20)' }, i)).toBe(
      'Finished ($0.20)',
    );
    // the Chinese server text uses a full-width colon and bracket
    expect(noticeText({ text: 'Needs you · Why the PR cannot merge\uFF1Apick a branch' }, i)).toBe('Needs you · pick a branch');
    expect(noticeText({ text: 'Finished · Why the PR cannot merge\uFF08$0.20\uFF09' }, i)).toBe('Finished \uFF08$0.20\uFF09');
    expect(noticeText({ text: 'CI failed · acme-h5#12' }, i)).toBe('CI failed · acme-h5#12');
    expect(noticeText({ text: 'No separator here' }, i)).toBe('No separator here');
    expect(noticeText({ text: 'Finished · anything' }, undefined)).toBe('Finished · anything');
  });
});

describe('foldChurn', () => {
  const at = (y: number, m: number, d: number, h: number) => new Date(y, m - 1, d, h).getTime() / 1000;
  const ev = (id: number, ts: number, kind: string): BoardEvent => ({
    id,
    ts,
    kind,
    ref: 'issue:i1',
    text: `e${id}`,
    major: false,
    seen: false,
  });

  it('folds three or more back-to-back turns of one task, keeps the rest', () => {
    const t = at(2026, 12, 20, 9);
    const a = (id: number, kind: string, ref = 'issue:i1') => ({ ...ev(id, t - id, kind), ref });
    const rows = foldChurn([
      a(1, 'needs_attention'),
      a(2, 'run_done'),
      a(3, 'needs_attention'),
      a(4, 'major'),
      a(5, 'run_done', 'issue:i2'),
      a(6, 'run_done'),
    ]);
    expect(rows.map((r) => [r.e.id, r.folded.map((x) => x.id)])).toEqual([
      [1, [2, 3]],
      [4, []],
      [5, []],
      [6, []],
    ]);
  });

  it('folds two or more identical events of one task, whatever the kind', () => {
    const t = at(2026, 12, 20, 9);
    const a = (id: number, text: string, kind = 'attention') => ({ ...ev(id, t - id, kind), text });
    const rows = foldChurn([
      a(1, 'Waiting for your approval · Bash ls'),
      a(2, 'Waiting for your approval · Bash ls'),
      a(3, 'Waiting for your approval · Bash ls'),
      a(4, 'Waiting for your approval · Bash rm'),
      a(5, 'Breakthrough', 'major'),
    ]);
    expect(rows.map((r) => [r.e.id, r.folded.map((x) => x.id)])).toEqual([
      [1, [2, 3]],
      [4, []],
      [5, []],
    ]);
  });

  it('a turn run of one task folds whole even where two events read the same', () => {
    const t = at(2026, 12, 20, 9);
    const a = (id: number, kind: string, text: string) => ({ ...ev(id, t - id, kind), text });
    const rows = foldChurn([
      a(1, 'run_done', 'Turn finished · A'),
      a(2, 'run_done', 'Turn finished · A'),
      a(3, 'needs_attention', 'Needs you · A'),
      a(4, 'run_done', 'Turn finished · A'),
    ]);
    expect(rows.map((r) => [r.e.id, r.folded.map((x) => x.id)])).toEqual([[1, [2, 3, 4]]]);
  });
});
