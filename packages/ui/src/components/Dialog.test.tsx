import { fireEvent, render } from '@testing-library/react';

import { SkinProvider } from '../lib/skin';
import { Dialog } from './Dialog';

vi.mock('../lib/material', () => ({ useMaterial: (on: boolean) => on }));

function App({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <SkinProvider serverSkin="board-v2">
      <header id="top">
        <button id="opener">New task</button>
      </header>
      <main id="main">
        <a href="#x">Board</a>
      </main>
      <Dialog open={open} onClose={onClose} title="New task" actions={<button id="last">Create</button>}>
        <label htmlFor="t">Title</label>
        <input id="t" />
        <textarea id="b" />
      </Dialog>
      <div className="toasts" role="status" />
    </SkinProvider>
  );
}

describe('Dialog (board-v2)', () => {
  it('focuses the first field, traps Tab, makes the rest of the page inert, restores focus on close', () => {
    const onClose = vi.fn();
    const r = render(<App open={false} onClose={onClose} />, { container: document.body.appendChild(document.createElement('div')) });
    const opener = document.getElementById('opener')!;
    opener.focus();
    r.rerender(<App open onClose={onClose} />);
    const dlg = document.querySelector('[role="dialog"]')!;
    expect(dlg).toHaveAttribute('aria-modal', 'true');
    expect(document.activeElement).toBe(document.getElementById('t'));
    // Tab on the last focusable goes back to the first; Shift+Tab on the first goes to the last
    document.getElementById('last')!.focus();
    fireEvent.keyDown(document.getElementById('last')!, { key: 'Tab' });
    expect(document.activeElement).toBe(document.getElementById('t'));
    fireEvent.keyDown(document.getElementById('t')!, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(document.getElementById('last'));
    // everything outside the dialog is inert (the toast live region stays readable)
    expect(document.getElementById('top')!.closest('[inert]')).not.toBeNull();
    expect(document.getElementById('main')!.closest('[inert]')).not.toBeNull();
    expect(dlg.closest('[inert]')).toBeNull();
    expect(document.querySelector('.toasts')!.closest('[inert]')).toBeNull();
    r.rerender(<App open={false} onClose={onClose} />);
    expect(document.querySelector('[inert]')).toBeNull();
    expect(document.activeElement).toBe(opener);
    r.unmount();
  });

  it('Esc closes the dialog and does not reach window listeners (the shell would close the issue panel too)', () => {
    const onClose = vi.fn();
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    const r = render(<App open onClose={onClose} />, { container: document.body.appendChild(document.createElement('div')) });
    fireEvent.keyDown(document.getElementById('t')!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(outside).not.toHaveBeenCalled();
    window.removeEventListener('keydown', outside);
    r.unmount();
  });
});

describe.each(['board-v2', 'material3'] as const)('Dialog header (%s)', (skin) => {
  it('a header replaces the title line; the title stays the accessible name', () => {
    const r = render(
      <SkinProvider serverSkin={skin}>
        <Dialog open onClose={() => {}} title="New task" header={<nav id="crumb">Space › New task</nav>}>
          <input id="t" />
        </Dialog>
      </SkinProvider>,
    );
    expect(document.getElementById('crumb')).toHaveTextContent('Space › New task');
    const dlg = document.querySelector(skin === 'material3' ? 'md-dialog' : '[role="dialog"]')!;
    expect(dlg).toHaveAttribute('aria-label', 'New task');
    if (skin === 'material3') expect(document.querySelector('[slot="headline"] #crumb')).not.toBeNull();
    else expect(dlg.querySelector(':scope > h2')).toBeNull();
    r.unmount();
  });
});
