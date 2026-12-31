export const CATEGORIES = ["Groceries", "Eating out", "Transport", "Health", "Shopping",
  "Utilities", "Subscriptions", "Building fees", "Home loan", "Other"] as const;
export type Category = (typeof CATEGORIES)[number];
export const ACCOUNT_KINDS = ["current", "savings", "credit card", "transfer service"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];
export type Account = { id: number; name: string; ownerEmail: string; currency: string;
  kind: AccountKind; definitionId: string | null };
export type TxKind = "unsorted" | "spend" | "income" | "refund" | "transfer" | "reversed";
export type Source = "none" | "rule" | "answer" | "hand" | "auto";
/** `exp` is when the sign-in runs out, in seconds since 1970. */
export type Identity = { email: string; exp: number };

export type ParsedRow = {
  date: string; amountMinor: number; description: string; pending: boolean;
  /** The currency the file names for the row, in capitals, if the format reads one. */
  currency?: string;
  id?: string; reference?: string; balanceMinor?: number;
  otherAmountMinor?: number; otherCurrency?: string; rate?: number;
};
export type ParseResult =
  | { ok: true; rows: ParsedRow[] }
  | { ok: false; reason: string };

export type Tx = {
  id: number; accountId: number; date: string; amountMinor: number; currency: string;
  description: string; pending: boolean; payeeKey: string; uploadId: number;
  kind: TxKind; category: Category | null; oneOff: boolean; source: Source;
  ruleId: number | null; transferId: number | null; reversalOf: number | null;
  otherAmountMinor: number | null; otherCurrency: string | null; rate: number | null;
};
export const RULE_KINDS = ["category", "income", "refund", "own money"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
/** A payee has at most one rule for money going out and one for money coming in. */
export type Rule = { id: number; payeeKey: string; direction: "out" | "in"; name: string;
  kind: RuleKind; category: Category | null; createdBy: string };
