// What the settings screen says about backups, apart from how it looks.
import { day } from './format';
import { localDate } from './settings';
import type { Backup } from './types';

/** In units of a thousand, as file sizes are commonly shown. */
export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const thousands = Math.round(bytes / 1000);
  return thousands < 1000 ? `${thousands} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

const isSnapshot = ({ key }: Backup): boolean => key.startsWith('backups/before-restore-');

/** When it was taken, where the viewer is: "Dec 30 at 07:53". */
export function backupTime({ takenAt }: Backup, now?: string): string {
  const at = new Date(takenAt);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${day(localDate(takenAt), now)} at ${two(at.getHours())}:${two(at.getMinutes())}`;
}

export const backupName = (backup: Backup, now?: string): string =>
  `${isSnapshot(backup) ? 'Before a restore, ' : ''}${backupTime(backup, now)}`;

export const restoreQuestion = (backup: Backup, now?: string): string =>
  `Everything entered since ${backupTime(backup, now)} will be replaced. A snapshot of what is here now is taken first.`;

export const restoredMessage = (backup: Backup, now?: string): string =>
  `Restored the ${isSnapshot(backup) ? 'snapshot' : 'backup'} of ${backupTime(backup, now)}. `
  + 'What was here before is in the list, marked "Before a restore".';

/** A refused restore may still mean the list is out of date, so it is fetched either way. */
export async function thenRefresh(restore: () => Promise<unknown>, refresh: () => Promise<unknown>): Promise<void> {
  try {
    await restore();
  } finally {
    await refresh();
  }
}
