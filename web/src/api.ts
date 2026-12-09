// Thin wrappers over the backend's /api/* (the app's whole control surface).
export type Account = {
  id: string; name: string; kind: string; institution: string | null; last4: string | null;
  sort: number; closed: number; notes: string | null; balance: number | null; rate: number | null; as_of: string | null; overdue: boolean;
};
export type Breakdown = {
  as_of: string;
  rows: { group: string; label: string; amount: number; detail: string | null; document_id: number | null; document: string | null }[];
};
type Split = { you: number; match: number; employer: number };
/** An investment account's activity from the feed (contributions, dividends, fund moves). */
export type InvestActivity = {
  since: string;
  months: (Split & { month: string })[];
  years: (Split & { year: string; dividends: number; fees: number })[];
  activity: ({ date: string; kind: "contribution" | "dividend" | "move"; total: number; from?: string[]; to?: string[] } & Partial<Split>)[];
  growth: { from: string; to: string; start: number; now: number; contributed: number; growth: number } | null;
};
export type Balance = { account_id: string; as_of: string; balance: number; rate: number | null; note?: string | null; document?: string | null };
export type Frequency = "weekly" | "biweekly" | "monthly" | "quarterly" | "semiannually" | "annually";
export type Recurring = {
  id: number; name: string; frequency: Frequency; amount: number | null; due_day: number | null;
  due_month: number | null; start_date: string | null; category: string | null; active: number; notes: string | null; monthly: number; missing: string[];
  /** The real charges found for it, newest first (last ~13 months). */
  charges: { posted: string; amount: number; account: string }[];
};
export type Deposit = { source: string; count: number; typical: number; last: string; total: number };
export type Income = { id: number; label: string; amount: number; per: "week" | "month" | "year" };
export type Doc = {
  id: number; added_at: string; doc_date: string | null; type: string | null; issuer: string | null; description: string | null;
  amount: number | null; applied_to: string | null; notes: string | null; drive_url: string | null;
  file_name: string | null; mime: string | null; size: number | null; account_ids: string | null;
};
export type Activity = { id: number; at: string; summary: string };
export type AccessKey = { id: string; label: string; created_at: string; last_used_at: string | null };
export type BacklogItem = { id: number; title: string; details: string | null; status: "open" | "done"; source: "dashboard" | "claude"; created_at: string; done_at: string | null };
export type FeedAccount = { feed_id: string; name: string; org: string | null; account_id: string | null; ignored: number; balance: number | null; balance_date: string | null; error: string | null };
export type BankKind = "bank" | "loan" | "investment" | "balance";
export type FeedBank = { item_id: string; institution: string; kind: BankKind; added_at: string; history_done: boolean; error: string | null; sign_in: boolean; logo: boolean; color: string | null };
export type Feed = {
  ready: boolean; connected: boolean; connected_at: string | null; last_sync_at: string | null; last_error: string | null;
  connections_used: number; connections_free: number; banks: FeedBank[]; accounts: FeedAccount[];
};
export type Txn = {
  id: number; account_id: string; account: string; posted: string; amount: number; description: string; payee: string | null; memo: string | null;
  mcc: string | null; category: string | null; category_source: string | null; notes: string | null; document_id: number | null; merchant: string;
};
export type Spending = {
  months: string[];
  by_month: { month: string; total: number; by: Record<string, number> }[];
  this_month: { category: string; spent: number; typical: number | null }[];
  top_merchants: { merchant: string; spent: number; count: number; category: string | null }[];
  repeating: { merchant: string; typical: number; months: number; last: string; category: string | null; in_budget: boolean }[];
  /** The last twelve full months by category, biggest first. */
  categories: { category: string; spent: number; monthly: number; share: number; top: { merchant: string; spent: number }[] }[];
  year: string[]; scope: string; accounts: { id: string; name: string; kind: string }[];
  n: number; uncategorized: number | null; since: string | null; latest: string | null;
};
/** Earned vs spent by month, and spending against each target (GET /api/plan). */
export type Target = { category: string; amount: number; period: "month" | "year"; spent: number };
export type Plan = {
  today: string; month_pace: number; year_pace: number;
  take_home: number; bills: number; everyday: number; pots: number; left: number;
  this_month: { earned: number; spent: number; everyday_spent: number };
  targets: Target[]; flows: { month: string; earned: number; spent: number }[];
};
export type Rule = { id: number; pattern: string; category: string };
export type DebtPoint = { as_of: string; by: Record<string, number>; total: number };
export type Overview = {
  net_worth: { value: number; as_of: string; change: number | null; prev_as_of: string | null } | null;
  debt: { value: number; as_of: string; by: Record<string, number>; change: number | null; prev_as_of: string | null } | null;
  budget: { take_home: number; fixed: number; left_over: number; fixed_share: number | null };
  net_worth_series: { as_of: string; value: number; missing: string[] }[];
  debt_series: DebtPoint[];
  due_soon: { id: number; name: string; amount: number | null; due: string }[];
  gaps: string[];
  activity: Activity[];
};

async function j<T>(r: Response): Promise<T> {
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
  return r.json();
}
const get = <T>(p: string) => fetch(p).then((r) => j<T>(r));
export const send = <T = { ok: true }>(method: string, p: string, body?: unknown) =>
  fetch(p, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => j<T>(r));

export const api = {
  overview: () => get<Overview>("/api/overview"),
  accounts: () => get<{ accounts: Account[] }>("/api/accounts").then((d) => d.accounts),
  account: (id: string) => get<{ account: Account; balances: Balance[]; breakdown: Breakdown | null; activity: InvestActivity | null }>(`/api/accounts/${encodeURIComponent(id)}`),
  balances: (kind?: string) => get<{ balances: (Balance & { name: string; kind: string })[] }>(`/api/balances${kind ? `?kind=${kind}` : ""}`).then((d) => d.balances),
  recurring: () => get<{ recurring: Recurring[] }>("/api/recurring").then((d) => d.recurring),
  income: () => get<{ income: Income[] }>("/api/income").then((d) => d.income),
  documents: () => get<{ documents: Doc[] }>("/api/documents").then((d) => d.documents),
  activity: () => get<{ activity: Activity[] }>("/api/activity").then((d) => d.activity),
  keys: () => get<{ keys: AccessKey[] }>("/api/keys").then((d) => d.keys),
  backlog: () => get<{ backlog: BacklogItem[] }>("/api/backlog").then((d) => d.backlog),
  feed: () => get<Feed>("/api/feed"),
  plan: () => get<Plan>("/api/plan"),
  spending: (months = 6, scope = "all") => get<Spending>(`/api/spending?${new URLSearchParams({ months: String(months), scope })}`),
  transactions: (q: Record<string, string> | URLSearchParams = {}) =>
    get<{ transactions: Txn[]; categories: string[]; summary: { count: number; out: number; in: number } }>(`/api/transactions?${new URLSearchParams(q)}`),
  deposits: () => get<{ deposits: Deposit[] }>("/api/income/deposits").then((d) => d.deposits),
  rules: () => get<{ rules: Rule[] }>("/api/rules").then((d) => d.rules),
  backups: () => get<{ backups: { name: string; size: number }[] }>("/api/backups").then((d) => d.backups),
  setBalance: (b: { account_id: string; as_of: string; balance: number; rate?: number | null }) => send("PUT", "/api/balances", b),
  uploadFile: (id: number, file: File) =>
    fetch(`/api/documents/${id}/file`, {
      method: "PUT", body: file,
      headers: { "Content-Type": file.type || "application/octet-stream", "X-Filename": encodeURIComponent(file.name) },
    }).then((r) => j(r)),
};
