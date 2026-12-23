import { fireEvent, screen, within } from '@testing-library/react';

import type { PickRequest, Shell } from '@/components/shell-context';
import { ShellContext } from '@/components/shell-context';
import { projectName } from '@/lib/board';
import { ONEOFF_ID } from '@/lib/inbox';

import { renderUi, stubApi } from '../features/workspace-tabs/test-utils';
import { InboxView } from './InboxView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/inbox',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

type Api = ReturnType<typeof stubApi>;

/** Six unsorted tasks: three suggested into one requirement, one into a new one, the folded one-off runs, one
 *  with nothing; and one task the hub filed itself. */
function seed(api: Api) {
  const b = api.board;
  const live = b.issues.filter((i) => !i.archived);
  const picked = live.slice(0, 7);
  for (const i of live.slice(7)) if (!i.project_id) i.archived = true;
  picked.forEach((i, n) => {
    i.project_id = null;
    i.title = `Task ${n}`;
    i.last_at = b.now - (n + 1) * 3600;
    i.repo = n === 3 ? '' : 'agent-hub';
    i.membership = { source: 'inbox', evidence: '', locked: false };
    i.space = undefined;
  });
  const ids = picked.map((i) => i.id);
  const p = b.projects[0]!;
  const fold = picked[4]!;
  fold.id = ONEOFF_ID;
  fold.collapsed = { count: 12 };
  ids[4] = ONEOFF_ID;
  const filed = picked[6]!;
  filed.project_id = b.projects[1]!.id;
  filed.title = 'Filed task';
  filed.membership = {
    source: 'ai',
    evidence: 'Filed by AI: same branch',
    locked: false,
    filed_at: b.now - 60,
  };
  b.inbox_suggestions = [
    ...[0, 1, 2].map((n) => ({
      issue_id: ids[n]!,
      project_id: p.id,
      evidence: `AI: reason ${n}`,
      source: 'ai' as const,
      action: 'project' as const,
      ...(n < 2 ? { confidence: 'high' as const } : {}),
    })),
    {
      issue_id: ids[3]!,
      project_id: '',
      evidence: 'AI: new',
      source: 'ai',
      action: 'new',
      new_title: 'Desktop cleanup',
    },
    {
      issue_id: ONEOFF_ID,
      project_id: '',
      evidence: 'No branch, no follow-up · last 7 days',
      action: 'archive',
      confidence: 'high',
    },
  ];
  b.inbox_ai = {
    state: 'done',
    at: b.now - 2 * 86400 - 30,
    finished_at: b.now - 2 * 86400,
    cost: 0.23,
    count: 9,
    suggested: 4,
  };
  return { ids, p, filed };
}

const ROUTES = {
  'POST /api/v2/inbox/classify': { ok: true, started: true, message: 'AI started sorting 6 tasks' },
  'POST /api/v2/inbox/accept': { ok: true },
  'POST /api/v2/inbox/autofile/undo': { ok: true, undone: true },
  'POST /api/v2/projects': { ok: true, project_id: 'p_new' },
};
const writes = (api: Api) =>
  api.calls
    .filter((x) => x.method !== 'GET')
    .map((x) => `${x.method} ${x.url.split('?')[0]} ${JSON.stringify(x.body)}`);
const groupOf = (name: RegExp | string) => screen.getByRole('region', { name });
const rowOf = (title: string) => screen.getByText(title).closest('.ibx-r') as HTMLElement;

function setup(skin: 'board-v2' | 'material3' = 'board-v2') {
  const routes: Record<string, object> = { ...ROUTES };
  const api = stubApi(routes);
  const seeded = seed(api);
  // every unsorted task can be patched (the stub keeps the routes object, so these count)
  for (const id of seeded.ids)
    routes[`PATCH /api/v2/issues/${encodeURIComponent(id)}`] = { ok: true };
  const picks: PickRequest[] = [];
  const shell: Shell = {
    openNew: vi.fn(),
    openProject: vi.fn(),
    openPalette: vi.fn(),
    openHelp: vi.fn(),
    openDispatch: vi.fn(),
    openHandover: vi.fn(),
    openDoc: vi.fn(),
    pick: (r) => picks.push(r),
    fixture: false,
  };
  const view = renderUi(
    <ShellContext.Provider value={shell}>
      <InboxView />
    </ShellContext.Provider>,
    skin,
  );
  return { api, ...seeded, picks, shell, view };
}

