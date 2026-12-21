import { fireEvent, render } from '@testing-library/react';

import { SkinProvider } from '../lib/skin';
import { Picker } from './Picker';

vi.mock('../lib/material', () => ({ useMaterial: (on: boolean) => on }));

const groups = [
  { label: 'Requirement', items: [{ value: 'p1', label: 'ACME-1949 V3 launch', sub: 'current' }, { value: 'p2', label: 'Agent Hub local workspace', keywords: 'hub' }] },
  { items: [{ value: 'new', label: '+ New requirement…' }] },
];

function setup(skin: 'board-v2' | 'material3', extra = {}) {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  const onPick = vi.fn();
  const onClose = vi.fn();
  const r = render(
    <SkinProvider serverSkin={skin}>
      <Picker open anchor={anchor} title="Move to a requirement" groups={groups} onPick={onPick} onClose={onClose} {...extra} />
    </SkinProvider>,
  );
  return { ...r, onPick, onClose };
}

describe('Picker', () => {
  for (const skin of ['board-v2', 'material3'] as const) {
    it(`${skin}: the .pal.pop markup with groups, filter and pick`, () => {
      const { container, onPick, onClose, getByLabelText } = setup(skin);
      const pop = container.querySelector('.pal.pop')!;
      expect(pop.querySelector('.pop-h')).toHaveTextContent('Move to a requirement');
      expect(pop.querySelectorAll('.it')).toHaveLength(3);
      expect(!!pop.querySelector('md-ripple')).toBe(skin === 'material3');
      fireEvent.change(getByLabelText('Filter'), { target: { value: 'hub' } });
      expect([...pop.querySelectorAll('.it .itt')].map((x) => x.textContent)).toEqual(['Agent Hub local workspace']);
      fireEvent.click(pop.querySelector('.it')!);
      expect(onPick).toHaveBeenCalledWith('p2', expect.objectContaining({ value: 'p2' }));
      expect(onClose).toHaveBeenCalled();
    });
  }

  it('keyboard: arrows move, Enter picks, Esc closes; stayOpen keeps it open; extra rows for a new name', () => {
    const { container, onPick, onClose, getByLabelText } = setup('board-v2', {
      stayOpen: true,
      extra: (q: string) => (q ? [{ value: `new:${q}`, label: `+ New tag "${q}"` }] : []),
    });
    const pop = container.querySelector('.pal.pop')!;
    fireEvent.keyDown(pop, { key: 'ArrowDown' });
    expect(pop.querySelectorAll('.it')[1]).toHaveClass('on');
    fireEvent.keyDown(pop, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith('p2', expect.anything());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.change(getByLabelText('Filter'), { target: { value: 'Regression' } });
    expect(pop.querySelector('.it .itt')).toHaveTextContent('+ New tag "Regression"');
    fireEvent.keyDown(pop, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
