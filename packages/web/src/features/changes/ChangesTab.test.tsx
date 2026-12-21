import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { renderUi, stubApi } from '../workspace-tabs/test-utils';
import type { ReviewComment } from '../workspace-tabs/types';
import { ChangesTab } from './ChangesTab';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const WID = 'w_r_hub12a';
const B = `/api/v2/workspaces/${WID}`;
const files = {
  base: 'main',
  base_ref: 'origin/main',
  files: [
    { path: 'web/js/views/panel.js', old_path: null, status: 'M', adds: 2, dels: 1, binary: false },
    { path: 'tests/test_writes.py', old_path: null, status: 'A', adds: 1, dels: 0, binary: false },
  ],
};
const panelDiff = {
  path: 'web/js/views/panel.js',
  binary: false,
  too_large: false,
  hunks: [
    {
      header: '@@ -1,2 +1,3 @@',
      lines: [
        { t: ' ', a: 1, b: 1, text: 'const a = 1;' },
        { t: '-', a: 2, b: null, text: 'old();' },
        { t: '+', a: null, b: 2, text: 'neu();' },
        { t: '+', a: null, b: 3, text: 'more();' },
      ],
    },
  ],
};

function setup(via: 'run' | 'copy' = 'run') {
  let comments: ReviewComment[] = [];
  const api = stubApi({
    [`GET ${B}/diff`]: files,
    [`GET ${B}/diff?file=web%2Fjs%2Fviews%2Fpanel.js&context=3`]: panelDiff,
    [`GET ${B}/diff?file=tests%2Ftest_writes.py&context=3`]: {
      path: 'tests/test_writes.py',
      binary: false,
      too_large: false,
      hunks: [],
    },
    [`GET ${B}/comments`]: () => ({ comments }),
    [`POST ${B}/comments`]: ({ body }) => {
      const b = body as { path: string; line: number; side: 'new' | 'old'; text: string };
      const c = {
        id: `rc_${comments.length}`,
        wid: WID,
        quote: '',
        sent: false,
        sent_at: null,
        created_at: 1,
        ...b,
      };
      comments = [...comments, c];
      return { ok: true, comment: c };
    },
    [`POST ${B}/review/send`]: () => {
      const n = comments.filter((c) => !c.sent).length;
      comments = comments.map((c) => ({ ...c, sent: true }));
      return {
        ok: true,
        via,
        sent: n,
        text: 'Code review comments (1 in all):\n\n1. web/js/views/panel.js:3\n   Comment: Add a test\n',
      };
    },
  });
  return api;
}

/** The tree opens the first file (tests/…); the cases below look at panel.js. */
async function openPanel() {
  fireEvent.click(await screen.findByTitle('web/js/views/panel.js'));
}

