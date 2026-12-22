import { fireEvent, screen, within } from '@testing-library/react';

import { useUrlState } from '@/lib/url-state';

import { renderUi, stubApi } from '../features/workspace-tabs/test-utils';
import { ListView } from './ListView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/list',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));
vi.mock('@/features/chat/BoardChat', () => ({ BoardChat: () => null }));
vi.mock('./IssuePanel', () => ({ IssuePanel: () => null }));

describe.each(['board-v2', 'material3'] as const)('List view · %s', (skin) => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useUrlState.setState({ issue: '' });
  });

  it('shows the task key with its type icon as a link, and at most two tags plus "+N"', async () => {
    const api = stubApi({});
    const b = api.board;
    const [a, c, d] = b.issues.filter((i) => !i.archived);
    Object.assign(a!, { key: '', space: 'HUB', seq: 12, title: 'Keyed by its space', type: 'bug' });
    Object.assign(c!, {
      key: 'ACME-7',
      space: undefined,
      seq: undefined,
      title: 'Keyed by its ticket',
    });
    Object.assign(d!, {
      key: '',
      space: undefined,
      seq: undefined,
      num: 0,
      title: 'No key at all',
    });
    b.tags = ['One', 'Two', 'Three', 'Four'].map((name, n) => ({
      id: `t${n}`,
      name,
      color: '#579dff',
      count: 1,
    }));
    a!.tags = ['t0', 't1', 't2', 't3'];
    c!.tags = ['t0', 't1'];
    renderUi(<ListView />, skin);
    const row = (await screen.findByText('Keyed by its space')).closest('tr') as HTMLElement;
    const key = within(row).getByRole('link', { name: 'HUB-12 Keyed by its space' });
    expect(key).toHaveTextContent('HUB-12');
    expect(key).toHaveAttribute('href', `/issue?id=${a!.id}`);
    expect(key.closest('td')).toHaveClass('c-key');
    expect(key.closest('td')!.querySelector('.ty')).toHaveAttribute('aria-label', 'bug');
    // tags: two chips, the rest behind "+2" (named in its tooltip)
    const tags = row.querySelector('.c-tags')!;
    expect([...tags.querySelectorAll('.tag')].map((x) => x.textContent)).toEqual([
      'One',
      'Two',
      '+2',
    ]);
    expect(tags.querySelector('.more')).toHaveAttribute('title', 'Three, Four');
    const two = screen.getByText('Keyed by its ticket').closest('tr') as HTMLElement;
    expect(within(two).getByRole('link', { name: /^ACME-7/ })).toBeInTheDocument();
    expect(two.querySelectorAll('.c-tags .tag')).toHaveLength(2);
    expect(two.querySelector('.c-tags .more')).toBeNull();
    // a row that has no ID keeps the dash, with no link
    const none = screen.getByText('No key at all').closest('tr') as HTMLElement;
    expect(none.querySelector('.c-key')).toHaveTextContent('—');
    expect(none.querySelector('.c-key a')).toBeNull();
    // a plain click on the key opens the task here; ⌘-click is left to the browser (a new tab)
    fireEvent.click(key, { metaKey: true });
    expect(useUrlState.getState().issue).toBe('');
    fireEvent.click(key);
    expect(useUrlState.getState().issue).toBe(a!.id);
  });
});
