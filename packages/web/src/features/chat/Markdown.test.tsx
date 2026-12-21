import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ChatImages } from './ChatImages';
import { Markdown, parseBlocks, safeHref, safeImg } from './Markdown';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('Markdown', () => {
  it('renders headings, emphasis, code, lists, tables, quotes and links as elements', () => {
    const md = [
      '## Root cause',
      '',
      'The **config** picks the *currency* by `index` ~~always~~.',
      '',
      '- one',
      '- two',
      '  - nested',
      '1. first',
      '2. second',
      '',
      '> quoted line',
      '',
      '| a | b |',
      '|---|--:|',
      '| 1 | 2 |',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      'See [the docs](https://example.com/docs) or https://example.com/x.',
    ].join('\n');
    const { container } = render(<Markdown text={md} />);
    expect(container.querySelector('h4')).toHaveTextContent('Root cause');
    expect(container.querySelector('strong')).toHaveTextContent('config');
    expect(container.querySelector('em')).toHaveTextContent('currency');
    expect(container.querySelector('p code')).toHaveTextContent('index');
    expect(container.querySelector('del')).toHaveTextContent('always');
    expect(container.querySelector('.md > ul')!.children).toHaveLength(2);
    expect(container.querySelector('ul li ul li')).toHaveTextContent('nested');
    expect(container.querySelector('.md > ol')!.children).toHaveLength(2);
    expect(container.querySelector('blockquote')).toHaveTextContent('quoted line');
    expect(container.querySelector('th:last-child')).toHaveStyle({ textAlign: 'right' });
    expect(container.querySelector('td')).toHaveTextContent('1');
    expect(container.querySelector('pre.md-code code')).toHaveTextContent('const x = 1;');
    const a = screen.getByRole('link', { name: 'the docs' });
    expect(a).toHaveAttribute('target', '_blank');
    expect(a).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('link', { name: 'https://example.com/x' })).toBeInTheDocument();
  });

  it('never runs raw HTML and drops unsafe link and image targets', () => {
    const { container } = render(
      <Markdown text={'<img src=x onerror=alert(1)> <b>bold</b>\n\n[x](javascript:alert(1)) ![t](https://tracker.example/p.png)'} />,
    );
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('<b>bold</b>');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('/issue?id=HUB-1')).toBe('/issue?id=HUB-1');
    expect(safeImg('//evil.example/x.png')).toBeNull();
    expect(safeImg(PNG)).toBe(PNG);
  });

  it('renders a streaming text with an unclosed fence as a code block, and keeps line breaks', () => {
    expect(parseBlocks('Working on it:\n```\nline 1\nline 2')).toEqual([
      { k: 'p', text: 'Working on it:' },
      { k: 'code', lang: '', text: 'line 1\nline 2' },
    ]);
    const { container } = render(<Markdown text={'one\ntwo'} />);
    expect(container.querySelectorAll('p br')).toHaveLength(1);
  });

  it('shows data-URL images as thumbnails that open in a lightbox; Esc closes it', () => {
    render(<Markdown text={`A screenshot: ![shot](${PNG})`} />);
    fireEvent.click(screen.getByRole('button', { name: /shot/ }));
    expect(screen.getByRole('dialog', { name: 'shot' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('ChatImages', () => {
  it('renders one thumbnail per image and nothing without images', () => {
    const { container, rerender } = render(<ChatImages images={[PNG, PNG]} />);
    expect(container.querySelectorAll('.chat-img img')).toHaveLength(2);
    rerender(<ChatImages images={[]} />);
    expect(container.querySelector('.chat-imgs')).toBeNull();
  });
});
