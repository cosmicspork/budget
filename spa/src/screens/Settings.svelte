<script lang="ts">
  import { load, page } from '../lib/settings.svelte';
  import { live } from '../lib/socket.svelte';
  import SettingsAccounts from './SettingsAccounts.svelte';
  import SettingsBackup from './SettingsBackup.svelte';
  import SettingsFormats from './SettingsFormats.svelte';
  import SettingsHousehold from './SettingsHousehold.svelte';
  import SettingsRules from './SettingsRules.svelte';

  // A first upload changes which accounts are fixed, and is announced as a change of transactions.
  $effect(() => {
    void live.changes.settings;
    void live.changes.transactions;
    load();
  });
</script>

<div class="head"><h1 tabindex="-1">Settings</h1></div>
{#if page.failed}<p class="bad gap" role="alert">{page.failed}</p>{/if}

{#if page.household}
  <div class="settings">
    <SettingsHousehold household={page.household} />
    <SettingsAccounts household={page.household} />
    <SettingsFormats household={page.household} />
    <SettingsRules household={page.household} />
    <SettingsBackup />
  </div>
{/if}
