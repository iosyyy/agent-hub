import { costLine } from './workspace';

describe('costLine', () => {
  it('shows the cap, or no cap for a run or chat without a budget', () => {
    expect(costLine(0.84, 3)).toBe('Spent $0.84 / cap $3');
    expect(costLine(0.84, null)).toBe('Spent $0.84 / no cap');
    expect(costLine(undefined, undefined)).toBe('Spent $0 / no cap');
  });
});
