import { buildSplitRows, computeOwedShares, computePaidShares, LedgerError } from './split';

const A = 'a0000000-0000-0000-0000-000000000000';
const B = 'b0000000-0000-0000-0000-000000000000';
const C = 'c0000000-0000-0000-0000-000000000000';

const owedOf = (rows: { userId: string; owedMinor: number }[]) =>
  Object.fromEntries(rows.map((r) => [r.userId, r.owedMinor]));

describe('computeOwedShares: equal', () => {
  it('splits ₹100 three ways as 33.34 / 33.33 / 33.33, extra paisa to the lowest id', () => {
    const rows = computeOwedShares(10000, 'equal', [{ userId: C }, { userId: A }, { userId: B }]);
    expect(rows).toEqual([
      { userId: A, owedMinor: 3334 },
      { userId: B, owedMinor: 3333 },
      { userId: C, owedMinor: 3333 },
    ]);
  });

  it('is deterministic regardless of input order', () => {
    const one = computeOwedShares(1001, 'equal', [{ userId: A }, { userId: B }, { userId: C }]);
    const two = computeOwedShares(1001, 'equal', [{ userId: C }, { userId: B }, { userId: A }]);
    expect(one).toEqual(two);
  });

  it('always sums to the total', () => {
    const everyone = [{ userId: A }, { userId: B }, { userId: C }];
    for (let total = 3; total < 500; total += 7) {
      const rows = computeOwedShares(total, 'equal', everyone.slice(0, 1 + (total % 3)));
      expect(rows.reduce((s, r) => s + r.owedMinor, 0)).toBe(total);
    }
  });

  it('refuses amounts smaller than one paisa each', () => {
    expect(() =>
      computeOwedShares(2, 'equal', [{ userId: A }, { userId: B }, { userId: C }]),
    ).toThrow('₹0.02 is too small to split between 3 people');
  });

  it('needs at least one participant', () => {
    expect(() => computeOwedShares(100, 'equal', [])).toThrow(LedgerError);
  });

  it('rejects duplicates and non-positive totals', () => {
    expect(() => computeOwedShares(100, 'equal', [{ userId: A }, { userId: A }])).toThrow('twice');
    expect(() => computeOwedShares(0, 'equal', [{ userId: A }])).toThrow('more than');
  });
});

describe('computeOwedShares: exact', () => {
  it('accepts amounts that add up', () => {
    const rows = computeOwedShares(10000, 'exact', [
      { userId: A, value: 7000 },
      { userId: B, value: 3000 },
    ]);
    expect(owedOf(rows)).toEqual({ [A]: 7000, [B]: 3000 });
  });

  it('drops people assigned zero', () => {
    const rows = computeOwedShares(500, 'exact', [
      { userId: A, value: 500 },
      { userId: B, value: 0 },
    ]);
    expect(rows).toEqual([{ userId: A, owedMinor: 500 }]);
  });

  it('says how much is left to assign', () => {
    expect(() =>
      computeOwedShares(5000, 'exact', [
        { userId: A, value: 2500 },
        { userId: B, value: 1250 },
      ]),
    ).toThrow('₹12.50 left to assign');
  });

  it('says how much is over', () => {
    expect(() =>
      computeOwedShares(1000, 'exact', [
        { userId: A, value: 1000 },
        { userId: B, value: 300 },
      ]),
    ).toThrow('₹3.00 over');
  });
});

