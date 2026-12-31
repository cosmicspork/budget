<script lang="ts">
  import * as api from '../lib/api';
  import { dirty, held, type Held } from '../lib/drafts';
  import { count, day } from '../lib/format';
  import { Forms } from '../lib/sending.svelte';
  import { checkText, sameJson, testAmount } from '../lib/settings';
  import { load, page, store } from '../lib/settings.svelte';
  import type { TestResult } from '../lib/types';
  import Confirm from './Confirm.svelte';
  import Stale from './Stale.svelte';

  /** `id` is null for a format not yet saved. */
  let { id, linked, used, moved }: {
    id: string | null; linked: boolean; used: boolean; moved: (message: string) => void;
  } = $props();

  /** Saving or deleting is `save`, a test is `test`. */
  const forms = new Forms();
  const sending = $derived(forms.of('save'));
  const testing = $derived(forms.of('test'));
  /** For the ids in the page: a format's own id may be anything, this cannot be another's. */
  const uid = $props.id();
  const form = $derived<Held<string> | undefined>(id === null ? page.newFormat ?? undefined : page.drafts.formats[id]);
  // A deleted format is saved as a new one, so its id is free to be anything.
  const checked = $derived(checkText(form?.value ?? '', form?.gone ? undefined : id ?? undefined));
  const title = $derived(checked.ok ? checked.definition.name
    : page.household?.definitions.find((definition) => definition.id === id)?.name ?? 'New format');

  /** The result of the last test, and the text it was made with. The file is not kept. */
  let tested = $state.raw<{ text: string; places: number; result: TestResult } | null>(null);
  let input = $state<HTMLInputElement>();
  let open = $state(initiallyOpen());

  function initiallyOpen(): boolean {
    const now = id === null ? null : page.drafts.formats[id];
    return !now || dirty(now, sameJson);
  }

  const set = (next: Held<string>) => {
    if (id === null) page.newFormat = next;
    else page.drafts.formats[id] = next;
  };
  const discard = () => {
    if (id === null) page.newFormat = null;
    else delete page.drafts.formats[id];
  };

  async function save(event: Event) {
    event.preventDefault();
    if (!checked.ok || sending.busy) return;
    const { definition } = checked;
    const create = id === null || form!.gone;
    let made = '';
    await forms.run('save', async () => {
      if (!create) {
        await store(() => page.drafts.formats[id!], set, () => api.saveDefinition(definition), sameJson);
        return 'Saved.';
      }
      const sent = form!.value;
      await api.createDefinition(definition);
      // Anything typed while it was on its way stays typed.
      const now = id === null ? page.newFormat!.value : page.drafts.formats[id]!.value;
      discard();
      page.drafts.formats[definition.id] = { ...held(sent), value: now };
      await load();
      made = `Saved the format ${definition.name}.`;
      return made;
    });
    if (made) moved(made);
  }

  async function test() {
    const file = input!.files?.[0];
    // The file goes to the server and nowhere else; the input lets go of it at once.
    input!.value = '';
    if (!file || !checked.ok || testing.busy) return;
    const text = form!.value;
    const places = checked.definition.minorUnits;
    tested = null;
    await forms.run('test', async () => {
      const result = await api.testDefinition(text, file);
      tested = { text, places, result };
      return result.ok ? `The file reads. ${count(result.count, 'row')}.` : '';
    });
  }

  async function remove() {
    const name = title;
    const done = await forms.run('save', async () => {
      await api.deleteDefinition(id!);
      discard();
      await load();
      return `Deleted ${name}.`;
    });
    if (done) moved(`Deleted ${name}.`);
  }
</script>

{#if form}
  <details class="format" bind:open>
    <summary>{title}{#if id === null}{' '}(not saved yet){:else if dirty(form, sameJson)}{' '}(unsaved changes){/if}</summary>
    <form onsubmit={save}>
      <label class="field full"><span>Definition of {title}, as JSON</span>
        <textarea id="text-{uid}" data-draft={id === null ? '' : undefined} rows="18" spellcheck="false" autocapitalize="off" autocomplete="off"
          bind:value={form.value} aria-invalid={!checked.ok} aria-describedby="check-{uid}"
          oninput={() => forms.clear('save')}></textarea></label>
      <p id="check-{uid}" role="status" class:bad={!checked.ok} class:quiet={checked.ok}>
        {checked.ok ? 'The definition is well formed.' : checked.reason}</p>
      {#if used}
        <p class="quiet help">Transactions have been read with this format, so its identity and minorUnits cannot be
          changed.</p>
      {/if}
      {#if linked}<p class="quiet help">An account uses this format, so it cannot be deleted.</p>{/if}
      <Stale {form} busy={sending.busy} {set} drop={discard} what="This format" />
      <div class="acts">
        <button class="btn" type="submit" disabled={!checked.ok} aria-disabled={sending.busy}>Save format</button>
        <button class="btn" type="button" disabled={!checked.ok} aria-disabled={testing.busy}
          onclick={() => !testing.busy && input!.click()}>
          Test with a file</button>
        <input bind:this={input} type="file" accept=".csv,.txt,.zip" hidden onchange={test}>
        {#if id === null}
          <Confirm label="Discard" name="Discard the new format" question="Discard this new format?" yes="Discard format"
            confirm={() => { discard(); moved('Discarded the new format.'); }} />
        {:else if !linked && !form.gone}
          <Confirm label="Delete" name="Delete {title}" question="Delete the format {title}?" yes="Delete format"
            busy={sending.busy} confirm={remove} />
        {/if}
      </div>
      <p role="status" class:bad={sending.bad}>{sending.said}</p>
      <p class="quiet small">A test reads the file and keeps none of it. Nothing is imported.</p>

      <p role="status" class:bad={testing.bad}>{testing.busy ? 'Reading the file...' : testing.said}</p>
      {#if tested}
        {#if tested.text !== form.value}<p class="stale">The definition has changed since this test.</p>{/if}
        {#if !tested.result.ok}
          <p class="bad" role="alert">{tested.result.reason}</p>
        {:else if tested.result.count}
          <div class="scroll">
            <table>
              <caption class="sr">The first rows of the tested file</caption>
              <thead><tr><th scope="col">Date</th><th scope="col">Description</th><th scope="col" class="num">Amount</th><th scope="col" class="num">Balance</th>
                <th scope="col">Pending</th></tr></thead>
              <tbody>
                {#each tested.result.rows as row}
                  <tr>
                    <td class="when">{day(row.date)}</td>
                    <td class="raw">{row.description}</td>
                    <td class="num">{testAmount(row.amountMinor, tested.places)}</td>
                    <td class="num">{row.balanceMinor === undefined ? '' : (row.balanceMinor / 10 ** tested.places).toFixed(tested.places)}</td>
                    <td>{row.pending ? 'Pending' : ''}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          {#if tested.result.count > tested.result.rows.length}
            <p class="quiet small">The first {tested.result.rows.length} of {tested.result.count} rows.</p>
          {/if}
        {/if}
        <p class="gap-top"><button class="link" type="button" onclick={() => { tested = null; forms.clear('test'); }}>
          Clear the test result</button></p>
      {/if}
    </form>
  </details>
{/if}
