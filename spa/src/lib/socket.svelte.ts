// The one WebSocket: the inbox, who else is here, and word of every change.
// What it holds is the server's; nothing here is stored in the browser.
import { retryDelay } from './inbox';
import type { Answer, AnswerResult, Changed, InboxItem, Last, Member, Outcome, Person, ServerFrame } from './types';

const LOST = 'The connection was lost, so your answer may or may not have been recorded. The list will show which.';
const SIGNED_OUT = 'Your sign-in ran out, so your answer may not have been recorded. Reload the page to sign in again.';
/** The code of src/live.ts for a socket whose sign-in has run out. */
const SIGN_IN_AGAIN = 4401;
const UNSENT = 'Not connected. Nothing was sent.';
/** How long an answer waits for its result before the connection is taken for dead. */
export const ANSWER_WAIT = 10_000;
/** How long a new connection has to send the inbox. */
export const CONNECT_WAIT = 15_000;

export class Live {
  you = $state.raw<Member | null>(null);
  people = $state.raw<Person[]>([]);
  inbox = $state.raw<InboxItem[]>([]);
  /** The answer behind the newest inbox, if it was one. `mine` if this page gave it. */
  last = $state.raw<(Last & { mine: boolean }) | null>(null);
  /** True once the inbox is current: it is never answered from a stale one. */
  connected = $state(false);
  /** True once an inbox has arrived at all. */
  loaded = $state(false);
  /** True from a connection that dropped or never opened until one succeeds. */
  failed = $state(false);
  /** True once the sign-in has run out. Only loading the page again mends that. */
  signedOut = $state(false);
  /** Told of each inbox as it arrives, whatever screen is open. */
  onInbox: ((items: InboxItem[]) => void) | null = null;
  /** Counts up when a part has changed, so that a screen showing it fetches it again. */
  changes = $state<Record<Changed, number>>({ uploads: 0, dashboard: 0, transactions: 0, settings: 0 });

  #ws: WebSocket | null = null;
  #attempt = 0;
  #n = 0;
  #waiting = new Map<number, (result: AnswerResult) => void>();
  #focus: string | null = null;
  #answered: string | null = null;
  #connecting: ReturnType<typeof setTimeout> | undefined;

  start(): void {
    if (this.#ws || this.signedOut) return;
    const ws = this.#ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => this.#send({ t: 'focus', itemId: this.#focus });
    ws.onmessage = ({ data }) => this.#receive(JSON.parse(data as string) as ServerFrame);
    ws.onclose = ({ code }) => {
      if (code === SIGN_IN_AGAIN) this.signedOut = true;
      this.#drop();
    };
    this.#connecting = setTimeout(() => this.#drop(), CONNECT_WAIT);
  }

  /**
   * Gives the socket up and tries again later. A half-open one may not report
   * closing for a long time, so it is let go of here and no longer listened to.
   * Nothing that was asked over it is ever sent again.
   */
  #drop(): void {
    const ws = this.#ws;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close();
    clearTimeout(this.#connecting);
    this.#ws = null;
    this.connected = false;
    this.failed = true;
    this.people = [];
    for (const answer of this.#waiting.values()) answer({ ok: false, reason: this.signedOut ? SIGNED_OUT : LOST, lost: true });
    this.#waiting.clear();
    if (!this.signedOut) setTimeout(() => this.start(), retryDelay(this.#attempt++));
  }

  /** Tells the others which item is open here. */
  focus(itemId: string | null): void {
    if (itemId === this.#focus) return;
    this.#focus = itemId;
    this.#send({ t: 'focus', itemId });
  }

  async answer(itemId: string, answer: Answer): Promise<AnswerResult> {
    const result = await this.#ask({ t: 'answer', itemId, answer });
    if (result.ok) this.#answered = itemId;
    return result;
  }

  undo(answerId: number): Promise<Outcome & { lost?: boolean }> {
    return this.#ask({ t: 'undo', answerId });
  }

  #ask(frame: object): Promise<AnswerResult> {
    if (!this.connected) return Promise.resolve({ ok: false, reason: UNSENT });
    const n = ++this.#n;
    return new Promise((resolve) => {
      const late = setTimeout(() => this.#drop(), ANSWER_WAIT);
      this.#waiting.set(n, (result) => {
        clearTimeout(late);
        resolve(result);
      });
      this.#send({ ...frame, n });
    });
  }

  #send(frame: object): void {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(frame));
  }

  #receive(frame: ServerFrame): void {
    if (frame.t === 'hello') this.you = frame.you;
    else if (frame.t === 'presence') this.people = frame.people;
    else if (frame.t === 'inbox') {
      const mine = frame.last !== undefined && frame.last.itemId === this.#answered;
      if (mine) this.#answered = null;
      this.last = frame.last ? { ...frame.last, mine } : null;
      this.inbox = frame.items;
      this.onInbox?.(frame.items);
      clearTimeout(this.#connecting);
      this.failed = false;
      // Coming back, anything may have changed while nothing was heard.
      if (!this.connected && this.loaded) this.#changed(['uploads', 'dashboard', 'transactions', 'settings']);
      this.connected = this.loaded = true;
      this.#attempt = 0;
    } else if (frame.t === 'changed') this.#changed(frame.what);
    else {
      this.#waiting.get(frame.n)?.(frame.result);
      this.#waiting.delete(frame.n);
    }
  }

  #changed(what: Changed[]): void {
    for (const part of what) this.changes[part]++;
  }
}

export const live = new Live();
