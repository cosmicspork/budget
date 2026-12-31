import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { compileModule } from 'svelte/compiler';

// The socket holds its state in runes, which the Svelte compiler has to see to.
Bun.plugin({
  name: 'svelte-modules',
  setup(build) {
    build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
      const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(await Bun.file(path).text());
      return { contents: compileModule(js, { filename: path }).js.code, loader: 'js' };
    });
  },
});
const { Live, ANSWER_WAIT, CONNECT_WAIT } = await import('./socket.svelte');

class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: { t: string; n?: number }[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor() { FakeSocket.all.push(this); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; }
  hear(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  answers() { return this.sent.filter((frame) => frame.t === 'answer' || frame.t === 'undo'); }
}

const yes = { type: 'transfer', yes: true } as const;
const socket = () => FakeSocket.all.at(-1)!;
const ready = () => {
  const live = new Live();
  live.start();
  socket().hear({ t: 'inbox', items: [] });
  return live;
};

beforeEach(() => {
  jest.useFakeTimers();
  FakeSocket.all = [];
  Object.assign(globalThis, { WebSocket: FakeSocket, location: { protocol: 'http:', host: 'x.test' } });
});
afterEach(() => jest.useRealTimers());

describe('an answer waiting for its result', () => {
  it('resolves with the result that carries its number', async () => {
    const live = ready();
    const first = live.answer('transfer:1', yes);
    const second = live.undo(4);
    const [a, b] = socket().answers();
    socket().hear({ t: 'result', n: b!.n, result: { ok: false, reason: 'no' } });
    socket().hear({ t: 'result', n: a!.n, result: { ok: true, answerId: 9, filed: 2, ruleId: null } });
    expect(await first).toMatchObject({ ok: true, answerId: 9 });
    expect(await second).toEqual({ ok: false, reason: 'no' });
    jest.advanceTimersByTime(ANSWER_WAIT * 2);
    expect(socket().closed).toBe(false);
    expect(live.connected).toBe(true);
  });

  it('is told the connection was lost when the socket closes, and is not sent again', async () => {
    const live = ready();
    const asked = live.answer('transfer:1', yes);
    socket().onclose!({ code: 1006 });
    expect(await asked).toMatchObject({ ok: false, lost: true, reason: expect.stringContaining('may or may not') });
    jest.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
    socket().onopen!();
    socket().hear({ t: 'inbox', items: [] });
    expect(socket().answers()).toEqual([]);
    expect(FakeSocket.all[0]!.answers()).toHaveLength(1);
  });

  it('gives up after a wait, drops the dead socket and connects afresh without resending', async () => {
    const live = ready();
    const dead = socket();
    const asked = live.answer('transfer:1', yes);
    jest.advanceTimersByTime(ANSWER_WAIT);
    expect(await asked).toMatchObject({ ok: false, lost: true, reason: expect.stringContaining('may or may not') });
    expect(dead.closed).toBe(true);
    expect(live.connected).toBe(false);
    jest.advanceTimersByTime(1000);
    socket().onopen!();
    socket().hear({ t: 'inbox', items: [] });
    expect(live.connected).toBe(true);
    expect(socket().answers()).toEqual([]);
    // The dead socket is no longer listened to, should it stir.
    dead.hear({ t: 'presence', people: [{ email: 'a@x.test', name: 'A', itemId: null }] });
    dead.onclose?.({ code: 1006 });
    expect(live.people).toEqual([]);
    expect(live.connected).toBe(true);
  });

  it('sends nothing while not connected', async () => {
    const live = ready();
    socket().onclose!({ code: 1006 });
    expect(await live.answer('transfer:1', yes)).toMatchObject({ ok: false, reason: expect.stringContaining('Nothing was sent') });
    expect(FakeSocket.all[0]!.answers()).toEqual([]);
  });
});

describe('a sign-in that has run out', () => {
  it('is said, and no connection is tried until the page is loaded again', async () => {
    const live = ready();
    const asked = live.answer('transfer:1', yes);
    socket().onclose!({ code: 4401 });
    expect(live.signedOut).toBe(true);
    expect(live.connected).toBe(false);
    expect(await asked).toMatchObject({ ok: false, lost: true, reason: expect.stringContaining('sign in again') });
    jest.advanceTimersByTime(CONNECT_WAIT * 20);
    live.start();
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('is not what any other close means', () => {
    const live = ready();
    socket().onclose!({ code: 1006 });
    expect(live.signedOut).toBe(false);
  });
});

describe('a connection that never succeeds', () => {
  it('is said to have failed, and is tried again', () => {
    const live = new Live();
    live.start();
    expect(live.failed).toBe(false);
    jest.advanceTimersByTime(CONNECT_WAIT);
    expect(live.failed).toBe(true);
    jest.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
    socket().hear({ t: 'inbox', items: [] });
    expect(live.failed).toBe(false);
    jest.advanceTimersByTime(CONNECT_WAIT);
    expect(socket().closed).toBe(false);
  });
});
