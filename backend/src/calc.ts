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
/** Which accounts a spending view covers: every card ("cards"), one account by id, or everything ("all"). */
export function scopeSql(scope: string): { sql: string; args: string[] } {
  if (scope === "cards") return { sql: "account_id IN (SELECT id FROM accounts WHERE kind='card')", args: [] };
  if (scope && scope !== "all") return { sql: "account_id = ?", args: [scope] };
  return { sql: "1", args: [] };
}

export function spending(nMonths = 6, scope = "all") {
  const months = monthsBack(nMonths), first = months[0] + "-01";
  const sc = scopeSql(scope);
  const all = db().prepare(`SELECT * FROM transactions WHERE posted >= ? AND (${spendingSql}) ORDER BY posted`).all(first, ...NOT_SPENDING) as Txn[];
  const inScope = new Set((db().prepare(`SELECT id FROM transactions WHERE posted >= ? AND ${sc.sql}`).all(first, ...sc.args) as { id: number }[]).map((r) => r.id));
  const rows = all.filter((t) => inScope.has(t.id));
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

  // The last twelve full months by category, each with its biggest merchants.
  const year = by_month.slice(-13, -1).map((m) => m.month);
  const cat = new Map<string, { spent: number; merchants: Map<string, number> }>();
  for (const t of rows) {
    if (!year.includes(t.posted.slice(0, 7))) continue;
    const k = t.category ?? "Uncategorized", c = cat.get(k) ?? { spent: 0, merchants: new Map() };
    c.spent -= t.amount; c.merchants.set(merchantOf(t), (c.merchants.get(merchantOf(t)) ?? 0) - t.amount); cat.set(k, c);
  }
  const yearTotal = [...cat.values()].reduce((s, c) => s + c.spent, 0);
  const categories = [...cat].map(([category, c]) => ({
    category, spent: cents(c.spent), monthly: cents(c.spent / Math.max(year.length, 1)), share: yearTotal > 0 ? c.spent / yearTotal : 0,
    top: [...c.merchants].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([merchant, spent]) => ({ merchant, spent: cents(spent) })),
  })).filter((c) => c.spent > 0).sort((a, b) => b.spent - a.spent);

  const totals = db().prepare("SELECT COUNT(*) AS n, SUM(category IS NULL) AS uncategorized, MIN(posted) AS since, MAX(posted) AS latest FROM transactions").get() as any;
  const accounts = db().prepare("SELECT DISTINCT a.id, a.name, a.kind FROM accounts a JOIN transactions t ON t.account_id=a.id ORDER BY a.sort").all();
  return { months, by_month, this_month, top_merchants, categories, year, scope, accounts,
    repeating: repeating(all, months), ...totals };
}

const STOP = new Set(["loan", "bill", "bills", "payment", "monthly", "annual", "insurance", "internet", "membership", "transfer", "business",
  "subscription", "with", "from", "fees", "utilities", "electric", "water", "own", "app", "llc", "pro", "gym", "car", "parking", "permit", "account"]);

/**
 * The real charges behind a recurring payment, newest first (last ~13 months): outflows whose text has a
 * distinctive word from its name, within 5% of its amount; rent also matches Housing; failing that, for a
 * monthly bill listed under a different name (a life insurance premium), the exact amount three or more times.
 */
export function recurringCharges(r: { name: string; amount: number | null; category: string | null; frequency: string }) {
  const since = new Date(Date.parse(today()) - 400 * DAY).toISOString().slice(0, 10);
  const out = db().prepare(`SELECT t.id, t.posted, t.amount, t.description, t.payee, t.category, a.name AS account FROM transactions t JOIN accounts a ON a.id=t.account_id
    WHERE t.posted >= ? AND t.amount < 0 AND (t.category IS NULL OR t.category != 'Transfer') ORDER BY t.posted DESC`).all(since) as (Txn & { account: string })[];
  // Yearly bills are matched tightly (a 5% window catches any shop with a similar total); monthly ones drift a little.
  const often = ["weekly", "biweekly", "monthly"].includes(r.frequency);
  const near = (t: Txn) => r.amount == null || Math.abs(-t.amount - r.amount) <= (often ? Math.max(r.amount * 0.05, 1) : Math.max(r.amount * 0.01, 0.5));
  const text = (t: Txn) => `${t.payee ?? ""} ${t.description}`.toLowerCase();
  const words = r.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w));
  let best: typeof out = [];
  for (const w of words) {
    const key = often ? w : w.slice(0, 5); // statements shorten names ("PHILA" for Philadelphia)
    const hit = out.filter((t) => text(t).includes(key) && near(t));
    if (hit.length > best.length) best = hit;
  }
  // A card's annual fee is just "ANNUAL FEE" or "RENEWAL MEMBERSHIP FEE" on the statement.
  if (!best.length && !often && r.amount != null) best = out.filter((t) => /\b(fee|renewal)\b/.test(text(t)) && near(t));
  if (!best.length && (r.category ?? "").toLowerCase() === "rent") best = out.filter((t) => t.category === "Housing" && near(t));
  // By amount alone only for something charged at least monthly, where the repeats themselves are the evidence.
  if (!best.length && r.amount != null && r.amount >= 20 && ["weekly", "biweekly", "monthly"].includes(r.frequency)) {
    const exact = out.filter((t) => Math.abs(-t.amount - r.amount!) < 0.01);
    if (exact.length >= 3) best = exact;
  }
  return best.slice(0, 13).map((t) => ({ id: t.id, posted: t.posted, amount: cents(-t.amount), account: t.account }));
}

