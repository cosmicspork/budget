import { describe, expect, it } from 'bun:test';
import { count, day, list, money, signed } from './format';

describe('money', () => {
  it('writes every currency the same way, with its symbol and its own decimals', () => {
    expect(money(108284, 'EUR', 'en-GB')).toBe('€1,082.84');
    expect(money(10000100, 'GBP', 'en-GB')).toBe('£100,001.00');
    expect(money(-1469, 'EUR', 'en-GB')).toBe('-€14.69');
    expect(money(1250, 'JPY', 'en-GB')).toBe('¥1,250');
    expect(money(1250500, 'KWD', 'en-GB').replace(/\s/g, ' ')).toBe('KWD 1,250.500');
  });

  it('groups as the locale does, whatever the currency', () => {
    const plain = (text: string) => text.replace(/\s/g, ' ');
    expect(plain(money(123456789, 'GBP', 'de-DE'))).toBe('1.234.567,89 £');
    expect(plain(money(123456789, 'EUR', 'de-DE'))).toBe('1.234.567,89 €');
  });

  it('marks money coming in with a plus', () => {
    expect(signed(500, 'EUR')).toBe('+€5.00');
    expect(signed(-500, 'EUR')).toBe('-€5.00');
  });
});

describe('words', () => {
  it('counts with a plural', () => {
    expect(count(1, 'payee')).toBe('1 payee');
    expect(count(3, 'payee')).toBe('3 payees');
    expect(count(0, 'payee')).toBe('0 payees');
  });

  it('says a date is unknown rather than failing on one it cannot read', () => {
    for (const bad of ['', 'NaN-NaN-NaN', '2026-13-01', 'last week']) expect(day(bad, '2026-12-31')).toBe('Unknown date');
  });

  it('writes a day, with the year only when it is another year', () => {
    expect(day('2026-12-05', '2026-12-31')).toBe('Dec 5');
    expect(day('2025-12-05', '2026-12-31')).toBe('Dec 5, 2025');
  });

  it('joins names', () => {
    expect(list(['Sam'])).toBe('Sam');
    expect(list(['Sam', 'Nina'])).toBe('Sam and Nina');
    expect(list(['Sam', 'Nina', 'Ola'])).toBe('Sam, Nina and Ola');
    expect(list(['Sam', 'Nina', 'Ola'], 'or')).toBe('Sam, Nina or Ola');
  });
});
