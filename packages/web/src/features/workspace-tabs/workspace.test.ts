import { costLine } from './workspace';

describe('costLine', () => {
  it('shows the cap, or 不限 for a run or chat without a budget', () => {
    expect(costLine(0.84, 3)).toBe('已花 $0.84 / 上限 $3');
    expect(costLine(0.84, null)).toBe('已花 $0.84 / 不限');
    expect(costLine(undefined, undefined)).toBe('已花 $0 / 不限');
  });
});