describe('computeOwedShares: percent', () => {
  it('uses largest remainder so the paise always add up', () => {
    const rows = computeOwedShares(10000, 'percent', [
      { userId: A, value: 3333 },
      { userId: B, value: 3333 },
      { userId: C, value: 3334 },
    ]);
    expect(owedOf(rows)).toEqual({ [A]: 3333, [B]: 3333, [C]: 3334 });
  });

  it('handles awkward totals', () => {
    const rows = computeOwedShares(101, 'percent', [
      { userId: A, value: 5000 },
      { userId: B, value: 5000 },
    ]);
    // 50.5 each → the tie goes to the lower id
    expect(owedOf(rows)).toEqual({ [A]: 51, [B]: 50 });
  });

  it('must total exactly 100%', () => {
    expect(() =>
      computeOwedShares(1000, 'percent', [
        { userId: A, value: 6000 },
        { userId: B, value: 3000 },
      ]),
    ).toThrow('Percentages add up to 90%. 10% left to assign');
    expect(() =>
      computeOwedShares(1000, 'percent', [
        { userId: A, value: 6000 },
        { userId: B, value: 4050 },
      ]),
    ).toThrow("That's 0.5% over");
  });

  it('rejects a zero percentage for someone included', () => {
    expect(() =>
      computeOwedShares(1000, 'percent', [
        { userId: A, value: 10000 },
        { userId: B, value: 0 },
      ]),
    ).toThrow('above 0');
  });
});

describe('computeOwedShares: shares', () => {
  it('splits 2:1:1', () => {
    const rows = computeOwedShares(100000, 'shares', [
      { userId: A, value: 2 },
      { userId: B, value: 1 },
      { userId: C, value: 1 },
    ]);
    expect(owedOf(rows)).toEqual({ [A]: 50000, [B]: 25000, [C]: 25000 });
  });

  it('rounds with largest remainder', () => {
    const rows = computeOwedShares(1000, 'shares', [
      { userId: A, value: 1 },
      { userId: B, value: 1 },
      { userId: C, value: 1 },
    ]);
    expect(owedOf(rows)).toEqual({ [A]: 334, [B]: 333, [C]: 333 });
  });

  it('rejects zero or fractional shares', () => {
    expect(() => computeOwedShares(100, 'shares', [{ userId: A, value: 0 }])).toThrow('at least 1');
    expect(() => computeOwedShares(100, 'shares', [{ userId: A, value: 1.5 }])).toThrow('whole');
  });
});

describe('computePaidShares', () => {
  it('accepts a single payer for the whole amount', () => {
    expect(computePaidShares(5000, [{ userId: B, paidMinor: 5000 }])).toEqual([
      { userId: B, paidMinor: 5000 },
    ]);
  });

  it('accepts several payers that add up', () => {
    const rows = computePaidShares(9000, [
      { userId: B, paidMinor: 4000 },
      { userId: A, paidMinor: 5000 },
      { userId: C, paidMinor: 0 },
    ]);
    expect(rows).toEqual([
      { userId: A, paidMinor: 5000 },
      { userId: B, paidMinor: 4000 },
    ]);
  });

  it('reports a shortfall or excess', () => {
    expect(() => computePaidShares(9000, [{ userId: A, paidMinor: 4000 }])).toThrow(
      'Payments are ₹50.00 short of the total',
    );
    expect(() =>
      computePaidShares(9000, [
        { userId: A, paidMinor: 5000 },
        { userId: B, paidMinor: 5000 },
      ]),
    ).toThrow('₹10.00 more than the total');
  });
});

describe('buildSplitRows', () => {
  it('merges two payers with an equal split into one row per person', () => {
    const total = 9000;
    const paid = computePaidShares(total, [
      { userId: A, paidMinor: 6000 },
      { userId: B, paidMinor: 3000 },
    ]);
    const owed = computeOwedShares(total, 'equal', [{ userId: A }, { userId: B }, { userId: C }]);
    expect(buildSplitRows(total, paid, owed)).toEqual([
      { userId: A, paidMinor: 6000, owedMinor: 3000 },
      { userId: B, paidMinor: 3000, owedMinor: 3000 },
      { userId: C, paidMinor: 0, owedMinor: 3000 },
    ]);
  });

  it('throws if the rows do not balance', () => {
    expect(() =>
      buildSplitRows(100, [{ userId: A, paidMinor: 100 }], [{ userId: B, owedMinor: 99 }]),
    ).toThrow('invariant');
  });
});
