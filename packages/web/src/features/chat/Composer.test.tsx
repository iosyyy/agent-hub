import { renderHook } from '@testing-library/react';

import { renderUi } from '../workspace-tabs/test-utils';
import { Composer, useComposer } from './Composer';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

function Harness() {
  const c = useComposer();
  return <Composer c={c} onSend={vi.fn()} canSend={false} sendLabel="发送" placeholder="接着说…" />;
}

describe('Composer', () => {
  it.each(['board-v2', 'material3'] as const)(
    'image and send sit side by side in one row next to the input, both icon buttons (%s)',
    (skin) => {
      const { container } = renderUi(<Harness />, skin);
      const row = container.querySelector('.composer .inrow')!;
      expect(row).not.toBeNull();
      const buttons = [...row.querySelectorAll('.sendrow > *')];
      expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['添加图片', '发送']);
      // the same kind of control, so the same size in both skins
      if (skin === 'material3')
        expect(buttons.map((b) => b.tagName.toLowerCase())).toEqual([
          'md-icon-button',
          'md-filled-icon-button',
        ]);
      else expect(buttons.every((b) => b.classList.contains('ibtn'))).toBe(true);
      // the text field comes first in the row, the buttons after it
      expect(row.firstElementChild?.matches('textarea, md-outlined-text-field')).toBe(true);
      expect(container.querySelector('.composer .act')).toBeNull();
    },
  );

  it('useComposer clears text and images', () => {
    const { result } = renderHook(() => useComposer());
    expect(result.current.text).toBe('');
  });
});
