// What the upload screen works out, apart from how it looks.
import { count, day, MONTHS } from './format';
import type { Currencies, Transfer, UploadEntry, UploadResult } from './types';

/** A little under what the server takes in one request, as a form adds something to its files. */
const MAX_REQUEST = 20 * 1024 * 1024 - 64 * 1024;

/**
 * Why these files are not sent, or null. The server refuses them too, but its
 * reason may be lost when it answers while the files are still on their way.
 */
export const tooMuch = (files: { size: number }[]): string | null =>
  files.reduce((sum, file) => sum + file.size, 0) > MAX_REQUEST
    ? 'That is more than 20 MB in one go. Send fewer or smaller files. Nothing was sent.' : null;

/** What became of a file's pending transactions, a line for each thing. */
export function pendingLines({ pending, pendingSkipped, pendingBefore }: UploadResult, now?: string): string[] {
  const lines: string[] = [];
  if (pending) lines.push(`${count(pending, 'pending transaction')}, not counted until posted.`);
  if (pendingSkipped) {
    lines.push(`${count(pendingSkipped, 'pending transaction')} left out, because this is not the latest export for this account.`);
  }
  if (pendingBefore) {
    const are = pendingBefore.count === 1 ? 'is' : 'are';
    lines.push(`${count(pendingBefore.count, 'pending transaction')} ${are} dated before this file starts. `
      + `Upload an export that covers ${day(pendingBefore.earliest, now)}.`);
  }
  return lines;
}

/**
 * The stored uploads to list beside what this session sent, newest first. The
 * server does not say which entry a result made, so for each file this session
 * sent, my newest entry of that name is left out.
 */
export function withoutMine(entries: UploadEntry[], sent: string[], me: string): UploadEntry[] {
  const left = new Map<string, number>();
  for (const name of sent) left.set(name, (left.get(name) ?? 0) + 1);
  return [...entries].sort((a, b) => b.id - a.id).filter(({ filename, byEmail }) => {
    const n = left.get(filename);
    if (byEmail !== me || !n) return true;
    left.set(filename, n - 1);
    return false;
  });
}

/** The links made without asking. One a person decided is marked as theirs on both sides. */
export function automatic(transfers: Transfer[]): Transfer[] {
  const found = new Map(transfers.filter((t) => t.out.source === 'auto' && t.in.source === 'auto').map((t) => [t.id, t]));
  return [...found.values()].sort((a, b) => b.out.date.localeCompare(a.out.date) || b.id - a.id);
}

export function shiftMonth(month: string, by: number): string {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const at = year * 12 + number - 1 + by;
  return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, '0')}`;
}

export const monthName = (month: string): string => `${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;

/**
 * The accounts to send when one file's import is asked for: its own, and those
 * already imported with. A pick not yet asked for is left out.
 */
export function accountsToSend(
  chosen: Record<string, string>, results: UploadResult[], filename: string,
): Record<string, string> {
  const asking = new Set(results.filter((r) => r.needsAccount).map((r) => r.filename));
  return Object.fromEntries(Object.entries(chosen).filter(([name]) => name === filename || !asking.has(name)));
}

/** This month, the one before, and any that the files just uploaded reach into, newest first. */
export function months(now: string, results: UploadResult[]): string[] {
  const current = now.slice(0, 7);
  const found = new Set([current, shiftMonth(current, -1)]);
  for (const { from, to } of results) {
    if (!from || !to) continue;
    // A year back is as far as one sitting's files are worth looking.
    for (let month = to.slice(0, 7), n = 0; n < 12 && month >= from.slice(0, 7); month = shiftMonth(month, -1), n++) found.add(month);
  }
  return [...found].sort().reverse();
}

/** Secondary units per primary between the two household currencies, else received per sent. */
export function rateText({ rate, out, in: into }: Transfer, currencies: Currencies | null): string | null {
  if (rate === null) return null;
  const ours = currencies && [out.currency, into.currency].every((c) => c === currencies.primary || c === currencies.secondary);
  const [one, other] = ours ? [currencies.primary, currencies.secondary] : [out.currency, into.currency];
  return `1 ${one} = ${Number(rate.toFixed(4))} ${other}`;
}
