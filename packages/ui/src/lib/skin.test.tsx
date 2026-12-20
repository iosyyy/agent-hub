import { render, screen } from '@testing-library/react';

import { DEFAULT_SKIN, resolveSkin, SkinProvider, useSkin } from './skin';

vi.mock('./material', () => ({ useMaterial: (on: boolean) => on }));

function Show() {
  return <span data-testid="skin">{useSkin()}</span>;
}

describe('resolveSkin', () => {
  it('prefers the ?skin= preview, then the server, then material3 (the default since 2026-12-20)', () => {
    expect(resolveSkin('material3', 'board-v2')).toBe('material3');
    expect(resolveSkin(null, 'material3')).toBe('material3');
    expect(resolveSkin('', undefined)).toBe(DEFAULT_SKIN);
    expect(DEFAULT_SKIN).toBe('material3');
    expect(resolveSkin(null, 'board-v2')).toBe('board-v2'); // board-v2 stays selectable
  });

  it('ignores unknown names', () => {
    expect(resolveSkin('neon', 'material3')).toBe('material3');
    expect(resolveSkin('neon', 'also-bad')).toBe('material3');
  });
});

describe('SkinProvider', () => {
  afterEach(() => {
    delete document.documentElement.dataset.skin;
    delete document.documentElement.dataset.serverSkin;
  });

  it('stamps <html data-skin> with the chosen skin', () => {
    render(
      <SkinProvider serverSkin="material3">
        <Show />
      </SkinProvider>,
    );
    expect(screen.getByTestId('skin')).toHaveTextContent('material3');
    expect(document.documentElement.dataset.skin).toBe('material3');
  });

  it('falls back to the skin the server stamped on <html> while the board loads', () => {
    document.documentElement.dataset.serverSkin = 'material3';
    render(
      <SkinProvider>
        <Show />
      </SkinProvider>,
    );
    expect(screen.getByTestId('skin')).toHaveTextContent('material3');
  });

  it('a URL preview wins over the server', () => {
    render(
      <SkinProvider serverSkin="material3" urlSkin="board-v2">
        <Show />
      </SkinProvider>,
    );
    expect(screen.getByTestId('skin')).toHaveTextContent('board-v2');
  });
});
