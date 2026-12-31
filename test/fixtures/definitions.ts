// One invented definition per file shape. None describes a real institution.
import type { Definition } from "../../src/parse/definition";

export const shape1: Definition = {
  id: "shape-1",
  name: "Card with pending rows",
  recognise: { headerIncludes: ["Date", "Description", "Amount", "Status"] },
  table: { headerIncludes: ["Date", "Description", "Amount", "Status"], split: "csv" },
  columns: { date: "Date", description: "Description", amount: "Amount", status: "Status" },
  date: "YYYY-MM-DD",
  // This file shows spending as positive, so the sign is flipped.
  amount: { style: "signed", flip: true },
  identity: "count",
  pending: { pendingValue: "Pending" },
  minorUnits: 2,
};

export const shape2: Definition = {
  id: "shape-2",
  name: "Withdrawals and deposits",
  recognise: { headerIncludes: ["Money out", "Money in", "Balance"] },
  table: { headerIncludes: ["Date", "Money out", "Money in"], split: "csv" },
  columns: { date: "Date", description: "Description", debit: "Money out", credit: "Money in", balance: "Balance" },
  date: "MM/DD/YYYY",
  amount: { style: "debit-credit" },
  identity: "balance",
  checkBalance: { direction: "held", order: "oldest-first" },
  minorUnits: 2,
};

export const shape3: Definition = {
  id: "shape-3",
  name: "Statement with preamble and flag",
  recognise: { textPattern: "Account statement", headerIncludes: ["Details", "Flag"] },
  table: { headerIncludes: ["Date", "Details", "Flag"], footerPattern: "^Notes", split: "csv" },
  columns: {
    date: "Date", description: "Details", reference: "Reference",
    amount: "Amount", flag: "Flag", balance: "Balance",
  },
  date: "DD-MM-YYYY HH:mm:ss",
  amount: { style: "flag", debitFlag: "D", creditFlag: "C" },
  identity: "reference",
  payeePattern: "^PAY/([^/]+)",
  checkBalance: { direction: "held", order: "newest-first" },
  minorUnits: 2,
};

export const shape4: Definition = {
  id: "shape-4",
  name: "Padded text",
  recognise: { headerIncludes: ["Details", "Debit", "Credit"], filenamePattern: "\\.txt$" },
  table: { headerIncludes: ["Date", "Details", "Balance"], split: "padded-csv" },
  columns: {
    date: "Date", description: "Details", debit: "Debit", credit: "Credit",
    reference: "Reference", balance: "Balance",
  },
  date: "DD/MM/YY",
  amount: { style: "debit-credit" },
  identity: "reference",
  checkBalance: { direction: "held", order: "oldest-first" },
  minorUnits: 2,
};

export const shape5: Definition = {
  id: "shape-5",
  name: "Transfer service balance",
  recognise: { headerIncludes: ["ID", "Balance", "Rate"] },
  table: { headerIncludes: ["ID", "Amount"], split: "csv" },
  columns: {
    id: "ID", date: "Date", description: "Details", amount: "Amount",
    balance: "Balance", rate: "Rate",
    otherAmount: "Other amount", otherCurrency: "Other currency",
  },
  date: "DD-MM-YYYY",
  amount: { style: "signed" },
  identity: "id",
  checkBalance: { direction: "held", order: "oldest-first" },
  minorUnits: 2,
};

export const all: Definition[] = [shape1, shape2, shape3, shape4, shape5];
