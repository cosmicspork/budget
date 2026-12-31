import { describe, expect, it } from 'bun:test';
import { latest } from './latest';

const deferred = () => {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => (resolve = done));
  return { promise, resolve };
};

describe('latest', () => {
  it('drops an older result, and tells its asker only once the newer one is in', async () => {
    const got: string[] = [];
    const take = latest<string>((value) => got.push(value), () => {});
    const first = deferred(), second = deferred();
    let seen: string[] | null = null;
    const waiting = take(first.promise).then(() => (seen = [...got]));
    void take(second.promise);
    first.resolve('old');
    await Bun.sleep(0);
    expect(seen).toBeNull();
    second.resolve('new');
    await waiting;
    expect(seen as unknown).toEqual(['new']);
  });
});
