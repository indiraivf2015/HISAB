import {
  formatMoney,
  formatPercent,
  formatPlain,
  MAX_MINOR,
  parseMoney,
  parsePercent,
  parseShares,
} from './money';

const ok = <T>(r: { ok: boolean; value?: T }) => {
  expect(r.ok).toBe(true);
  return r.value as T;
};

describe('parseMoney', () => {
  it.each([
    ['1250', 125000],
    ['1,250.5', 125050],
    ['1,23,456.78', 12345678],
    ['₹ 99.99', 9999],
    ['Rs. 10', 1000],
    ['0.01', 1],
    ['.5', 50],
    ['007', 700],
  ])('parses %p', (input, expected) => {
    expect(ok(parseMoney(input))).toBe(expected);
  });

  it.each([
    ['', 'Enter an amount'],
    ['-5', "Amount can't be negative"],
    ['1.234', 'Use at most 2 decimal places'],
    ['abc', 'Enter a number like 1250 or 1,250.50'],
    ['1e5', 'Enter a number like 1250 or 1,250.50'],
    ['.', 'Enter a number like 1250 or 1,250.50'],
    ['99999999999999', 'That amount is too large'],
  ])('rejects %p', (input, error) => {
    expect(parseMoney(input)).toEqual({ ok: false, error });
  });

  it('accepts exactly the cap and rejects one paisa more', () => {
    expect(ok(parseMoney(formatPlain(MAX_MINOR)))).toBe(MAX_MINOR);
    expect(parseMoney(formatPlain(MAX_MINOR + 1)).ok).toBe(false);
  });
});

describe('parsePercent / parseShares', () => {
  it('turns percentages into basis points', () => {
    expect(ok(parsePercent('33.33'))).toBe(3333);
    expect(ok(parsePercent('50%'))).toBe(5000);
    expect(ok(parsePercent('100'))).toBe(10000);
    expect(parsePercent('100.01').ok).toBe(false);
    expect(parsePercent('12.345').ok).toBe(false);
  });

  it('accepts only positive whole shares', () => {
    expect(ok(parseShares('2'))).toBe(2);
    expect(parseShares('0').ok).toBe(false);
    expect(parseShares('1.5').ok).toBe(false);
    expect(parseShares('-1').ok).toBe(false);
  });
});

describe('formatting', () => {
  it('formats with Indian grouping', () => {
    expect(formatMoney(12345600)).toBe('₹1,23,456.00');
    expect(formatMoney(5)).toBe('₹0.05');
    expect(formatMoney(-25000)).toBe('-₹250.00');
  });

  it('formats plain values for inputs and CSV', () => {
    expect(formatPlain(125050)).toBe('1250.50');
    expect(formatPlain(-1)).toBe('-0.01');
  });

  it('formats percentages without trailing zeros', () => {
    expect(formatPercent(5000)).toBe('50');
    expect(formatPercent(3333)).toBe('33.33');
    expect(formatPercent(3330)).toBe('33.3');
  });
});
