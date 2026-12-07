// Derived numbers. Kept server-side so the PWA and the CLI see the same figures.
import { config } from "./config";
import { db } from "./store";
import { feedStatus } from "./feed";
import { NOT_SPENDING } from "./transactions";

type Account = { id: string; name: string; kind: string; institution: string | null; closed: number; sort: number };
type Bal = { account_id: string; as_of: string; balance: number; rate: number | null };

const DAY = 86_400_000;
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY;
// Local (TZ) calendar date, so "today" and backup names follow the owner's clock, not UTC.
export const today = () => new Date().toLocaleDateString("en-CA");

function load() {
  const accounts = db().prepare("SELECT * FROM accounts ORDER BY sort, name").all() as Account[];
  const balances = db().prepare("SELECT account_id, as_of, balance, rate FROM balances ORDER BY as_of").all() as Bal[];
  const byAccount = new Map<string, Bal[]>();
  for (const b of balances) (byAccount.get(b.account_id) ?? byAccount.set(b.account_id, []).get(b.account_id)!).push(b);
  return { accounts, balances, byAccount };
}

/** The latest balance on or before `date`, if one exists. */
function at(rows: Bal[] | undefined, date: string): Bal | undefined {
  let hit: Bal | undefined;
  for (const r of rows ?? []) if (r.as_of <= date) hit = r;
  return hit;
}

const isDebt = (a: Account) => a.kind === "loan";
const isCard = (a: Account) => a.kind === "card";

/**
 * Net worth at a date = fresh asset balances − fresh card balances. A balance
 * older than STALE_DAYS doesn't count; that account is reported as missing.
 */
function netWorthAt(data: ReturnType<typeof load>, date: string) {
  let value = 0;
  const missing: string[] = [];
  for (const a of data.accounts) {
    if (isDebt(a) || a.closed) continue;
    const b = at(data.byAccount.get(a.id), date);
    if (!b || days(b.as_of, date) > config.staleDays) { missing.push(a.id); continue; }
    value += isCard(a) ? -b.balance : b.balance;
  }
  return { value, missing };
}

export function netWorthSeries() {
  const data = load();
  const nonLoan = new Set(data.accounts.filter((a) => !isDebt(a)).map((a) => a.id));
  const assets = data.accounts.filter((a) => !isDebt(a) && !isCard(a) && !a.closed).map((a) => a.id);
  const dates = [...new Set(data.balances.filter((b) => nonLoan.has(b.account_id)).map((b) => b.as_of))].sort();
  // Only plot dates where every open asset account has a fresh value; earlier
  // dates would undercount (most accounts weren't tracked yet). The exception:
  // a small account first logged later (under 2% of assets then, like an HSA
  // added after the fact) doesn't erase the dates before it was tracked.
  const lateSmall = new Map<string, string>();
  for (const id of assets) {
    const first = data.byAccount.get(id)?.[0];
    if (first && first.balance < 0.02 * netWorthAt(data, first.as_of).value) lateSmall.set(id, first.as_of);
  }
  // One point per month (its latest date), so statements closing mid-month
  // don't add points where half the accounts still carry older values.
  const monthly = [...new Map(dates.map((d) => [d.slice(0, 7), d])).values()];
  return monthly
    .map((d) => ({ as_of: d, ...netWorthAt(data, d) }))
    .filter((p) => assets.every((id) => !p.missing.includes(id) || (lateSmall.get(id) ?? "") > p.as_of));
}

export function debtSeries() {
  const data = load();
  const loans = data.accounts.filter(isDebt);
  const ids = new Set(loans.map((a) => a.id));
  const dates = [...new Set(data.balances.filter((b) => ids.has(b.account_id)).map((b) => b.as_of))].sort();
  return dates.map((d) => {
    const by: Record<string, number> = {};
    for (const a of loans) {
      const b = at(data.byAccount.get(a.id), d);
      if (!b) continue;
      const key = a.institution || a.name;
      by[key] = (by[key] ?? 0) + b.balance;
    }
    return { as_of: d, by, total: Object.values(by).reduce((s, v) => s + v, 0) };
  });
}

export function accountsWithLatest() {
  const data = load();
  return data.accounts.map((a) => {
    const rows = data.byAccount.get(a.id) ?? [];
    const last = rows[rows.length - 1];
    const as_of = last?.as_of ?? null, balance = last?.balance ?? null;
    return { ...a, balance, rate: last?.rate ?? null, as_of, overdue: overdue(a, balance, as_of) };
  });
}

/** An open account not logged recently: 45 days for assets and cards, 90 for loans. Paid-off loans never are. */
function overdue(a: Account, balance: number | null, as_of: string | null): boolean {
  if (a.closed || (isDebt(a) && balance === 0)) return false;
  return !as_of || days(as_of, today()) > (isDebt(a) ? 90 : 45);
}

/** How many times a year each frequency comes due. */
const PER_YEAR: Record<string, number> = { weekly: 52, biweekly: 26, monthly: 12, quarterly: 4, semiannually: 2, annually: 1 };
export const monthlyOf = (amount: number | null, frequency: string) =>
  amount == null ? 0 : (amount * (PER_YEAR[frequency] ?? 12)) / 12;

