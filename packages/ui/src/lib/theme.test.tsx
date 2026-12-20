import { act, render, screen } from '@testing-library/react';

import { readTheme, THEME_KEY, ThemeProvider, useTheme } from './theme';

function Show() {
  const { theme, cycle } = useTheme();
  return (
    <button type="button" onClick={cycle}>
      {theme}
    </button>
  );
}

describe('theme', () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
  });

  it('reads the phase-1 values ("auto" = system)', () => {
    localStorage.setItem(THEME_KEY, '"auto"');
    expect(readTheme()).toBe('system');
    localStorage.setItem(THEME_KEY, '"dark"');
    expect(readTheme()).toBe('dark');
    localStorage.setItem(THEME_KEY, 'not json');
    expect(readTheme()).toBe('system');
  });

  it('cycles system -> light -> dark, persists it and sets data-theme', () => {
    render(
      <ThemeProvider>
        <Show />
      </ThemeProvider>,
    );
    const b = screen.getByRole('button');
    expect(b).toHaveTextContent('system');
    act(() => b.click());
    expect(b).toHaveTextContent('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    act(() => b.click());
    expect(b).toHaveTextContent('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('"dark"');
    act(() => b.click());
    expect(b).toHaveTextContent('system');
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(localStorage.getItem(THEME_KEY)).toBe('"auto"');
  });
});
