<script lang="ts">
  import { tick } from 'svelte';
  import * as api from '../lib/api';
  import { backupName, fileSize, restoredMessage, restoreQuestion, thenRefresh } from '../lib/backups';
  import { latest } from '../lib/latest';
  import { importSummary } from '../lib/settings';
  import { Forms } from '../lib/sending.svelte';
  import { load } from '../lib/settings.svelte';
  import { live } from '../lib/socket.svelte';
  import type { Backup } from '../lib/types';
  import Confirm from './Confirm.svelte';

  const forms = new Forms();
  const sending = $derived(forms.of('import'));
  let chosen = $state.raw<File | null>(null);
  let input: HTMLInputElement;

  const restoring = $derived(forms.of('restore'));
  let backups = $state.raw<Backup[] | null>(null);
  let unlisted = $state('');
  let heading: HTMLHeadingElement;

  const take = latest<Backup[]>((value) => (backups = value), (reason) => (unlisted = reason));
  const list = () => take(api.backups());
  // A restore, here or in another window, is announced as a change of settings and adds a snapshot.
  $effect(() => {
    void live.changes.settings;
    list();
  });

  async function restore(backup: Backup) {
    if (restoring.busy) return;
    await forms.run('restore', async () => {
      await thenRefresh(() => api.restore(backup.key), list);
      await load();
      return restoredMessage(backup);
    });
    await tick();
    // Gone if the person has moved to another screen meanwhile.
    heading?.focus();
  }

  function send(event: Event) {
    event.preventDefault();
    const file = chosen;
    if (sending.busy) return;
    forms.run('import', async () => {
      if (!file) throw new Error('Choose a file first.');
      const text = await file.text();
      await api.importSettings(text);
      chosen = null;
      if (input) input.value = '';
      await load();
      return importSummary(text);
    });
  }
</script>

<section aria-labelledby="s-backup">
  <h2 id="s-backup">Export and import</h2>
  <p class="help">The export is one file holding the bank formats, rules, accounts and settings. The rules hold payee
    names, and the file holds both people's email addresses. It does not hold display names, transactions or uploaded
    files. It describes your banks, so keep it out of public places.</p>
  <p><a class="btn" href="/api/export" download="budget-settings.json">Export settings</a></p>

  <form onsubmit={send}>
    <label class="field"><span>Settings file to import</span>
      <input bind:this={input} type="file" accept=".json,application/json" aria-describedby="import-warning"
        onchange={() => { chosen = input.files?.[0] ?? null; forms.clear('import'); }}></label>
    <p class="quiet help" id="import-warning">Import adds and replaces. An account in the file replaces the one here with
      the same internal number, so a file from another household can overwrite your accounts.</p>
    <button class="btn" type="submit" aria-disabled={sending.busy}>Import</button>
    <p role="status" class:bad={sending.bad}>{sending.said}</p>
  </form>

  <h3 tabindex="-1" bind:this={heading}>Daily backups</h3>
  <p class="help">Everything entered here is backed up once a day, and each backup is kept for thirty days. Restoring
    one does not remove uploaded files.</p>
  <p role="status" class:bad={restoring.bad}>{restoring.said}</p>
  {#if unlisted}<p class="bad" role="alert">{unlisted}</p>{/if}
  {#if backups && !backups.length}
    <p class="quiet">No backups yet. The first is taken overnight.</p>
  {:else if backups}
    <ul class="backups">
      {#each backups as backup (backup.key)}
        <li>
          <span>{backupName(backup)}</span>
          <span class="quiet">{fileSize(backup.size)}</span>
          <Confirm label="Restore" name="Restore: {backupName(backup)}" question={restoreQuestion(backup)}
            yes="Restore" busy={restoring.busy} confirm={() => restore(backup)} />
        </li>
      {/each}
    </ul>
  {/if}
</section>