const byDate = (f: string) => f === "weekly" || f === "biweekly";
/** Months between payments for the day-of-month kinds. */
const EVERY: Record<string, number> = { monthly: 1, quarterly: 3, semiannually: 6, annually: 12 };

/** Does a recurring payment fall on date d? Weekly ones count from start_date; the rest use due_day (+ due_month). */
function fallsOn(r: any, d: Date): boolean {
  if (byDate(r.frequency)) {
    if (!r.start_date) return false;
    const diff = Math.round((d.getTime() - Date.parse(r.start_date)) / DAY);
    return diff >= 0 && diff % (r.frequency === "weekly" ? 7 : 14) === 0;
  }
  if (r.due_day == null || d.getUTCDate() !== r.due_day) return false;
  const every = EVERY[r.frequency] ?? 1;
  if (every === 1) return true;
  return r.due_month != null && (((d.getUTCMonth() + 1 - r.due_month) % every) + every) % every === 0;
}

/** Whether we know enough to say when a payment is due. */
const hasDueDate = (r: any) =>
  byDate(r.frequency) ? !!r.start_date : r.due_day != null && (r.frequency === "monthly" || r.due_month != null);

/** What an active recurring payment is missing: "amount", "due date". */
export const missingInfo = (r: any): string[] =>
  !r.active ? [] : [...(r.amount == null ? ["amount"] : []), ...(hasDueDate(r) ? [] : ["due date"])];

export function budget() {
  const income = db().prepare("SELECT * FROM income").all() as { amount: number; per: string }[];
  const take_home = income.reduce((s, r) => s + (r.per === "week" ? (r.amount * 52) / 12 : r.per === "year" ? r.amount / 12 : r.amount), 0);
  const rec = db().prepare("SELECT amount, frequency FROM recurring WHERE active=1").all() as { amount: number | null; frequency: string }[];
  const fixed = rec.reduce((s, r) => s + monthlyOf(r.amount, r.frequency), 0);
  return { take_home, fixed, left_over: take_home - fixed, fixed_share: take_home ? fixed / take_home : null };
}

/** Recurring charges due within `horizon` days of today. */
export function dueSoon(horizon = 14) {
  const now = new Date(today());
  const rows = db().prepare("SELECT * FROM recurring WHERE active=1").all() as any[];
  const out: { id: number; name: string; amount: number | null; due: string }[] = [];
  for (const r of rows) {
    for (let i = 0; i <= horizon; i++) {
      const d = new Date(now.getTime() + i * DAY);
      if (!fallsOn(r, d)) continue;
      out.push({ id: r.id, name: r.name, amount: r.amount, due: d.toISOString().slice(0, 10) });
      break;
    }
  }
  return out.sort((a, b) => a.due.localeCompare(b.due));
}

/** Things that are out of date or incomplete — the check-in list. */
export function gaps() {
  const out: string[] = [];
  for (const a of accountsWithLatest()) {
    if (!a.overdue) continue;
    out.push(a.as_of ? `${a.name}: last logged ${a.as_of}` : `${a.name}: no balance logged yet`);
  }
  for (const r of db().prepare("SELECT * FROM recurring WHERE active=1").all() as any[]) {
    const m = missingInfo(r);
    if (m.length) out.push(`${r.name}: ${m.join(" and ")} unknown`);
  }
  const feed = feedStatus();
  if (feed.connected) {
    if (feed.last_error) out.push(`Bank feed: ${feed.last_error}`);
    else if (!feed.last_sync_at || days(feed.last_sync_at.slice(0, 10), today()) > 3) out.push(`Bank feed hasn't synced since ${feed.last_sync_at?.slice(0, 10) ?? "it was connected"}`);
    const loose = (feed.accounts as { account_id: string | null; ignored: number }[]).filter((f) => !f.account_id && !f.ignored).length;
    if (loose) out.push(`${loose} bank feed account${loose === 1 ? " isn't" : "s aren't"} matched to an account yet (Accounts → Linked banks)`);
  }
  return out;
}

export function overview() {
  const nw = netWorthSeries();
  const debt = debtSeries();
  const last = nw[nw.length - 1], prev = nw[nw.length - 2];
  const dl = debt[debt.length - 1], dp = debt[debt.length - 2];
  return {
    net_worth: last ? { value: last.value, as_of: last.as_of, change: prev ? last.value - prev.value : null, prev_as_of: prev?.as_of ?? null } : null,
    debt: dl ? { value: dl.total, as_of: dl.as_of, by: dl.by, change: dp ? dl.total - dp.total : null, prev_as_of: dp?.as_of ?? null } : null,
    budget: budget(),
    net_worth_series: nw,
    debt_series: debt,
    due_soon: dueSoon(),
    gaps: gaps(),
    activity: db().prepare("SELECT * FROM activity ORDER BY id DESC LIMIT 12").all(),
  };
}

// --- spending (from transactions) ---

