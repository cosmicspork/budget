import { describe, expect, it } from 'bun:test';
import type { Transfer, UploadEntry, UploadResult } from './types';
import { accountsToSend, automatic, monthName, months, pendingLines, rateText, shiftMonth, tooMuch, withoutMine } from './upload';

const result = (fields: Partial<UploadResult>): UploadResult => ({ filename: 'a.csv', imported: true, ...fields });

describe('tooMuch', () => {
  const MB = 1024 * 1024;

  it('says why files are not sent when they are more than one request may hold', () => {
    expect(tooMuch([{ size: 9 * MB }, { size: 10 * MB }])).toBeNull();
    expect(tooMuch([{ size: 10 * MB }, { size: 10 * MB }])).toContain('more than 20 MB');
    expect(tooMuch([{ size: 25 * MB }])).toContain('Nothing was sent');
  });
});

describe('pendingLines', () => {
  it('says nothing about a file with no pending transactions', () => {
    expect(pendingLines(result({ pending: 0, pendingSkipped: 0 }), '2026-12-31')).toEqual([]);
  });

  it('reports pending, left out and dated before, each on its own line', () => {
    expect(pendingLines(result({ pending: 1 }), '2026-12-31'))
      .toEqual(['1 pending transaction, not counted until posted.']);
    expect(pendingLines(result({ pendingSkipped: 2 }), '2026-12-31'))
      .toEqual(['2 pending transactions left out, because this is not the latest export for this account.']);
    expect(pendingLines(result({ pendingBefore: { count: 1, earliest: '2026-11-28' } }), '2026-12-31'))
      .toEqual(['1 pending transaction is dated before this file starts. Upload an export that covers Nov 28.']);
  });
});

describe('withoutMine', () => {
  const entry = (id: number, filename: string, byEmail: string) => ({ id, filename, byEmail }) as UploadEntry;

  it('leaves out as many of my own newest entries as this session sent', () => {
    const entries = [entry(1, 'a.csv', 'sam@x'), entry(2, 'a.csv', 'sam@x'), entry(3, 'a.csv', 'nina@x')];
    expect(withoutMine(entries, ['a.csv'], 'sam@x').map((each) => each.id)).toEqual([3, 1]);
  });

  it('lists the newest first', () => {
    expect(withoutMine([entry(1, 'a.csv', 'nina@x'), entry(2, 'b.csv', 'nina@x')], [], 'sam@x').map((e) => e.id))
      .toEqual([2, 1]);
  });
});

describe('accountsToSend', () => {
  const chosen = { 'z.zip/a.csv': '1', 'z.zip/b.csv': '2' };
  const asking = (filename: string) => result({ filename, imported: false, needsAccount: [] });

  it('sends only the account asked to be imported, not one merely picked', () => {
    expect(accountsToSend(chosen, [asking('z.zip/a.csv'), asking('z.zip/b.csv')], 'z.zip/a.csv'))
      .toEqual({ 'z.zip/a.csv': '1' });
  });

  it('keeps the accounts already imported with', () => {
    expect(accountsToSend(chosen, [result({ filename: 'z.zip/a.csv' }), asking('z.zip/b.csv')], 'z.zip/b.csv'))
      .toEqual(chosen);
  });
});

describe('months in words', () => {
  it('steps across years and writes the month out', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2025-12', 1)).toBe('2026-01');
    expect(monthName('2026-12')).toBe('December 2026');
  });
});

describe('linked transfers', () => {
  const link = (id: number, source: string, date: string) =>
    ({ id, out: { source, date }, in: { source, date } }) as unknown as Transfer;

  it('keeps only those linked without asking, once each, newest first', () => {
    const links = [link(1, 'auto', '2026-11-02'), link(2, 'answer', '2026-12-01'), link(3, 'auto', '2026-12-04'), link(1, 'auto', '2026-11-02')];
    expect(automatic(links).map((each) => each.id)).toEqual([3, 1]);
  });

  it('looks at this month, the last one, and the months just uploaded', () => {
    expect(months('2026-01-15', [])).toEqual(['2026-01', '2025-12']);
    expect(months('2026-12-31', [result({ from: '2026-09-20', to: '2026-10-02' })]))
      .toEqual(['2026-12', '2026-11', '2026-10', '2026-09']);
  });

  it('writes a rate the way it is kept', () => {
    const side = (currency: string) => ({ currency });
    const currencies = { primary: 'EUR', secondary: 'GBP' };
    const link = (out: string, into: string, rate: number | null) =>
      ({ out: side(out), in: side(into), rate }) as unknown as Transfer;
    expect(rateText(link('GBP', 'EUR', 0.8512), currencies)).toBe('1 EUR = 0.8512 GBP');
    expect(rateText(link('CHF', 'SEK', 12.25), currencies)).toBe('1 CHF = 12.25 SEK');
    expect(rateText(link('EUR', 'EUR', null), currencies)).toBeNull();
  });
});
