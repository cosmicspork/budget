// What the inbox screen works out, apart from how it looks.
import type { Answer, Category, PayeeItem } from './types';

export type Choice = 'category' | 'income' | 'refund' | 'own money';
/** What has been picked for a payee and not yet sent. */
export type Draft = {
  name: string; choice: Choice | null; category: Category | null; oneOff: boolean;
  /** The transactions it was picked for. */
  txIds: number[];
};

export const newDraft = ({ name, txIds }: PayeeItem): Draft => ({ name, choice: null, category: null, oneOff: false, txIds });

/** What was picked for this question, not for an earlier one about the same payee. */
export const draftFor = (item: PayeeItem, kept: Draft | undefined): Draft =>
  kept && kept.txIds.some((id) => item.txIds.includes(id)) ? kept : newDraft(item);

/** The answer a draft gives, or null while something is still to be chosen. */
export function answerFor(item: PayeeItem, { name, choice, category, oneOff }: Draft): Answer | null {
  const out = item.direction === 'out';
  if (choice === 'own money') return { type: choice, name };
  if (choice === 'category') return out && category ? { type: choice, name, category, oneOff } : null;
  if (choice === 'income') return out ? null : { type: choice, name };
  if (choice === 'refund') return out || !category ? null : { type: choice, name, category };
  return null;
}

export function confirmLabel(item: PayeeItem, draft: Draft): string {
  const answer = answerFor(item, draft);
  if (!answer || answer.type === 'transfer') return 'File';
  const as = answer.type === 'category' ? answer.category
    : answer.type === 'refund' ? `a refund in ${answer.category}`
    : answer.type === 'own money' ? 'our own money' : 'income';
  return `File ${item.count} as ${as}`;
}

/** What filing this way will mean for the payee's later transactions. */
export function afterwards(item: PayeeItem, draft: Draft): string {
  const answer = answerFor(item, draft);
  if (!answer) return '';
  if (answer.type === 'category' && answer.oneOff) return 'You will be asked about the next payment.';
  return `Later payments ${item.direction === 'out' ? 'to' : 'from'} ${draft.name.trim() || item.name} go here too.`;
}

/** The item above or below, wrapping round. */
export function neighbour(items: { id: string }[], current: string | null, step: 1 | -1): string | null {
  if (items.length === 0) return null;
  const at = items.findIndex(({ id }) => id === current);
  return items[(at + step + items.length) % items.length]!.id;
}

/**
 * Where to go when `gone` has left the list: the next one that was below it,
 * passing over any the others are on unless nothing else is left.
 */
export function itemAfter(before: string[], items: { id: string }[], gone: string | null, avoid: (string | null)[]): string | null {
  const at = gone === null ? -1 : before.indexOf(gone);
  const order = [...before.slice(at + 1), ...before.slice(0, at + 1)];
  const now = new Set(items.map(({ id }) => id));
  const open = [...order.filter((id) => now.has(id)), ...items.map(({ id }) => id).filter((id) => !before.includes(id))];
  return open.find((id) => !avoid.includes(id)) ?? open[0] ?? null;
}

/** How long to wait before trying to connect again, in milliseconds. */
export const retryDelay = (attempt: number): number => Math.min(1000 * 2 ** attempt, 30_000);
