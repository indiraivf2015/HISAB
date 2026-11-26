import {
  balancesFor,
  LedgerExpense,
  netBalances,
  netsFromTransfers,
  pairwiseDebts,
  simplifyDebts,
} from './balances';
import { buildSplitRows, computeOwedShares, computePaidShares, Method } from './split';

const [A, B, C, D] = ['a', 'b', 'c', 'd'];

let seq = 0;
function expense(
  total: number,
  payers: [string, number][],
  method: Method,
  parts: [string, number?][],
  deleted = false,
): LedgerExpense {
  const paid = computePaidShares(
    total,
    payers.map(([userId, paidMinor]) => ({ userId, paidMinor })),
  );
  const owed = computeOwedShares(
    total,
    method,
    parts.map(([userId, value]) => ({ userId, value })),
  );
  return {
    id: String(++seq),
    deletedAt: deleted ? new Date() : null,
    splits: buildSplitRows(total, paid, owed),
  };
}

const payment = (from: string, to: string, amt: number): LedgerExpense => ({
  id: String(++seq),
  deletedAt: null,
  splits: [
    { userId: from, paidMinor: amt, owedMinor: 0 },
    { userId: to, paidMinor: 0, owedMinor: amt },
  ],
});

const asObj = (m: Map<string, number>) => Object.fromEntries([...m].filter(([, v]) => v !== 0));

describe('netBalances', () => {
  it('nets paid minus owed and sums to zero', () => {
    const nets = netBalances([
      expense(30000, [[A, 30000]], 'equal', [[A], [B], [C]]),
      expense(9000, [[B, 9000]], 'equal', [[B], [C]]),
    ]);
    expect(asObj(nets)).toEqual({ [A]: 20000, [B]: -5500, [C]: -14500 });
    expect([...nets.values()].reduce((s, v) => s + v, 0)).toBe(0);
  });

  it('ignores soft-deleted expenses', () => {
    const nets = netBalances([
      expense(30000, [[A, 30000]], 'equal', [[A], [B], [C]]),
      expense(99900, [[C, 99900]], 'equal', [[A], [B], [C]], true),
    ]);
    expect(asObj(nets)).toEqual({ [A]: 20000, [B]: -10000, [C]: -10000 });
  });

  it('handles multiple payers', () => {
    const nets = netBalances([
      expense(
        12000,
        [
          [A, 8000],
          [B, 4000],
        ],
        'equal',
        [[A], [B], [C]],
      ),
    ]);
    expect(asObj(nets)).toEqual({ [A]: 4000, [C]: -4000 });
  });

  it('a payment that settles the debt brings everyone to zero', () => {
    const nets = netBalances([
      expense(30000, [[A, 30000]], 'equal', [[A], [B], [C]]),
      payment(B, A, 10000),
      payment(C, A, 10000),
    ]);
    expect(asObj(nets)).toEqual({});
  });

  it('throws if the data is corrupt', () => {
    expect(() =>
      netBalances([
        { id: 'x', deletedAt: null, splits: [{ userId: A, paidMinor: 5, owedMinor: 0 }] },
      ]),
    ).toThrow('do not sum to zero');
  });
});

describe('simplifyDebts', () => {
  it('collapses a chain A→B→C into one payment', () => {
    // B owes A 100, C owes B 100  → C pays A 100
    const nets = new Map([
      [A, 10000],
      [B, 0],
      [C, -10000],
    ]);
    expect(simplifyDebts(nets)).toEqual([{ from: C, to: A, amountMinor: 10000 }]);
  });

  it('is deterministic on ties', () => {
    const nets = new Map([
      [D, -500],
      [C, -500],
      [B, 500],
      [A, 500],
    ]);
    expect(simplifyDebts(nets)).toEqual([
      { from: C, to: A, amountMinor: 500 },
      { from: D, to: B, amountMinor: 500 },
    ]);
  });

  it('produces at most n-1 transfers and preserves every balance (random cases)', () => {
    let seed = 42;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let round = 0; round < 300; round++) {
      const n = 2 + Math.floor(rand() * 8);
      const ids = Array.from({ length: n }, (_, i) => `u${i}`);
      const nets = new Map<string, number>();
      let sum = 0;
      for (const id of ids.slice(1)) {
        const v = Math.floor(rand() * 200001) - 100000;
        nets.set(id, v);
        sum += v;
      }
      nets.set(ids[0], -sum);

      const transfers = simplifyDebts(nets);
      expect(transfers.length).toBeLessThanOrEqual(n - 1);
      for (const t of transfers) expect(t.amountMinor).toBeGreaterThan(0);
      expect(asObj(netsFromTransfers(transfers))).toEqual(asObj(nets));
    }
  });
});

describe('pairwiseDebts', () => {
  it('keeps each expense’s debts to its payer and cancels opposite directions', () => {
    const expenses = [
      expense(30000, [[A, 30000]], 'equal', [[A], [B], [C]]), // B owes A 100, C owes A 100
      expense(6000, [[B, 6000]], 'equal', [[A], [B]]), // A owes B 30
    ];
    expect(pairwiseDebts(expenses)).toEqual([
      { from: B, to: A, amountMinor: 7000 },
      { from: C, to: A, amountMinor: 10000 },
    ]);
  });

  it('does not route debts through people who were not in the expense', () => {
    const expenses = [
      expense(10000, [[A, 10000]], 'exact', [[B, 10000]]), // B owes A 100
      expense(10000, [[B, 10000]], 'exact', [[C, 10000]]), // C owes B 100
    ];
    expect(pairwiseDebts(expenses)).toEqual([
      { from: B, to: A, amountMinor: 10000 },
      { from: C, to: B, amountMinor: 10000 },
    ]);
    // ...whereas simplification collapses it
    expect(simplifyDebts(netBalances(expenses))).toEqual([{ from: C, to: A, amountMinor: 10000 }]);
  });

  it('agrees with the net balances', () => {
    const expenses = [
      expense(12345, [[A, 12345]], 'shares', [
        [A, 2],
        [B, 1],
        [C, 3],
      ]),
      expense(
        8000,
        [
          [B, 5000],
          [C, 3000],
        ],
        'percent',
        [
          [A, 2500],
          [D, 7500],
        ],
      ),
      payment(D, C, 1000),
    ];
    expect(asObj(netsFromTransfers(pairwiseDebts(expenses)))).toEqual(asObj(netBalances(expenses)));
  });

  it('skips deleted expenses', () => {
    expect(pairwiseDebts([expense(500, [[A, 500]], 'exact', [[B, 500]], true)])).toEqual([]);
  });
});

describe('balancesFor', () => {
  it('shows debts from one person’s side, summed across groups', () => {
    const groupOne = [{ from: B, to: A, amountMinor: 500 }];
    const groupTwo = [
      { from: A, to: B, amountMinor: 200 },
      { from: A, to: C, amountMinor: 300 },
    ];
    expect(asObj(balancesFor(A, [...groupOne, ...groupTwo]))).toEqual({ [B]: 300, [C]: -300 });
  });
});
