/** A request that is turned down, with the status and a reason in plain words. */
export class Refused extends Error {
  constructor(reason: string, readonly status = 400) {
    super(reason);
  }
}

export function check(condition: unknown, reason: string, status?: number): asserts condition {
  if (!condition) throw new Refused(reason, status);
}

/** The largest single file that is read. */
const MAX_FILE = 10 * 1024 * 1024;

/** Why a file is not read for its size, or null. */
export const tooLarge = (bytes: Uint8Array): string | null =>
  bytes.length > MAX_FILE ? "The file is larger than 10 MB." : null;
