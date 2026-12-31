<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { me } from './lib/api';
  import { list } from './lib/format';
  import { live } from './lib/socket.svelte';
  import Dashboard from './screens/Dashboard.svelte';
  import Inbox from './screens/Inbox.svelte';
  import NextMonth from './screens/NextMonth.svelte';
  import Settings from './screens/Settings.svelte';
  import Transactions from './screens/Transactions.svelte';
  import Upload from './screens/Upload.svelte';

  const TABS = [
    ['upload', 'Upload'], ['inbox', 'Inbox'], ['dashboard', 'Dashboard'], ['next', 'Next month'],
    ['list', 'Transactions'], ['settings', 'Settings'],
  ] as const;
  type Tab = (typeof TABS)[number][0];

  const fromHash = (): Tab => TABS.find(([id]) => `#${id}` === location.hash)?.[0] ?? 'upload';
  let tab = $state(fromHash());
  const title = $derived(TABS.find(([id]) => id === tab)![1]);

  const signedIn = me();
  onMount(() => live.start());

  /** Says which screen it is now to someone who cannot see it, and starts the keyboard there. */
  async function show() {
    tab = fromHash();
    await tick();
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
    scrollTo(0, 0);
  }
</script>

<svelte:window onhashchange={show} />
<svelte:head><title>{title} - budget</title></svelte:head>

<header class="top">
  <div class="top-in">
    <span class="brand">budget</span>
    <nav class="tabs" aria-label="Screens">
      {#each TABS as [id, name] (id)}
        <a class="tab" href="#{id}" aria-current={tab === id ? 'page' : undefined}>
          {name}{id === 'inbox' && live.inbox.length ? ` (${live.inbox.length})` : ''}
        </a>
      {/each}
    </nav>
    <div class="here" aria-live="polite">
      {#if live.signedOut}
        <span class="bad">Signed out</span>
      {:else if !live.connected && (live.loaded || live.failed)}
        <span class="bad">{live.loaded ? 'Reconnecting' : 'Cannot connect. Trying again.'}</span>
      {:else if live.people.length}
        {list(live.people.map((person) => person.name))} {live.people.length === 1 ? 'is' : 'are'} here
      {/if}
    </div>
  </div>
</header>

<main>
  {#await signedIn catch}
    <p role="alert" class="bad">Could not load. Reload the page to sign in again.</p>
  {/await}
  {#if live.signedOut}
    <p role="alert" class="bad gap-bottom">Your sign-in has run out, and this page is no longer kept up to date.
      <button class="link" type="button" onclick={() => location.reload()}>Sign in again</button></p>
  {/if}
  {#if tab === 'upload'}
    <Upload />
  {:else if tab === 'inbox'}
    <Inbox />
  {:else if tab === 'dashboard'}
    <Dashboard />
  {:else if tab === 'next'}
    <NextMonth />
  {:else if tab === 'list'}
    <Transactions />
  {:else}
    <Settings />
  {/if}
</main>
