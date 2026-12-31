export type InboxKey = { action: 'next' | 'prev' | 'category' | 'oneOff' | 'confirm' | 'skip' | 'yes' | 'no'; index?: number };

type Press = {
  key: string; target: { tagName: string };
  ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean;
};

const KEYS: Record<string, InboxKey['action']> = {
  arrowdown: 'next', j: 'next', arrowup: 'prev', k: 'prev',
  o: 'oneOff', enter: 'confirm', s: 'skip', y: 'yes', n: 'no',
};

/** What a key means in the inbox. Nothing while typing, or with a modifier held. */
export function inboxKey(event: Press): InboxKey | null {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return null;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null;
  // 1 to 9 are the first nine categories and 0 is the tenth.
  if (/^[0-9]$/.test(event.key)) return { action: 'category', index: (Number(event.key) + 9) % 10 };
  const action = KEYS[event.key.toLowerCase()];
  return action ? { action } : null;
}
