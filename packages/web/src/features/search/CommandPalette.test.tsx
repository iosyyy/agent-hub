import { render } from '@testing-library/react';

import { fixtureBoard } from '@/lib/api';

import { nextQueue } from '../danmaku/Danmaku';
import { highlight, localSearch, matchLine } from './CommandPalette';

const b = fixtureBoard();

describe('⌘K helpers', () => {
  it('highlight wraps every match, case-insensitive', () => {
    const { container } = render(<p>{highlight('Merge the merge queue', 'MERGE')}</p>);
    expect([...container.querySelectorAll('mark')].map((m) => m.textContent)).toEqual([
      'Merge',
      'merge',
    ]);
    expect(highlight('abc', '')).toBe('abc');
  });
  it('localSearch finds issues, requirements and PRs in the board', () => {
    const r = localSearch(b, 'merge');
    expect(r.some((x) => x.kind === 'issue' && x.id === 'i_local_0f0f0f0f')).toBe(true);
    expect(localSearch(b, 'V3').some((x) => x.kind === 'project')).toBe(true);
    expect(localSearch(b, '')).toEqual([]);
  });
});

describe('⌘K match line', () => {
  it('shows the whole sub line when the match is in it, the snippet otherwise, nothing when the title has it', () => {
    const sub = 'acme-h5#3141 · MERGED · shop new requirement prd';
    expect(matchLine({ title: 'acme-h5#3141', sub, hit: '…RGED · shop new requirement prd' }, 'shop')).toBe(
      sub,
    );
    expect(
      matchLine({ title: 'A task', sub: 'x · In progress', hit: '…the shop word in the body…' }, 'shop'),
    ).toBe('…the shop word in the body…');
    expect(matchLine({ title: 'SHOP-033 fix', sub, hit: 'SHOP-033 fix' }, 'shop')).toBeNull();
  });
});

describe('danmaku queue', () => {
  const ev = (id: number, ts: number, major = true) => ({
    id,
    ts,
    kind: 'major',
    ref: '',
    text: `e${id}`,
    major,
    seen: false,
  });
  it('first board: only major events of the last 30 minutes; later: every new major one', () => {
    const now = 10_000;
    const first = nextQueue(
      [ev(1, now - 60), ev(2, now - 3600), ev(3, now - 10, false)],
      null,
      now,
    );
    expect(first.queue.map((e) => e.id)).toEqual([1]);
    const next = nextQueue(
      [ev(1, now - 60), ev(2, now - 3600), ev(4, now + 5), ev(5, now + 6, false)],
      first.seen,
      now + 10,
    );
    expect(next.queue.map((e) => e.id)).toEqual([4]);
  });
});