describe('Unsorted (design R2)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows the count, the last AI run, three tabs and one group per destination', async () => {
    const { p } = setup();
    await screen.findByText('Task 0');
    const head = screen.getByRole('heading', { name: /Unsorted/ }).closest('.head') as HTMLElement;
    expect(within(head).getByRole('heading')).toHaveTextContent('Unsorted6');
    expect(within(head).getByText(/^Last AI sort .* · \$0\.23$/)).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((x) => x.textContent)).toEqual([
      'With suggestion 5',
      'No suggestion 1',
      'Filed by AI 1',
    ]);
    const groups = screen.getAllByRole('region').map((g) => g.getAttribute('aria-label'));
    expect(groups).toEqual([
      `Add to "${projectName(p)}"`,
      'New requirement "Desktop cleanup"',
      'Archive · Codex one-off runs',
    ]);
    const first = groupOf(`Add to "${projectName(p)}"`);
    expect(within(first).getByText('3 tasks')).toBeInTheDocument();
    expect(first.querySelectorAll('.ibx-r')).toHaveLength(3);
    // a row: title, agent · repo · age, the destination as a chip (the evidence in its tooltip), one button and ⋯
    const row = rowOf('Task 0');
    expect(row.querySelector('.ibx-s')).toHaveTextContent(/agent-hub · 1 h ago$/);
    expect(row.querySelector('.ibx-chip')).toHaveTextContent(`→ ${projectName(p)}`);
    expect(row.querySelector('.ibx-chip')).toHaveAttribute('title', 'AI: reason 0');
    expect(within(row).getByText('High confidence')).toBeInTheDocument();
    expect(within(rowOf('Task 2')).queryByText('High confidence')).toBeNull();
    expect(
      within(row)
        .getAllByRole('button')
        .map((x) => x.textContent),
    ).toEqual(['✓ Confirm', '⋯']);
    // the folded one-off runs: one row that stands for all of them
    const fold = groupOf('Archive · Codex one-off runs');
    expect(within(fold).getByText('12 tasks')).toBeInTheDocument();
    const foldRow = rowOf('12 one-off Codex runs');
    expect(foldRow.querySelector('.ibx-s')).toHaveTextContent(
      'No branch, no follow-up · last 7 days',
    );
    expect(foldRow.querySelector('.ibx-chip')).toHaveTextContent('→ Archive');
    expect(rowOf('Task 3').querySelector('.ibx-s')).toHaveTextContent(/no repo/);
  });

  it('confirms one row, a whole group, a new requirement and an archive', async () => {
    const { api, ids, p } = setup();
    await screen.findByText('Task 0');
    fireEvent.click(within(rowOf('Task 0')).getByRole('button', { name: '✓ Confirm' }));
    await vi.waitFor(() =>
      expect(writes(api)).toEqual([
        `POST /api/v2/inbox/accept ${JSON.stringify({ issue_id: ids[0], project_id: p.id })}`,
      ]),
    );
    api.calls.length = 0;
    fireEvent.click(
      within(groupOf(`Add to "${projectName(p)}"`)).getByRole('button', { name: 'Confirm all' }),
    );
    await vi.waitFor(() => expect(writes(api)).toHaveLength(3));
    expect(writes(api).map((w) => JSON.parse(w.slice(w.indexOf('{'))).issue_id)).toEqual(
      ids.slice(0, 3),
    );
    api.calls.length = 0;
    // "New requirement": the requirement is made with the suggested name, then the task goes in
    fireEvent.click(within(rowOf('Task 3')).getByRole('button', { name: '✓ Confirm' }));
    await vi.waitFor(() =>
      expect(writes(api)).toEqual([
        `POST /api/v2/projects ${JSON.stringify({ title: 'Desktop cleanup' })}`,
        `POST /api/v2/inbox/accept ${JSON.stringify({ issue_id: ids[3], project_id: 'p_new' })}`,
      ]),
    );
    api.calls.length = 0;
    fireEvent.click(
      within(rowOf('12 one-off Codex runs')).getByRole('button', { name: '✓ Confirm' }),
    );
    await vi.waitFor(() =>
      expect(writes(api)).toEqual([
        `PATCH /api/v2/issues/${ONEOFF_ID} ${JSON.stringify({ archived: true })}`,
      ]),
    );
  });

  it('selects rows (shift for a range, the group box for all) and acts on them from the bulk bar', async () => {
    const { api, ids, picks } = setup();
    await screen.findByText('Task 0');
    expect(screen.queryByRole('toolbar')).toBeNull();
    const box = (title: string) => screen.getByRole('checkbox', { name: `Select ${title}` });
    fireEvent.click(box('Task 0'));
    expect(within(screen.getByRole('toolbar')).getByText('1 selected')).toBeInTheDocument();
    // shift-click: everything from the last ticked row to this one, across groups
    fireEvent.click(box('Task 3'), { shiftKey: true });
    expect(within(screen.getByRole('toolbar')).getByText('4 selected')).toBeInTheDocument();
    expect(rowOf('Task 2')).toHaveClass('sel');
    const all = screen.getAllByRole('checkbox', {
      name: /^Select all in "Add to/,
    })[0] as HTMLInputElement;
    expect(all.checked).toBe(true);
    fireEvent.click(all); // clears the group
    expect(within(screen.getByRole('toolbar')).getByText('1 selected')).toBeInTheDocument();
    fireEvent.click(box('Task 1'));
    expect(all.indeterminate).toBe(true);
    fireEvent.click(all); // a partly ticked group: tick the rest
    expect(within(screen.getByRole('toolbar')).getByText('4 selected')).toBeInTheDocument();
    // Move to requirement…: one picker, then every selected task goes there
    fireEvent.click(
      within(screen.getByRole('toolbar')).getByRole('button', { name: 'Move to requirement…' }),
    );
    expect(picks).toHaveLength(1);
    expect(picks[0]!.title).toBe('Move to a requirement');
    const target = api.board.projects[2]!.id;
    picks[0]!.onPick(target, { value: target, label: '' });
    await vi.waitFor(() => expect(writes(api)).toHaveLength(4));
    expect(writes(api)).toEqual(
      [ids[0], ids[1], ids[2], ids[3]].map(
        (id) => `POST /api/v2/inbox/accept ${JSON.stringify({ issue_id: id, project_id: target })}`,
      ),
    );
    await vi.waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull()); // the selection is cleared
  });

  it('bulk bar: Confirm suggestions applies each row its own suggestion; Archive archives', async () => {
    const { api: api2, ids, p } = setup();
    const s2 = { ids };
    await screen.findByText('Task 0');
    const box = (title: string) => screen.getByRole('checkbox', { name: `Select ${title}` });
    fireEvent.click(box('Task 0'));
    fireEvent.click(box('12 one-off Codex runs'));
    fireEvent.click(
      within(screen.getByRole('toolbar')).getByRole('button', { name: 'Confirm suggestions' }),
    );
    await vi.waitFor(() =>
      expect(writes(api2)).toEqual([
        `POST /api/v2/inbox/accept ${JSON.stringify({ issue_id: s2.ids[0], project_id: p.id })}`,
        `PATCH /api/v2/issues/${ONEOFF_ID} ${JSON.stringify({ archived: true })}`,
      ]),
    );
    api2.calls.length = 0;
    fireEvent.click(box('Task 1'));
    fireEvent.click(box('Task 2'));
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: 'Archive' }));
    await vi.waitFor(() => expect(writes(api2)).toHaveLength(2));
    expect(
      writes(api2).every(
        (w) => w.startsWith('PATCH /api/v2/issues/') && w.endsWith('{"archived":true}'),
      ),
    ).toBe(true);
  });

  it('the ⋯ menu: pick another requirement, new requirement, archive', async () => {
    const { picks, shell } = setup();
    await screen.findByText('Task 0');
    fireEvent.click(within(rowOf('Task 0')).getByRole('button', { name: 'More actions' }));
    expect(picks[0]!.groups[0]!.items.map((x) => x.label)).toEqual([
      'Pick another requirement',
      'New requirement',
      'Archive',
    ]);
    picks[0]!.onPick('other', { value: 'other', label: '' });
    expect(picks[1]!.title).toBe('Move to a requirement'); // the requirement picker of that task
    picks[0]!.onPick('new', { value: 'new', label: '' });
    expect(shell.openProject).toHaveBeenCalledTimes(1);
  });

  it('No suggestion: one Move button per row; Filed by AI: Undo', async () => {
    const { api, picks, filed } = setup();
    await screen.findByText('Task 0');
    fireEvent.click(screen.getByRole('tab', { name: 'No suggestion 1' }));
    const row = rowOf('Task 5');
    expect(row.querySelector('.ibx-chip')).toBeNull();
    expect(
      within(row)
        .getAllByRole('button')
        .map((x) => x.textContent),
    ).toEqual(['Move to requirement…', '⋯']);
    fireEvent.click(within(row).getByRole('button', { name: 'More actions' }));
    expect(picks[0]!.groups[0]!.items.map((x) => x.label)).toEqual(['New requirement', 'Archive']);
    fireEvent.click(within(row).getByRole('button', { name: 'Move to requirement…' }));
    expect(picks[1]!.title).toBe('Move to a requirement');
    // a selection on this tab has no suggestion to confirm
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Task 5' }));
    expect(
      within(screen.getByRole('toolbar')).getByRole('button', { name: 'Confirm suggestions' }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole('tab', { name: 'Filed by AI 1' }));
    expect(screen.queryByRole('toolbar')).toBeNull(); // switching tabs drops the selection
    const f = rowOf('Filed task');
    expect(f.querySelector('.ibx-chip')).toHaveTextContent(
      `→ ${projectName(api.board.projects[1])}`,
    );
    expect(f.querySelector('.ibx-chip')).toHaveAttribute('title', 'Filed by AI: same branch');
    expect(f.querySelector('input[type="checkbox"]')).toBeNull();
    fireEvent.click(within(f).getByRole('button', { name: 'Undo' }));
    await vi.waitFor(() =>
      expect(writes(api)).toEqual([
        `POST /api/v2/inbox/autofile/undo ${JSON.stringify({ issue_id: filed.id })}`,
      ]),
    );
  });

  it('starts an AI pass, and renders in the Material skin', async () => {
    const { api, view } = setup('material3');
    await screen.findByText('Task 0');
    expect(view.container.querySelectorAll('.ibx-g')).toHaveLength(3);
    expect(view.container.querySelector('md-tabs')).not.toBeNull();
    const sort = view.container.querySelector('md-filled-button') as HTMLElement;
    expect(sort).toHaveTextContent('Sort with AI');
    fireEvent.click(sort);
    await vi.waitFor(() =>
      expect(api.calls.some((x) => x.method === 'POST' && x.url.includes('/inbox/classify'))).toBe(
        true,
      ),
    );
  });

  it('with nothing unsorted it says so', async () => {
    const api = stubApi({});
    for (const i of api.board.issues) if (!i.project_id) i.archived = true;
    api.board.inbox_suggestions = [];
    renderUi(<InboxView />);
    expect(await screen.findByText('No unsorted tasks')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Unsorted/ })).toHaveTextContent('Unsorted0');
  });
});