describe('ChangesTab', () => {
  beforeEach(() => localStorage.clear()); // the unified / split choice is remembered
  afterEach(() => vi.unstubAllGlobals());

  it('board-v2: tree, unified diff, line comment, send review to the run', async () => {
    const api = setup('run');
    const { container } = renderUi(<ChangesTab issueId="i_hub12" workspaceId={WID} />);
    expect(
      await screen.findByText('This file has no text changes (maybe only permissions changed, or it is empty).'),
    ).toBeInTheDocument();
    await openPanel();
    await screen.findByText('const a = 1;');
    expect(container.querySelector('.tbar .m')).toHaveTextContent(
      'Compared with origin/main · 2 files +3 −1',
    );
    expect(container.querySelector('.ftree .ft-file.on .nm')).toHaveTextContent('panel.js');
    expect(container.querySelectorAll('.dtab tr.add')).toHaveLength(2);
    expect(container.querySelector('.dtab tr.del td.mk')).toHaveTextContent('-');
    // send is off until there is a comment
    expect(screen.getByRole('button', { name: 'Send review' })).toBeDisabled();

    // click the new line 3 -> comment box under it
    const row = screen.getByText('more();').closest('tr')!;
    fireEvent.click(row.querySelectorAll('td.ln')[1]!);
    expect(row).toHaveClass('sel');
    const box = container.querySelector('.cbox')!;
    fireEvent.change(within(box as HTMLElement).getByLabelText('Review comment'), {
      target: { value: 'Add a test' },
    });
    fireEvent.click(within(box as HTMLElement).getByRole('button', { name: 'Save comment' }));
    await waitFor(() => expect(container.querySelector('.cmt .who')).not.toBeNull());
    expect(api.calls.find((c) => c.method === 'POST' && c.url.endsWith('/comments'))?.body).toEqual(
      {
        path: 'web/js/views/panel.js',
        line: 3,
        side: 'new',
        text: 'Add a test',
      },
    );
    expect(container.querySelector('.cmt .who')).toHaveTextContent('You · line 3 · not sent');
    expect(container.querySelector('.ft-file.on .ft-c')).toHaveTextContent('1');

    // send review: dialog with an optional note, then the run gets it
    fireEvent.click(await screen.findByRole('button', { name: 'Send review (1)' }));
    const dlg = await screen.findByRole('dialog', { name: 'Send review comments' });
    fireEvent.change(within(dlg).getByLabelText('More details (optional)'), {
      target: { value: 'Run the tests after the change' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Send to the agent' }));
    await screen.findByText('Sent to the agent (1 comments)');
    expect(api.calls.find((c) => c.url.endsWith('/review/send'))?.body).toEqual({
      extra: 'Run the tests after the change',
    });
    await waitFor(() => expect(container.querySelector('.cmt')).toHaveClass('sent'));
  });

  it('a deleted line anchors on the old side; Esc closes the box', async () => {
    setup();
    const { container } = renderUi(<ChangesTab issueId="i" workspaceId={WID} />);
    await openPanel();
    const del = (await screen.findByText('old();')).closest('tr')!;
    fireEvent.click(del.querySelector('td.ln')!);
    expect(container.querySelector('.cbox textarea')).toHaveAttribute(
      'placeholder',
      'Comment on Line 2 (old version) (this line is included when it is sent to the agent)',
    );
    fireEvent.keyDown(container.querySelector('.cbox')!, { key: 'Escape' });
    expect(container.querySelector('.cbox')).toBeNull();
  });

  it('split view puts old and new side by side; a session the hub cannot message gets a copy dialog', async () => {
    setup('copy');
    const { container } = renderUi(<ChangesTab issueId="i" workspaceId={WID} />);
    await openPanel();
    await screen.findByText('const a = 1;');
    fireEvent.click(screen.getByRole('button', { name: 'Split' }));
    const t = container.querySelector('table.dtab.split')!;
    const pair = within(t as HTMLElement)
      .getByText('old();')
      .closest('tr')!;
    expect(pair.querySelector('td.code.del')).toHaveTextContent('old();');
    expect(pair.querySelector('td.code.add')).toHaveTextContent('neu();');
    expect(
      within(t as HTMLElement)
        .getByText('more();')
        .closest('tr')!
        .querySelector('td.ln.e'),
    ).not.toBeNull();
    // comment on the right side, then send -> copy dialog
    fireEvent.click(
      within(t as HTMLElement)
        .getByText('more();')
        .closest('tr')!
        .querySelectorAll('td.ln')[1]!,
    );
    fireEvent.change(container.querySelector('.cbox textarea')!, { target: { value: 'Add a test' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save comment' })));
    fireEvent.click(await screen.findByRole('button', { name: 'Send review (1)' }));
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Send review comments' })).getByRole('button', {
        name: 'Send to the agent',
      }),
    );
    const copy = await screen.findByRole('dialog', { name: 'Copy to Claude' });
    expect(within(copy).getByLabelText('Text to copy')).toHaveValue(
      'Code review comments (1 in all):\n\n1. web/js/views/panel.js:3\n   Comment: Add a test\n',
    );
  });

  it('one labelled line-number button per row (the new line, or the old one for a deleted line)', async () => {
    setup();
    const { container } = renderUi(<ChangesTab issueId="i" workspaceId={WID} />);
    await openPanel();
    await screen.findByText('const a = 1;');
    for (const tr of container.querySelectorAll('.dtab tr.add, .dtab tr.del, .dtab tr.eq')) {
      expect(tr.querySelectorAll('td.ln[role="button"]')).toHaveLength(1);
    }
    expect(screen.getByRole('button', { name: 'Write a review comment on line 3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Write a review comment on old version line 2' })).toBeInTheDocument();
  });

  it('a very long diff shows its first 2000 lines and folds the rest behind Show anyway', async () => {
    const big = {
      path: 'web/js/views/panel.js',
      binary: false,
      too_large: false,
      hunks: [
        {
          header: '@@ -0,0 +1,2500 @@',
          lines: Array.from({ length: 2500 }, (_, k) => ({
            t: '+',
            a: null,
            b: k + 1,
            text: `line ${k + 1}`,
          })),
        },
      ],
    };
    stubApi({
      [`GET ${B}/diff`]: files,
      [`GET ${B}/diff?file=web%2Fjs%2Fviews%2Fpanel.js&context=3`]: big,
      [`GET ${B}/diff?file=tests%2Ftest_writes.py&context=3`]: {
        path: 'tests/test_writes.py',
        binary: false,
        too_large: false,
        hunks: [],
      },
      [`GET ${B}/comments`]: { comments: [] },
    });
    const { container } = renderUi(<ChangesTab issueId="i" workspaceId={WID} />);
    await openPanel();
    await screen.findByText('line 1');
    expect(container.querySelectorAll('.dtab tr.add')).toHaveLength(2000);
    expect(screen.queryByText('line 2001')).toBeNull();
    expect(container.querySelector('.dfile')).toHaveTextContent('500 more lines not shown');
    fireEvent.click(screen.getByRole('button', { name: 'Show anyway' }));
    await screen.findByText('line 2500');
    expect(container.querySelectorAll('.dtab tr.add')).toHaveLength(2500);
  }, 20_000); // renders 2000+ diff lines: ~2 s alone, over 5 s when the machine is busy

  it('material3 renders the same containers with Material elements', async () => {
    setup();
    const { container } = renderUi(<ChangesTab issueId="i" workspaceId={WID} />, 'material3');
    await openPanel();
    await screen.findByText('const a = 1;');
    expect(container.querySelector('.seg.sm')).not.toBeNull();
    expect(container.querySelector('md-filled-button')).toHaveTextContent('Send review');
    expect(container.querySelector('.ft-dir .sym')).toHaveTextContent('folder_open');
    expect(container.querySelector('.ft-file md-ripple')).not.toBeNull();
  });
});
