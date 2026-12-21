import { fireEvent, render } from '@testing-library/react';
import type { ReactNode } from 'react';

import { SkinProvider } from '../lib/skin';
import { LockedValue } from './LockedValue';
import { Segmented } from './Segmented';

vi.mock('../lib/material', () => ({ useMaterial: (on: boolean) => on }));

const inSkin = (skin: 'board-v2' | 'material3', ui: ReactNode) =>
  render(<SkinProvider serverSkin={skin}>{ui}</SkinProvider>);
const items = [
  { id: 'u', label: '统一', icon: 'view_agenda' },
  { id: 's', label: '并排', icon: 'view_column' },
];

describe('Segmented', () => {
  it('board-v2: .seg with button.on, no icons; clicking another item reports it', () => {
    const onChange = vi.fn();
    const { container } = inSkin(
      'board-v2',
      <Segmented items={items} value="u" onChange={onChange} label="显示方式" />,
    );
    const seg = container.querySelector('.seg[role="group"]')!;
    expect(seg).toHaveAttribute('aria-label', '显示方式');
    expect(seg.querySelector('button.on')).toHaveTextContent('统一');
    expect(seg.querySelector('.sym')).toBeNull();
    fireEvent.click(seg.querySelectorAll('button')[1]!);
    expect(onChange).toHaveBeenCalledWith('s');
    fireEvent.click(seg.querySelector('button.on')!);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('material3: same markup, Material Symbol before the label, .sm when small', () => {
    const { container } = inSkin(
      'material3',
      <Segmented items={items} value="s" onChange={() => {}} label="显示方式" small />,
    );
    expect(container.querySelector('.seg.sm')).not.toBeNull();
    expect(container.querySelector('button.on .sym')).toHaveTextContent('view_column');
  });
});

describe('LockedValue', () => {
  it('shows the value read-only with the file-only reason in both skins', () => {
    const v2 = inSkin('board-v2', <LockedValue value="pnpm dev" />);
    expect(v2.container.querySelector('.lockv .mono')).toHaveTextContent('pnpm dev');
    expect(v2.container.querySelector('.lockv .why')).toHaveTextContent('Can only be changed in config.json');
    expect(v2.container.querySelector('input')).toBeNull();
    const m3 = inSkin(
      'material3',
      <LockedValue value="Terminal" note="只能在 ~/x/config.json 里改" />,
    );
    expect(m3.container.querySelector('.lockv .sym')).toHaveTextContent('lock');
    expect(m3.container.querySelector('.lockv .why')).toHaveTextContent('~/x/config.json');
  });
});
