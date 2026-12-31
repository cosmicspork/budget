// Invented statements for the transfer and reversal tests.
import type { Definition } from "../../src/parse/definition";
import { shape1 } from "./definitions";

/** Signed amounts as the file gives them, with a status column for pending rows. */
export const plain: Definition = {
  ...shape1, id: "plain", amount: { style: "signed" },
  columns: { ...shape1.columns, otherAmount: "Other amount", otherCurrency: "Other currency" },
};

/**
 * A row is [date, description, amount], then "Pending" if it has not posted, and
 * on a conversion the amount and currency of the other side.
 */
export type Rows = string[][];

export const ruled: Record<"current" | "savings", Rows> = {
  current: [["2026-12-03", "TO RAINY DAY", "-50.00"]],
  savings: [["2026-12-04", "FROM EVERYDAY", "50.00"]],
};

export const several: Record<"current" | "third" | "card", Rows> = {
  current: [["2026-12-03", "CARD PAYMENT", "-50.00"], ["2026-12-10", "MOVE", "-7.00"],
    ["2026-12-20", "ACME", "-9.00"], ["2026-12-22", "ACME", "9.00"]],
  third: [["2026-12-10", "MOVE", "-7.00"]],
  card: [["2026-12-04", "PAYMENT RECEIVED", "50.00"], ["2026-12-10", "IN", "7.00"]],
};

export const bouncedLate: Record<"elsewhere" | "before" | "after", Rows> = {
  elsewhere: [["2026-12-03", "IN", "25.00"]],
  before: [["2026-12-03", "ACME", "-25.00"]],
  after: [["2026-12-03", "ACME", "-25.00"], ["2026-12-07", "Acme", "25.00"]],
};

/** A payment that bounces, beside a row of the same size in another account. */
export const bounce: Rows = [["2026-12-03", "ACME", "-25.00"], ["2026-12-04", "ACME", "25.00"]];
export const unrelated: Record<"spend" | "receipt", Rows> = {
  spend: [["2026-12-04", "KIOSK", "-25.00"]],
  receipt: [["2026-12-03", "GIFT", "25.00"]],
};

/** One send through a transfer service, as the four files that show it. */
export const send: Record<"current" | "serviceEur" | "serviceGbp" | "savings", Rows> = {
  current: [["2026-12-01", "TOP UP SERVICE", "-1000.85"]],
  serviceEur: [["2026-12-02", "MONEY ADDED", "1000.85"], ["2026-12-02", "CONVERTED TO GBP", "-995.25", "Posted", "845.96", "GBP"],
    ["2026-12-02", "SERVICE FEE", "-5.60"]],
  serviceGbp: [["2026-12-02", "CONVERTED FROM EUR", "845.96"], ["2026-12-02", "SENT TO SAVINGS", "-845.96"]],
  savings: [["2026-12-03", "RECEIVED", "845.96"]],
};

export const rated: Record<"current" | "savings", Rows> = {
  current: [["2026-12-03", "TOP UP", "-100.00"]],
  savings: [["2026-12-04", "RECEIVED", "85.00"]],
};
export const added: Rows = [["2026-12-03", "ADDED", "100.00"]];

export const pendingCase: Record<"savings" | "held" | "posted", Rows> = {
  savings: [["2026-12-03", "IN", "50.00"]],
  held: [["2026-12-03", "OUT", "-50.00", "Pending"], ["2026-12-01", "ACME", "-9.00"], ["2026-12-04", "ACME", "9.00", "Pending"]],
  posted: [["2026-12-01", "ACME", "-9.00"], ["2026-12-03", "OUT", "-50.00"], ["2026-12-04", "ACME", "9.00"]],
};

export const single: Record<"out" | "in", Rows> = {
  out: [["2026-12-03", "OUT", "-50.00"]],
  in: [["2026-12-03", "IN", "50.00"]],
};
export const later: Record<"out" | "in", Rows> = {
  out: [["2026-12-20", "OUT AGAIN", "-30.00"]],
  in: [["2026-12-20", "IN AGAIN", "30.00"]],
};

export const overTheMonth: Record<"out" | "in", Rows> = {
  out: [["2026-12-31", "OUT", "-50.00"]],
  in: [["2027-01-02", "IN", "50.00"]],
};
