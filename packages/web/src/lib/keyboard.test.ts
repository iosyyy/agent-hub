import { CHORD_MS, isTypingTarget, KEY_IDLE, resolveKey, stepFocus } from './keyboard';

const k = (key: string, extra: Partial<Parameters<typeof resolveKey>[1]> = {}) => ({
  key,
  now: 1000,
  ...extra,
});

describe('resolveKey', () => {
  it('maps single keys', () => {
    expect(resolveKey(KEY_IDLE, k('c')).action).toBe('new');
    expect(resolveKey(KEY_IDLE, k('C')).action).toBe('new');
    expect(resolveKey(KEY_IDLE, k('j')).action).toBe('next');
    expect(resolveKey(KEY_IDLE, k('k')).action).toBe('prev');
    expect(resolveKey(KEY_IDLE, k('Enter')).action).toBe('open');
    expect(resolveKey(KEY_IDLE, k('/')).action).toBe('filter');
    expect(resolveKey(KEY_IDLE, k('?', { shiftKey: true })).action).toBe('help');
    expect(resolveKey(KEY_IDLE, k('Escape')).action).toBe('escape');
    expect(resolveKey(KEY_IDLE, k('ArrowRight', { shiftKey: true })).action).toBe('right');
    expect(resolveKey(KEY_IDLE, k('ArrowLeft', { shiftKey: true })).action).toBe('left');
    expect(resolveKey(KEY_IDLE, k('ArrowLeft')).action).toBeNull();
  });

  it('⌘K / Ctrl+K opens the palette even while typing or in a dialog', () => {
    expect(resolveKey(KEY_IDLE, k('k', { metaKey: true, typing: true })).action).toBe('palette');
    expect(resolveKey(KEY_IDLE, k('k', { ctrlKey: true, modal: true })).action).toBe('palette');
  });

  it('ignores keys while typing or while something modal is open (except Esc)', () => {
    expect(resolveKey(KEY_IDLE, k('c', { typing: true })).action).toBeNull();
    expect(resolveKey(KEY_IDLE, k('j', { modal: true })).action).toBeNull();
    expect(resolveKey(KEY_IDLE, k('Escape', { typing: true })).action).toBe('escape');
    expect(resolveKey(KEY_IDLE, k('c', { metaKey: true })).action).toBeNull();
  });

  it('G then B / L / P / I jumps; the chord expires', () => {
    const g = resolveKey(KEY_IDLE, k('g', { now: 1000 }));
    expect(g.action).toBeNull();
    expect(g.state.g).toBe(1000);
    expect(resolveKey(g.state, k('l', { now: 1500 })).action).toBe('go-list');
    expect(resolveKey(g.state, k('b', { now: 1500 })).action).toBe('go-board');
    expect(resolveKey(g.state, k('p', { now: 1500 })).action).toBe('go-prs');
    expect(resolveKey(g.state, k('t', { now: 1500 })).action).toBe('go-timeline');
    expect(resolveKey(g.state, k('i', { now: 1500 })).action).toBe('go-inbox');
    expect(resolveKey(g.state, k('x', { now: 1500 }))).toEqual({ action: null, state: KEY_IDLE });
    // too late: L is just L (nothing), C is new task again
    expect(resolveKey(g.state, k('c', { now: 1000 + CHORD_MS + 1 })).action).toBe('new');
  });
});

describe('isTypingTarget / stepFocus', () => {
  it('knows fields', () => {
    expect(isTypingTarget(document.createElement('input'))).toBe(true);
    expect(isTypingTarget(document.createElement('textarea'))).toBe(true);
    expect(isTypingTarget(document.createElement('md-outlined-text-field'))).toBe(true);
    expect(isTypingTarget(document.createElement('div'))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
  it('steps through items without wrapping', () => {
    const xs = ['a', 'b', 'c'];
    expect(stepFocus(xs, null, 1)).toBe('a');
    expect(stepFocus(xs, null, -1)).toBe('c');
    expect(stepFocus(xs, 'a', 1)).toBe('b');
    expect(stepFocus(xs, 'c', 1)).toBe('c');
    expect(stepFocus(xs, 'a', -1)).toBe('a');
    expect(stepFocus([], 'a', 1)).toBeNull();
  });
});