type Txn = { id: number; account_id: string; posted: string; amount: number; description: string; payee: string | null; category: string | null };
const spendingSql = `category IS NULL OR category NOT IN (${NOT_SPENDING.map(() => "?").join(", ")})`;

/** One name per merchant: the bank's payee if it gave one, else the description without card-reader prefixes and store numbers. */
export const merchantOf = (t: { payee: string | null; description: string }) =>
  t.payee?.trim() || t.description.replace(/^(SQ|TST|PP|PAYPAL|SP|DD|IC|PY)\s?\*\s?/i, "").replace(/[#*]|\d+/g, " ").replace(/\s+/g, " ").trim().split(" ").slice(0, 3).join(" ") || t.description;

const monthsBack = (n: number) => {
  const d = new Date(today().slice(0, 7) + "-01T00:00:00Z");
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - (n - 1 - i), 1)).toISOString().slice(0, 7));
};
const cents = (n: number) => Math.round(n * 100) / 100;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/**
 * Spending = money out of cash and card accounts, less refunds, leaving out
 * transfers between tracked accounts and income. By month and category, this
 * month against the three before it, top merchants, and charges that repeat
 * monthly but aren't in the budget yet.
 */
export function spending(nMonths = 6) {
  const months = monthsBack(nMonths), first = months[0] + "-01";
  const rows = db().prepare(`SELECT * FROM transactions WHERE posted >= ? AND (${spendingSql}) ORDER BY posted`).all(first, ...NOT_SPENDING) as Txn[];
  const by_month = months.map((m) => {
    const by: Record<string, number> = {};
    for (const t of rows) if (t.posted.startsWith(m)) by[t.category ?? "Uncategorized"] = (by[t.category ?? "Uncategorized"] ?? 0) - t.amount;
    for (const k in by) by[k] = cents(by[k]);
    return { month: m, total: cents(Object.values(by).reduce((s, v) => s + v, 0)), by };
  });
  const now = by_month[by_month.length - 1], before = by_month.slice(-4, -1);
  const cats = [...new Set(by_month.flatMap((m) => Object.keys(m.by)))];
  const this_month = cats.map((c) => ({
    category: c, spent: now.by[c] ?? 0,
    typical: before.length ? cents(before.reduce((s, m) => s + (m.by[c] ?? 0), 0) / before.length) : null,
  })).sort((a, b) => b.spent - a.spent || (b.typical ?? 0) - (a.typical ?? 0));

  const since90 = new Date(Date.parse(today()) - 90 * DAY).toISOString().slice(0, 10);
  const merchants = new Map<string, { merchant: string; spent: number; count: number; category: string | null }>();
  for (const t of rows) {
    if (t.posted < since90) continue;
    const k = merchantOf(t), m = merchants.get(k) ?? { merchant: k, spent: 0, count: 0, category: t.category };
    m.spent -= t.amount; m.count++; merchants.set(k, m);
  }
  const top_merchants = [...merchants.values()].map((m) => ({ ...m, spent: cents(m.spent) })).filter((m) => m.spent > 0).sort((a, b) => b.spent - a.spent).slice(0, 15);

  const totals = db().prepare("SELECT COUNT(*) AS n, SUM(category IS NULL) AS uncategorized, MIN(posted) AS since, MAX(posted) AS latest FROM transactions").get() as any;
  return { months, by_month, this_month, top_merchants, repeating: repeating(rows, months), ...totals };
}

/** Charges from one merchant in at least 3 of the last 4 full months, at a steady amount. */
function repeating(rows: Txn[], months: string[]) {
  const full = months.slice(-5, -1);
  const groups = new Map<string, Txn[]>();
  const recent = [...full, months[months.length - 1]];
  for (const t of rows) {
    if (t.amount >= 0 || !recent.includes(t.posted.slice(0, 7))) continue;
    const k = merchantOf(t);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(t);
  }
  const bills = (db().prepare("SELECT name FROM recurring WHERE active=1").all() as { name: string }[]).map((r) => r.name.toLowerCase());
  const out = [];
  for (const [merchant, ts] of groups) {
    const inFull = new Set(ts.filter((t) => full.some((m) => t.posted.startsWith(m))).map((t) => t.posted.slice(0, 7)));
    if (inFull.size < 3) continue;
    const amounts = ts.map((t) => -t.amount), typical = median(amounts);
    if (Math.min(...amounts) < typical * 0.8 || Math.max(...amounts) > typical * 1.25) continue;
    const word = merchant.toLowerCase().split(/[^a-z0-9]+/).find((w) => w.length > 2) ?? merchant.toLowerCase();
    out.push({
      merchant, typical, months: inFull.size, last: ts[ts.length - 1].posted, category: ts[ts.length - 1].category,
      in_budget: bills.some((b) => b.includes(word) || merchant.toLowerCase().includes(b.split(/[^a-z0-9]+/).find((w) => w.length > 2) ?? b)),
    });
  }
  return out.sort((a, b) => Number(a.in_budget) - Number(b.in_budget) || b.typical - a.typical);
}
