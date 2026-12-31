import { describe, expect, it } from 'bun:test';
import { backupName, backupTime, fileSize, restoreQuestion, restoredMessage, thenRefresh } from './backups';

// Times are made from local parts, so that the words are the same in any time zone.
const at = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString();
const daily = { key: 'backups/2026-12-30.json', date: '2026-12-30', size: 2048, takenAt: at(2026, 11, 30, 7, 53) };
const snapshot = {
  key: 'backups/before-restore-20261231T090507123Z.json', date: '2026-12-31', size: 900, takenAt: at(2026, 11, 31, 14, 5),
};
const now = '2026-12-31';

describe('file sizes', () => {
  it('are written in plain units', () => {
    expect(fileSize(0)).toBe('0 bytes');
    expect(fileSize(1)).toBe('1 byte');
    expect(fileSize(999)).toBe('999 bytes');
    expect(fileSize(1000)).toBe('1 KB');
    expect(fileSize(48_300)).toBe('48 KB');
    expect(fileSize(999_600)).toBe('1.0 MB');
    expect(fileSize(2_340_000)).toBe('2.3 MB');
  });
});

describe('a backup in the list', () => {
  it('is named by the day and time it was taken, where the viewer is', () => {
    expect(backupTime(daily, now)).toBe('Dec 30 at 07:53');
    expect(backupName(daily, now)).toBe('Dec 30 at 07:53');
    expect(backupName({ ...daily, takenAt: at(2025, 11, 30, 0, 5) }, now)).toBe('Dec 30, 2025 at 00:05');
  });

  it('is marked when it was taken before a restore', () => {
    expect(backupName(snapshot, now)).toBe('Before a restore, Dec 31 at 14:05');
  });

  it('asks in plain words before restoring', () => {
    expect(restoreQuestion(daily, now))
      .toBe('Everything entered since Dec 30 at 07:53 will be replaced. A snapshot of what is here now is taken first.');
    expect(restoreQuestion(snapshot, now)).toStartWith('Everything entered since Dec 31 at 14:05 will be replaced.');
  });

  it('says what was restored and where the snapshot is', () => {
    expect(restoredMessage(daily, now))
      .toBe('Restored the backup of Dec 30 at 07:53. What was here before is in the list, marked "Before a restore".');
    expect(restoredMessage(snapshot, now)).toStartWith('Restored the snapshot of Dec 31 at 14:05.');
  });
});

describe('restoring', () => {
  it('fetches the list again afterwards, whether it worked or was refused', async () => {
    const done: string[] = [];
    const refresh = async () => void done.push('list');
    await thenRefresh(async () => void done.push('restore'), refresh);
    const refused = thenRefresh(async () => { throw new Error('Not this one.'); }, refresh);
    await expect(refused).rejects.toThrow('Not this one.');
    expect(done).toEqual(['restore', 'list', 'list']);
  });
});
