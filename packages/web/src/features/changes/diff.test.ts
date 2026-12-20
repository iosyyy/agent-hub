import type { DiffFile, Hunk, ReviewComment } from '../workspace-tabs/types';
import { anchorOf, buildTree, commentsByAnchor, initialFile, splitRows, totals } from './diff';

const f = (path: string, adds = 1, dels = 0, status: DiffFile['status'] = 'M'): DiffFile => ({
  path,
  old_path: null,
  status,
  adds,
  dels,
  binary: false,
});
const files = [
  f('web/js/views/panel.js', 6, 2),
  f('agent_hub/server/writes.py', 18, 4),
  f('README.md', 1, 1),
  f('tests/test_writes.py', 9, 0, 'A'),
];
const hunk: Hunk = {
  header: '@@ -40,9 +40,13 @@',
  lines: [
    { t: ' ', a: 40, b: 40, text: 'ctx' },
    { t: '-', a: 41, b: null, text: 'old 1' },
    { t: '-', a: 42, b: null, text: 'old 2' },
    { t: '+', a: null, b: 41, text: 'new 1' },
    { t: '+', a: null, b: 42, text: 'new 2' },
    { t: '+', a: null, b: 43, text: 'new 3' },
    { t: ' ', a: 43, b: 44, text: 'ctx 2' },
  ],
};
const comment = (
  path: string,
  line: number,
  sent = false,
  side: 'new' | 'old' = 'new',
): ReviewComment => ({
  id: `${path}:${line}`,
  wid: 'w',
  path,
  line,
  side,
  text: 'x',
  quote: '',
  sent,
  sent_at: null,
  created_at: null,
});

describe('changes view helpers', () => {
  it('groups files by directory, root files first, both sorted', () => {
    const tree = buildTree(files);
    expect(tree.map((g) => g.dir)).toEqual(['', 'agent_hub/server', 'tests', 'web/js/views']);
    expect(tree[0]!.files.map((x) => x.path)).toEqual(['README.md']);
  });

  it('split view pairs the n-th deleted line with the n-th added line, context on both sides', () => {
    const rows = splitRows(hunk);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({ left: hunk.lines[0], right: hunk.lines[0] });
    expect(rows[1]!.left?.text).toBe('old 1');
    expect(rows[1]!.right?.text).toBe('new 1');
    expect(rows[3]!.left).toBeNull();
    expect(rows[3]!.right?.text).toBe('new 3');
    expect(rows[4]!.left?.text).toBe('ctx 2');
  });

  it('a comment anchors on the new line, or on the old line for a deleted one', () => {
    expect(anchorOf(hunk.lines[1]!)).toEqual({ side: 'old', line: 41 });
    expect(anchorOf(hunk.lines[3]!)).toEqual({ side: 'new', line: 41 });
    expect(anchorOf(hunk.lines[6]!)).toEqual({ side: 'new', line: 44 });
  });

  it('indexes one file’s comments by side and line', () => {
    const m = commentsByAnchor(
      [comment('a.js', 41), comment('a.js', 41, false, 'old'), comment('b.js', 41)],
      'a.js',
    );
    expect(m.get('new:41')).toHaveLength(1);
    expect(m.get('old:41')).toHaveLength(1);
    expect(m.size).toBe(2);
  });

  it('opens the first file with unsent comments, else the first file of the tree', () => {
    expect(initialFile(files, [])).toBe('README.md');
    expect(
      initialFile(files, [
        comment('tests/test_writes.py', 3, true),
        comment('web/js/views/panel.js', 45),
      ]),
    ).toBe('web/js/views/panel.js');
  });

  it('adds up the counts (an untracked binary has adds null)', () => {
    expect(totals([...files, { ...f('img.png'), adds: null, binary: true }])).toEqual({
      adds: 34,
      dels: 7,
    });
  });
});