/** Paychecks and other money in, by source, over the last four months of cash accounts. */
export function deposits() {
  const since = new Date(Date.parse(today()) - 120 * DAY).toISOString().slice(0, 10);
  const rows = db().prepare(`SELECT t.posted, t.amount, t.description, t.payee FROM transactions t JOIN accounts a ON a.id=t.account_id
    WHERE a.kind='cash' AND t.category='Income' AND t.amount > 0 AND t.posted >= ? ORDER BY t.posted`).all(since) as Txn[];
  const by = new Map<string, Txn[]>();
  for (const t of rows) { const k = merchantOf(t); (by.get(k) ?? by.set(k, []).get(k)!).push(t); }
  return [...by].map(([source, ts]) => ({
    source, count: ts.length, typical: median(ts.map((t) => t.amount)), last: ts[ts.length - 1].posted, total: cents(ts.reduce((s, t) => s + t.amount, 0)),
  })).filter((d) => d.count >= 2).sort((a, b) => b.total - a.total);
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

/** Who put money into a retirement account, read off how the provider names the source. */
type Role = "you" | "match" | "employer";
const roleOf = (name: string): Role => /MATCH/i.test(name) ? "match" : /PROFIT|EMPLOYER|COMPANY|NON-?ELECT|SAFE ?HARBOR/i.test(name) ? "employer" : "you";

/**
 * An investment account's activity from the feed: contributions by month and
 * year (yours vs your employer's), recent paychecks, dividends and fund moves,
 * and how much of this year's change is growth rather than money put in.
 * Null when the feed has brought in no activity for it.
 */
export function investmentActivity(accountId: string) {
  const rows = db().prepare("SELECT date, type, subtype, name, security, amount FROM investment_activity WHERE account_id=? ORDER BY date").all(accountId) as
    { date: string; type: string; subtype: string | null; name: string; security: string | null; amount: number }[];
  if (!rows.length) return null;
  const zero = () => ({ you: 0, match: 0, employer: 0 });
  const months = new Map<string, Record<Role, number>>(), years = new Map<string, Record<Role, number> & { dividends: number; fees: number }>();
  const byDate = new Map<string, typeof rows>();
  for (const r of rows) {
    (byDate.get(r.date) ?? byDate.set(r.date, []).get(r.date)!).push(r);
    const y = r.date.slice(0, 4);
    const yr = years.get(y) ?? years.set(y, { ...zero(), dividends: 0, fees: 0 }).get(y)!;
    if (r.type === "buy" && r.subtype === "contribution") {
      const role = roleOf(r.name), m = r.date.slice(0, 7);
      (months.get(m) ?? months.set(m, zero()).get(m)!)[role] += r.amount;
      yr[role] += r.amount;
    } else if (r.subtype === "dividend") yr.dividends -= r.amount; // Plaid reports money in as negative
    else if (r.type === "fee") yr.fees += r.amount;
  }
  // One line per day: a paycheck's contributions together, a dividend, or money moved between funds.
  const activity = [...byDate].reverse().flatMap(([date, rs]) => {
    const out: { date: string; kind: string; total: number; you?: number; match?: number; employer?: number; from?: string[]; to?: string[] }[] = [];
    const paid = rs.filter((r) => r.type === "buy" && r.subtype === "contribution");
    if (paid.length) {
      const p = zero();
      for (const r of paid) p[roleOf(r.name)] += r.amount;
      out.push({ date, kind: "contribution", total: cents(p.you + p.match + p.employer), you: cents(p.you), match: cents(p.match), employer: cents(p.employer) });
    }
    const div = rs.filter((r) => r.subtype === "dividend").reduce((s, r) => s - r.amount, 0);
    if (div) out.push({ date, kind: "dividend", total: cents(div) });
    const moves = rs.filter((r) => r.type === "transfer");
    const sold = moves.filter((r) => r.amount > 0);
    if (sold.length) out.push({ date, kind: "move", total: cents(sold.reduce((s, r) => s + r.amount, 0)),
      from: [...new Set(sold.map((r) => r.security ?? "a fund"))], to: [...new Set(moves.filter((r) => r.amount < 0).map((r) => r.security ?? "a fund"))] });
    return out;
  });
  // This year's change split into money put in and growth, from the last balance logged before Jan 1.
  const year = today().slice(0, 4);
  const bal = db().prepare("SELECT as_of, balance FROM balances WHERE account_id=? ORDER BY as_of").all(accountId) as { as_of: string; balance: number }[];
  const start = bal.filter((b) => b.as_of < `${year}-01-01`).at(-1), now = bal.at(-1);
  let growth = null;
  if (start && now && now.as_of > start.as_of && days(start.as_of, `${year}-01-01`) <= 45) {
    const put = rows.filter((r) => r.date > start.as_of && r.date <= now.as_of && r.type === "buy" && r.subtype === "contribution").reduce((s, r) => s + r.amount, 0);
    growth = { from: start.as_of, to: now.as_of, start: start.balance, now: now.balance, contributed: cents(put), growth: cents(now.balance - start.balance - put) };
  }
  const round = <T extends Record<string, number | string>>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? cents(v) : v])) as T;
  return {
    since: rows[0].date,
    months: [...months].map(([month, v]) => round({ month, ...v })),
    years: [...years].map(([year, v]) => round({ year, ...v })),
    activity: activity.slice(0, 60),
    growth,
  };
}

