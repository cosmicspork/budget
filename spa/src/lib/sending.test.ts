import { describe, expect, it } from 'bun:test';
import { compileModule } from 'svelte/compiler';

// The state is held in runes, which the Svelte compiler has to see to.
Bun.plugin({
  name: 'svelte-modules',
  setup(build) {
    build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
      const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(await Bun.file(path).text());
      return { contents: compileModule(js, { filename: path }).js.code, loader: 'js' };
    });
  },
});
const { Forms } = await import('./sending.svelte');

/** A write that waits to be told how it ended. */
function write() {
  let end!: (error?: Error) => void;
  const log: string[] = [];
  const work = (name: string) => () => {
    log.push(name);
    return new Promise<string>((resolve, reject) => (end = (error) => (error ? reject(error) : resolve(`Saved ${name}.`))));
  };
  return { log, work, end: (error?: Error) => end(error) };
}

describe('sending from one form while another is in flight', () => {
  it('sends both, and each form says only what became of its own', async () => {
    const forms = new Forms();
    const one = write(), two = write();
    const first = forms.run('1', one.work('1'));
    const second = forms.run('2', two.work('2'));
    expect([one.log, two.log]).toEqual([['1'], ['2']]);
    expect([forms.of('1').busy, forms.of('2').busy]).toEqual([true, true]);
    two.end(new Error('Refused.'));
    one.end();
    expect(await Promise.all([first, second])).toEqual([true, false]);
    expect([forms.of('1').said, forms.of('2').said]).toEqual(['Saved 1.', 'Refused.']);
    expect(forms.of('2').bad).toBe(true);
  });

  it('sends nothing and says nothing for a second press of the same form', async () => {
    const forms = new Forms();
    const one = write();
    const first = forms.run('1', one.work('first'));
    expect(await forms.run('1', one.work('second'))).toBe(false);
    expect(one.log).toEqual(['first']);
    expect(forms.of('1').said).toBe('');
    one.end();
    await first;
    expect(forms.of('1').busy).toBe(false);
  });
});
