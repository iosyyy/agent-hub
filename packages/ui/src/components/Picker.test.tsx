import { fireEvent, render } from '@testing-library/react';

import { SkinProvider } from '../lib/skin';
import { Picker } from './Picker';

vi.mock('../lib/material', () => ({ useMaterial: (on: boolean) => on }));

const groups = [
  { label: '需求', items: [{ value: 'p1', label: 'ACME-1949 V3 上线', sub: '当前' }, { value: 'p2', label: 'Agent Hub 本地工作台', keywords: 'hub' }] },
  { items: [{ value: 'new', label: '＋ 新建需求…' }] },
];

function setup(skin: 'board-v2' | 'material3', extra = {}) {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  const onPick = vi.fn();
  const onClose = vi.fn();
  const r = render(
    <SkinProvider serverSkin={skin}>
      <Picker open anchor={anchor} title="放进需求" groups={groups} onPick={onPick} onClose={onClose} {...extra} />
    </SkinProvider>,
  );
  return { ...r, onPick, onClose };
}

describe('Picker', () => {
  for (const skin of ['board-v2', 'material3'] as const) {
    it(`${skin}: the .pal.pop markup with groups, filter and pick`, () => {
      const { container, onPick, onClose, getByLabelText } = setup(skin);
      const pop = container.querySelector('.pal.pop')!;
      expect(pop.querySelector('.pop-h')).toHaveTextContent('放进需求');
      expect(pop.querySelectorAll('.it')).toHaveLength(3);
      expect(!!pop.querySelector('md-ripple')).toBe(skin === 'material3');
      fireEvent.change(getByLabelText('Filter'), { target: { value: 'hub' } });
      expect([...pop.querySelectorAll('.it .itt')].map((x) => x.textContent)).toEqual(['Agent Hub 本地工作台']);
      fireEvent.click(pop.querySelector('.it')!);
      expect(onPick).toHaveBeenCalledWith('p2', expect.objectContaining({ value: 'p2' }));
      expect(onClose).toHaveBeenCalled();
    });
  }

  it('keyboard: arrows move, Enter picks, Esc closes; stayOpen keeps it open; extra rows for a new name', () => {
    const { container, onPick, onClose, getByLabelText } = setup('board-v2', {
      stayOpen: true,
      extra: (q: string) => (q ? [{ value: `new:${q}`, label: `＋ 新建标签「${q}」` }] : []),
    });
    const pop = container.querySelector('.pal.pop')!;
    fireEvent.keyDown(pop, { key: 'ArrowDown' });
    expect(pop.querySelectorAll('.it')[1]).toHaveClass('on');
    fireEvent.keyDown(pop, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith('p2', expect.anything());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.change(getByLabelText('Filter'), { target: { value: '回归' } });
    expect(pop.querySelector('.it .itt')).toHaveTextContent('＋ 新建标签「回归」');
    fireEvent.keyDown(pop, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
