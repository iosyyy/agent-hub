import { ThemeProvider } from '@agent-hub/ui';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { DANMAKU_KEY } from '@/features/danmaku/pref';
import { useUrlState } from '@/lib/url-state';
import { Wrap } from '@/test-utils';

import { TopBar } from './TopBar';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
const switchLang = vi.fn();
vi.mock('@/features/settings/useSwitchLang', () => ({
  useSwitchLang: () => ({ mutate: switchLang, isPending: false }),
}));

function bar(skin: 'board-v2' | 'material3') {
  return render(
    <Wrap skin={skin}>
      <ThemeProvider>
        <TopBar unread={3} bellOpen={false} onBell={() => {}} onNew={() => {}} onSearch={() => {}} />
      </ThemeProvider>
    </Wrap>,
  );
}
const IDS = ['langbtn', 'themebtn', 'skinbtn', 'dmbtn'];

describe('top bar (board R1): the bell and a "⋯" menu', () => {
  beforeEach(() => {
    switchLang.mockClear();
    window.history.replaceState(null, '', '/');
    act(() => useUrlState.getState().syncFromUrl());
  });

  it('board-v2: language, theme, skin and banners are rows of the menu, with the old buttons\' ids', () => {
    const { container } = bar('board-v2');
    // right of the search: New task, the bell, the menu button; the four option buttons are gone from the bar
    expect([...container.querySelectorAll('.top > :not(.navbtn):not(.brand):not(.gsearch)')].map((e) => e.id || e.className)).toEqual([
      'create',
      'bellbtn',
      'morewrap',
    ]);
    expect(container.querySelector('.top .opt-ic')).toBeNull();
    for (const id of IDS) expect(container.querySelector(`#${id}`)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const menu = screen.getByRole('menu', { name: 'More' });
    expect([...menu.querySelectorAll('[role=menuitem]')].map((e) => e.id)).toEqual(IDS);
    expect([...menu.querySelectorAll('[role=menuitem]')].map((e) => e.textContent)).toEqual([
      'Language: English',
      'Theme: System',
      'Skin: board-v2',
      'Banners on',
    ]);
    // theme and banners are toggles: the menu stays open and shows the new state
    fireEvent.click(container.querySelector('#themebtn')!);
    expect(container.querySelector('#themebtn')).toHaveTextContent('Theme: Light');
    expect(document.documentElement.dataset.theme).toBe('light');
    fireEvent.click(container.querySelector('#dmbtn')!);
    expect(container.querySelector('#dmbtn')).toHaveTextContent('Banners off');
    expect(localStorage.getItem(DANMAKU_KEY)).toBe('false');
    // language and skin act and close it
    fireEvent.click(container.querySelector('#langbtn')!);
    expect(switchLang).toHaveBeenCalledWith('zh');
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(container.querySelector('#skinbtn')!);
    expect(useUrlState.getState().skin).toBe('material3');
  });

  it('board-v2: Esc closes the menu without reaching the page', () => {
    bar('board-v2');
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => void document.dispatchEvent(esc));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(esc.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('material3: the same four rows in an md-menu anchored to the button', () => {
    const { container } = bar('material3');
    expect(container.querySelector('.top .opt-ic')).toBeNull();
    const btn = container.querySelector('md-icon-button#morebtn')!;
    expect(btn).toHaveAttribute('aria-label', 'More');
    const menu = container.querySelector('md-menu.moremenu')!;
    expect(menu).toHaveAttribute('anchor', 'morebtn');
    expect([...menu.querySelectorAll('md-menu-item')].map((e) => e.id)).toEqual(IDS);
    expect(menu.querySelector('#langbtn')).toHaveTextContent('Language: English');
    expect(menu.querySelector('#themebtn')).toHaveAttribute('keep-open');
    expect(menu.querySelector('#skinbtn')).not.toHaveAttribute('keep-open');
    fireEvent.click(menu.querySelector('#skinbtn')!);
    expect(useUrlState.getState().skin).toBe('board-v2');
  });
});
