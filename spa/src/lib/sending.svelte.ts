// What became of each form's sending. Each form has its own, so that one in
// flight neither holds up another nor lends it its result.

export type Sent = { busy: boolean; said: string; bad: boolean };

const IDLE: Sent = { busy: false, said: '', bad: false };

/** Make it when the component is made, so that reading a form not yet sent is followed. */
export class Forms {
  #sent = $state<Record<string, Sent>>({});

  of(form: string): Sent {
    return this.#sent[form] ?? IDLE;
  }

  clear(form: string): void {
    if (!this.of(form).busy) delete this.#sent[form];
  }

  /**
   * `work` returns what to say; a refusal is shown as the server gave it. False
   * if it failed, or if this form is still sending and nothing was done.
   */
  async run(form: string, work: () => Promise<string>): Promise<boolean> {
    if (this.of(form).busy) return false;
    this.#sent[form] = { busy: true, said: '', bad: false };
    try {
      this.#sent[form] = { busy: false, said: await work(), bad: false };
      return true;
    } catch (error) {
      this.#sent[form] = { busy: false, said: (error as Error).message, bad: true };
      return false;
    }
  }
}
