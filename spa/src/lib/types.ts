// The server's shapes, as the page sees them. What the Worker can share without
// pulling in its runtime is imported; the rest is mirrored from the file named
// above each block. Change them together.
import type { Definition } from '../../../src/parse/definition';
import type { Account, Category, ParsedRow, Rule, Tx } from '../../../src/types';

export { ACCOUNT_KINDS, CATEGORIES } from '../../../src/types';
export type { Account, Category, Definition, ParsedRow, Tx };

// src/household.ts
export type Member = { email: string; name: string };

// src/rules/inbox.ts
export type InboxTx = Tx & { accountName: string };
export type PayeeItem = {
  id: string; type: 'payee'; direction: 'out' | 'in'; payeeKey: string; name: string; sample: string;
  count: number; totalMinor: number; currency: string; txIds: number[];
  totals: { currency: string; totalMinor: number }[];
  transactions: InboxTx[];
};
export type TransferItem = { id: string; type: 'transfer'; transferId: number; out: InboxTx; in: InboxTx; rate: number | null };
export type InboxItem = PayeeItem | TransferItem;

// src/rules/answer.ts
export type Answer =
  | { type: 'category'; name: string; category: Category; oneOff: boolean }
  | { type: 'income'; name: string }
  | { type: 'refund'; name: string; category: Category }
  | { type: 'own money'; name: string }
  | { type: 'transfer'; yes: boolean };
export type AnswerResult =
  | { ok: true; answerId: number; filed: number; ruleId: number | null }
  | { ok: false; reason: string; by?: string; summary?: string;
      /** Set by the page, not the server: sent, and no result came back. */
      lost?: boolean };
export type Outcome = { ok: boolean; reason?: string };
export type AnswerEntry = { id: number; itemId: string; by: string; byEmail: string; at: string; summary: string; canUndo: boolean };

// src/live.ts
export type Changed = 'uploads' | 'dashboard' | 'transactions' | 'settings';
export type Person = Member & { itemId: string | null };
export type Last = { by: string; summary: string; itemId: string };
export type ServerFrame =
  | { t: 'hello'; you: Member }
  | { t: 'presence'; people: Person[] }
  | { t: 'inbox'; items: InboxItem[]; last?: Last }
  | { t: 'changed'; what: Changed[] }
  | { t: 'result'; n: number; result: AnswerResult };

// src/backup.ts
export type Backup = { key: string; date: string; size: number; takenAt: string };

// src/api/uploads.ts
export type UploadResult = {
  filename: string; imported: boolean;
  accountId?: number; accountName?: string;
  added?: number; existing?: number; from?: string; to?: string;
  pending?: number; pendingSkipped?: number; pendingBefore?: { count: number; earliest: string };
  reason?: string;
  needsAccount?: { id: number; name: string }[];
};
export type UploadEntry = {
  id: number; filename: string; accountId: number | null; accountName: string | null; byEmail: string; at: string;
  imported: boolean; added: number | null; existing: number | null; from: string | null; to: string | null; reason: string | null;
};
export type UploadMonth = { uploads: UploadEntry[]; missingAccounts: { id: number; name: string }[] };

// src/api/transfers.ts
export type Transfer = { id: number; status: 'linked' | 'uncertain'; rate: number | null; out: InboxTx; in: InboxTx };

// src/api/settings.ts, the parts the page reads
export type Currencies = { primary: string; secondary: string };
export type Money = { amountMinor: number; currency: string };
export type AccountFields = Omit<Account, 'id'>;
export type RuleRow = Rule & { createdAt: string };
export type ListedAccount = Account & { hasTransactions: boolean };
export type Settings = {
  members: Member[]; accounts: ListedAccount[]; definitions: Definition[]; rules: RuleRow[];
  settings: {
    currencies: Currencies | null; budget: Money | null; oneOffAllowance: Money | null; fallbackRate: number | null;
  };
};
/** Settings saved together. `ratePair` is the pair a rate sent without one was typed for. */
export type SettingsChange = Partial<Settings['settings']> & { ratePair?: Currencies };
/** What reading a file with a format gives: the first rows of it, or why not. */
export type TestResult = { ok: true; rows: ParsedRow[]; count: number } | { ok: false; reason: string };

// src/report/dashboard.ts
export type Span = 'month' | 'quarter' | 'year';
export type BudgetMissing = 'no rate' | 'other currency' | null;
export type Parts = { recurringMinor: number; oneOffMinor: number; toSortMinor: number };
export type Attention = {
  kind: 'to sort' | 'uncertain transfer' | 'automatic link' | 'missing file' | 'reversed payment' | 'no rate';
  text: string; link?: string;
};
export type Dashboard = {
  span: Span; months: string[]; currency: string; rate: number | null;
  budgetMinor: number; spentMinor: number; recurringMinor: number; oneOffMinor: number; toSortMinor: number;
  incomeMinor: number; pendingMinor: number; pendingCount: number; pendingLeftOut: number;
  categories: { category: Category; recurringMinor: number; oneOffMinor: number }[];
  oneOffs: { txId: number; name: string; category: Category; date: string; amountMinor: number }[];
  trend: ({ month: string } & Parts)[];
  attention: Attention[]; budgetComplete: boolean; spendingComplete: boolean; incomeComplete: boolean;
  budgetMissing: BudgetMissing;
};

// src/report/next-month.ts
export type NextMonth = {
  month: string; months: string[]; emptyMonths: string[]; currency: string; budgetMinor: number;
  bills: { payeeKey: string; name: string; category: Category | null; amountMinor: number }[];
  everyday: { category: Category; averageMinor: number }[];
  oneOffAllowanceMinor: number; totalMinor: number; budgetComplete: boolean; attention: Attention[];
  allowanceComplete: boolean; spendingComplete: boolean; budgetMissing: BudgetMissing;
};

// src/api/reports.ts
export type ListedTx = InboxTx & { filename: string; other: InboxTx | null };
export type TxList = { transactions: ListedTx[]; truncated: boolean };

// src/rules/answer.ts
export type Correction = { category?: Category; oneOff?: boolean; kind?: 'spend' | 'income' | 'refund' | 'transfer'; unlink?: true };
