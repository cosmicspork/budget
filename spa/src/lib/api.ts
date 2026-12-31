import type {
  AccountFields, AnswerEntry, Backup, Correction, Dashboard, Definition, Member, NextMonth, Outcome, Settings, SettingsChange, Span, TestResult,
  Transfer, TxList, UploadMonth, UploadResult,
} from './types';
import { tooMuch } from './upload';

export type { Member };

/** Fails without sending where the server would not take that much. */
async function postFiles<T>(path: string, files: File[], form: FormData): Promise<T> {
  const reason = tooMuch(files);
  if (reason) throw new Error(reason);
  return request<T>(path, { method: 'POST', body: form });
}

/** Fails with the server's reason where it gives one. */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    const reason = await res.json().then((body: { reason?: string }) => body.reason, () => undefined);
    throw new Error(reason ?? `${init?.method ?? 'GET'} ${path}: ${res.status}`);
  }
  return (await res.json()) as T;
}

export const me = () => request<Member>('/api/me');
export const settings = () => request<Settings>('/api/settings');
export const uploads = (month: string) => request<UploadMonth>(`/api/uploads?month=${month}`);
export const linked = (month: string) => request<Transfer[]>(`/api/transfers?month=${month}&status=linked`);
export const answers = () => request<AnswerEntry[]>('/api/answers?limit=20');

/** `accounts` names the account for a file, by the name its result came under. */
export async function upload(files: File[], accounts: Record<string, string> = {}): Promise<UploadResult[]> {
  const form = new FormData();
  for (const file of files) form.append('file', file);
  for (const [filename, id] of Object.entries(accounts)) form.set(`account:${filename}`, id);
  return (await postFiles<{ results: UploadResult[] }>('/api/uploads', files, form)).results;
}

/** Without a month, the latest with a posted transaction; without a currency, the household's first. */
export const dashboard = (span: Span, month: string | null, currency: string | null) =>
  request<Dashboard>(`/api/dashboard?${new URLSearchParams({ span, ...month && { month }, ...currency && { currency } })}`);

/** Estimated from the three months that end with `after`. */
export const nextMonth = (after: string, currency: string | null) =>
  request<NextMonth>(`/api/next-month?${new URLSearchParams({ after, ...currency && { currency } })}`);

/** `filters` is the JSON that `lib/transactions.ts` writes. It is not in the address, which is logged. */
export const transactions = (filters: string) => request<TxList>('/api/transactions/search', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: filters,
});

export const correct = (transactionId: number, change: Correction) => request<Outcome>(`/api/transactions/${transactionId}`, {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
});

export const unlink = (transactionId: number) => correct(transactionId, { unlink: true });

// ---- settings ----------------------------------------------------------------

const send = <T>(method: string, path: string, body?: string) => request<T>(path, {
  method, ...body !== undefined && { headers: { 'Content-Type': 'application/json' }, body },
});
const put = <T>(path: string, value: unknown) => send<T>('PUT', path, JSON.stringify(value));
const at = (resource: string, key: string | number) => `/api/${resource}/${encodeURIComponent(key)}`;

/** All of them or none. */
export const saveSettings = (change: SettingsChange) => put('/api/settings', change);
export const saveMember = (email: string, name: string) => put('/api/members', { email, name });
export const createAccount = (fields: AccountFields) => send('POST', '/api/accounts', JSON.stringify(fields));
export const saveAccount = (id: string, fields: AccountFields) => put(at('accounts', id), fields);
export const deleteAccount = (id: string) => send('DELETE', at('accounts', id));
export const createDefinition = (definition: Definition) => send('POST', '/api/definitions', JSON.stringify(definition));
export const saveDefinition = (definition: Definition) => put(at('definitions', definition.id), definition);
export const deleteDefinition = (id: string) => send('DELETE', at('definitions', id));
export const deleteRule = (id: number) => send<{ returned: number }>('DELETE', at('rules', id));
/** `file` is the text of an export, sent as it is. */
export const importSettings = (file: string) => send('POST', '/api/import', file);

export const backups = async () => (await request<{ backups: Backup[] }>('/api/backups')).backups;
/** Replaces everything with what the backup holds. */
export const restore = (key: string) => send('POST', '/api/restore', JSON.stringify({ key }));

/** Reads a file with a definition that need not be saved. The server stores nothing. */
export function testDefinition(definition: string, file: File): Promise<TestResult> {
  const form = new FormData();
  form.set('definition', definition);
  form.set('file', file);
  return postFiles<TestResult>('/api/definitions/test', [file], form);
}