// --- the plan: earned vs spent, and spending targets ---

/**
 * Money in vs out by month (the last 13, this one so far), and this month's and
 * this year's spending against each target. Earned is what's tagged Income in
 * cash accounts; spent is the Spending page's total. The plan splits take-home
 * into bills, everyday targets, a twelfth of the yearly pots, and what's left to save.
 */
export function plan() {
  const t = today(), mon = t.slice(0, 7), yr = t.slice(0, 4);
  const months = monthsBack(13);
  const earnedBy = new Map((db().prepare(`SELECT substr(t.posted, 1, 7) AS m, SUM(t.amount) AS n FROM transactions t JOIN accounts a ON a.id=t.account_id
    WHERE a.kind='cash' AND t.category='Income' AND t.amount > 0 AND t.posted >= ? GROUP BY m`).all(months[0] + "-01") as { m: string; n: number }[]).map((r) => [r.m, r.n]));
  const spentBy = new Map((db().prepare(`SELECT substr(posted, 1, 7) AS m, -SUM(amount) AS n FROM transactions WHERE posted >= ? AND (${spendingSql}) GROUP BY m`)
    .all(months[0] + "-01", ...NOT_SPENDING) as { m: string; n: number }[]).map((r) => [r.m, r.n]));
  const flows = months.map((m) => ({ month: m, earned: cents(earnedBy.get(m) ?? 0), spent: cents(spentBy.get(m) ?? 0) }));

  // A bill is budgeted as a bill, so its charges don't also count against a target (the gym under Health & wellness).
  const billIds = JSON.stringify((db().prepare("SELECT name, amount, category, frequency FROM recurring WHERE active=1").all() as Parameters<typeof recurringCharges>[0][])
    .flatMap((r) => recurringCharges(r).map((c) => c.id)));
  const byCat = (from: string) => new Map((db().prepare(`SELECT COALESCE(category, 'Uncategorized') AS c, -SUM(amount) AS n FROM transactions
    WHERE posted >= ? AND (${spendingSql}) AND id NOT IN (SELECT value FROM json_each(?)) GROUP BY c`).all(from, ...NOT_SPENDING, billIds) as { c: string; n: number }[]).map((r) => [r.c, r.n]));
  const inMonth = byCat(mon + "-01"), inYear = byCat(yr + "-01-01");
  const targets = (db().prepare("SELECT category, amount, period FROM targets ORDER BY amount DESC").all() as { category: string; amount: number; period: "month" | "year" }[])
    .map((x) => ({ ...x, spent: cents((x.period === "month" ? inMonth : inYear).get(x.category) ?? 0) }));

  const d = new Date(t + "T00:00:00Z"), y = d.getUTCFullYear();
  const startOfYear = Date.UTC(y, 0, 1), daysInYear = (Date.UTC(y + 1, 0, 1) - startOfYear) / DAY;
  const b = budget();
  const everyday = targets.filter((x) => x.period === "month"), pots = targets.filter((x) => x.period === "year");
  const everydayPlan = everyday.reduce((s, x) => s + x.amount, 0), potsPlan = pots.reduce((s, x) => s + x.amount, 0) / 12;
  const now = flows[flows.length - 1];
  return {
    today: t,
    /** How far through the month and the year today is, 0–1, for "on pace" marks. */
    month_pace: d.getUTCDate() / new Date(Date.UTC(y, d.getUTCMonth() + 1, 0)).getUTCDate(),
    year_pace: ((d.getTime() - startOfYear) / DAY + 1) / daysInYear,
    take_home: cents(b.take_home), bills: cents(b.fixed), everyday: cents(everydayPlan), pots: cents(potsPlan),
    left: cents(b.take_home - b.fixed - everydayPlan - potsPlan),
    this_month: { earned: now.earned, spent: now.spent, everyday_spent: cents(everyday.reduce((s, x) => s + x.spent, 0)) },
    targets, flows,
  };
}
