// What the person has chosen to look at. Kept while the page is open, so that
// changing tabs loses nothing; nothing here is stored in the browser.
import type { Span } from './types';

export const view = $state<{
  currency: string | null; span: Span; month: string | null;
  /** The months whose links the dashboard last pointed to, which the upload screen then lists too. */
  linked: string[];
}>({ currency: null, span: 'month', month: null, linked: [] });
