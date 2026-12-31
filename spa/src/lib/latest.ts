/**
 * Runs fetches, and drops what comes back if a newer one has been asked for
 * since. Each call settles only once the newest has, so that whoever waits sees
 * what is on the screen.
 */
export function latest<T>(apply: (value: T) => void, failed: (reason: string) => void) {
  let asked = 0;
  let newest: Promise<void>;
  return (fetching: Promise<T>): Promise<void> => {
    const mine = ++asked;
    newest = fetching.then(
      (value) => { if (mine === asked) { apply(value); failed(''); } },
      (error: Error) => { if (mine === asked) failed(error.message); },
    ).then(() => (mine === asked ? undefined : newest));
    return newest;
  };
}
