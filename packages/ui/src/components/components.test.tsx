import { fireEvent, render } from '@testing-library/react';
import type { ReactNode } from 'react';

import { SkinProvider } from '../lib/skin';
import { Button } from './Button';
import { Card } from './Card';
import { Chip } from './Chip';
import { Fab } from './Fab';
import { IconButton } from './IconButton';
import { LinearProgress } from './LinearProgress';
import { Menu } from './Menu';
import { Tabs } from './Tabs';

vi.mock('../lib/material', () => ({ useMaterial: (on: boolean) => on }));

const inSkin = (skin: 'board-v2' | 'material3', ui: ReactNode) => render(<SkinProvider serverSkin={skin}>{ui}</SkinProvider>);

describe('board-v2 skin renders the draft markup', () => {
  it('Button variants map to .btn / .btn.pri / .link', () => {
    const { container } = inSkin(
      'board-v2',
      <>
        <Button variant="primary">Dispatch</Button>
        <Button>Stop</Button>
        <Button variant="text">+ Link</Button>
      </>,
    );
    expect(container.querySelector('button.btn.pri')).toHaveTextContent('Dispatch');
    expect(container.querySelector('button.btn:not(.pri)')).toHaveTextContent('Stop');
    expect(container.querySelector('button.link.linkbtn')).toHaveTextContent('+ Link');
    expect(container.querySelector('md-filled-button')).toBeNull();
  });

  it('a Button says when it is pressed (board-v2) and when its popover is open (both skins)', () => {
    const v2 = inSkin(
      'board-v2',
      <>
        <Button variant="primary" pressed>
          7 days
        </Button>
        <Button pressed={false}>30 days</Button>
        <Button expanded>How</Button>
        <Button>Plain</Button>
      </>,
    );
    const [on, off, open, plain] = Array.from(v2.container.querySelectorAll('button'));
    expect(on).toHaveAttribute('aria-pressed', 'true');
    expect(off).toHaveAttribute('aria-pressed', 'false');
    expect(open).toHaveAttribute('aria-expanded', 'true');
    expect(plain).not.toHaveAttribute('aria-pressed');
    expect(plain).not.toHaveAttribute('aria-expanded');
    v2.unmount();
    const m3 = inSkin('material3', <Button expanded={false}>How</Button>);
    expect(m3.container.querySelector('md-outlined-button')).toHaveAttribute('aria-expanded', 'false');
  });

  it('a Button with href is a link', () => {
    const { container } = inSkin('board-v2', <Button href="claude://x">Open in Claude</Button>);
    expect(container.querySelector('a.btn')).toHaveAttribute('href', 'claude://x');
  });

  it('Chip is a .facet toggle', () => {
    const onClick = vi.fn();
    const { container } = inSkin('board-v2', <Chip label="h5" selected onClick={onClick} />);
    const b = container.querySelector('button.facet.on')!;
    expect(b).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(b);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('Fab is the top bar .create button, IconButton is .ibtn with a badge', () => {
    const { container } = inSkin(
      'board-v2',
      <>
        <Fab label="New task" />
        <IconButton icon="notifications" glyph="🔔" label="Notifications" badge={3} />
      </>,
    );
    expect(container.querySelector('button.create')).toHaveTextContent('+ New task');
    expect(container.querySelector('.ibtn .b')).toHaveTextContent('3');
  });

  it('LinearProgress is the .b > i bar with the tone colour', () => {
    const { container } = inSkin('board-v2', <LinearProgress value={0.71} tone="warn" />);
    const i = container.querySelector('.b > i') as HTMLElement;
    expect(i.style.width).toBe('71%');
    expect(i.style.background).toBe('var(--yellow)');
  });

  it('Tabs mark the active one and keep disabled ones as .tab.off', () => {
    const { container } = inSkin(
      'board-v2',
      <Tabs
        active="board"
        items={[
          { id: 'board', label: 'Board', href: '/' },
          { id: 'timeline', label: 'Timeline', disabled: true },
        ]}
      />,
    );
    expect(container.querySelector('a.tab.on')).toHaveTextContent('Board');
    expect(container.querySelector('span.tab.off')).toHaveTextContent('Timeline');
  });
});

describe('material3 skin renders Material Web elements', () => {
  it('Button variants map to md-*-button', () => {
    const { container } = inSkin(
      'material3',
      <>
        <Button variant="primary" icon="send">
          Dispatch
        </Button>
        <Button>Stop</Button>
        <Button variant="text">Cancel</Button>
      </>,
    );
    expect(container.querySelector('md-filled-button')).toHaveTextContent('Dispatch');
    expect(container.querySelector('md-filled-button .sym[slot="icon"]')).toHaveTextContent('send');
    expect(container.querySelector('md-outlined-button')).toHaveTextContent('Stop');
    expect(container.querySelector('md-text-button')).toHaveTextContent('Cancel');
    expect(container.querySelector('.btn')).toBeNull();
  });

  it('Chip is md-filter-chip and cancels its own toggle', () => {
    const onClick = vi.fn();
    const { container } = inSkin('material3', <Chip label="h5" onClick={onClick} />);
    const chip = container.querySelector('md-filter-chip')!;
    expect(chip.getAttribute('label')).toBe('h5');
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    chip.dispatchEvent(ev);
    expect(onClick).toHaveBeenCalledOnce();
    expect(ev.defaultPrevented).toBe(true);
  });

  it('Fab is an extended md-fab, IconButton an md-icon-button with an M3 badge', () => {
    const { container } = inSkin(
      'material3',
      <>
        <Fab label="New task" />
        <IconButton icon="notifications" label="Notifications" badge={3} />
      </>,
    );
    expect(container.querySelector('md-fab')?.getAttribute('label')).toBe('New task');
    expect(container.querySelector('md-icon-button md-icon')).toHaveTextContent('notifications');
    expect(container.querySelector('.badge-wrap .badge')).toHaveTextContent('3');
  });

  it('Card keeps the shared .card markup and adds a ripple', () => {
    const { container } = inSkin(
      'material3',
      <Card label="Tasks" selected>
        x
      </Card>,
    );
    expect(container.querySelector('.card.sel md-ripple')).not.toBeNull();
  });

  it('LinearProgress is md-linear-progress', () => {
    const { container } = inSkin('material3', <LinearProgress value={0.5} />);
    expect(container.querySelector('md-linear-progress')).not.toBeNull();
  });
});

describe('Menu rows: DOM id, tooltip, keep-open', () => {
  const items = (onSelect: () => void) => [
    { id: 'a', label: 'Theme: Dark', domId: 'themebtn', title: 'Light / dark', keepOpen: true, onSelect },
    { id: 'b', label: 'Skin: board-v2', domId: 'skinbtn', onSelect },
  ];

  it('board-v2: a keep-open row leaves the menu open, any other row closes it', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const { container } = inSkin('board-v2', <Menu open anchorId="x" items={items(onSelect)} onClose={onClose} label="More" />);
    const theme = container.querySelector('#themebtn')!;
    expect(theme).toHaveAttribute('role', 'menuitem');
    expect(theme).toHaveAttribute('title', 'Light / dark');
    fireEvent.click(theme);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(container.querySelector('#skinbtn')!);
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('material3: md-menu-item carries the id and keep-open', () => {
    const { container } = inSkin('material3', <Menu open anchorId="x" items={items(() => {})} onClose={() => {}} label="More" />);
    expect(container.querySelector('md-menu-item#themebtn')).toHaveAttribute('keep-open');
    expect(container.querySelector('md-menu-item#themebtn')).toHaveAttribute('title', 'Light / dark');
    expect(container.querySelector('md-menu-item#skinbtn')).not.toHaveAttribute('keep-open');
  });
});
