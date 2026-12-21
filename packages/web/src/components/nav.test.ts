import { describe, expect, it } from 'vitest';

import { navAction } from './nav';

describe('≡ in the top bar', () => {
  it('folds the nav on a wide screen and slides it in on a narrow one or a full-width page', () => {
    expect(navAction(1440, false)).toBe('fold');
    expect(navAction(700, false)).toBe('overlay');
    expect(navAction(1440, true)).toBe('overlay');
  });
});
