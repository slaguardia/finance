// The bank feed: Plaid (https://plaid.com/docs/). The owner pastes their Plaid
// client ID and secret once, then links each bank through Plaid Link in the
// browser. The keys and every bank's access token are credentials: they live
// in DATA_DIR/plaid.json (mode 600) and never reach the PWA, the connector or
// the backups. Once a day the sync logs each matched account's balance (one
// per account per month, the latest wins, so charts stay monthly) and adds new
// transactions for cash and card accounts.
import fs from "node:fs";
import path from "node:path";
import { config } from "./config";
import { db } from "./store";
import { addTransactions, categorize, type NewTxn } from "./transactions";

/**
 * What a linked bank is for: a bank or card (transactions), a student loan or an investment account (balances only),
 * or "balance" for one Plaid only reads balances from (e.g. HealthEquity), linked through Identity: it accepts any account type,
 * where Auth only takes checking and savings and so hides an HSA.
 */
export type BankKind = "bank" | "loan" | "investment" | "balance";
type Item = {
  item_id: string; access_token: string; institution: string; kind: BankKind; added_at: string;
  cursor: string; history_done: boolean; accounts: string[]; error: string | null; sign_in?: boolean;
  /** The bank's logo (base64 PNG) and brand color from Plaid, looked up once. */
  logo?: string | null; color?: string | null; branded?: boolean;
};
type Conn = {
  client_id: string; secret: string; saved_at: string; linked: number; items: Item[];
  last_sync_at: string | null; last_error: string | null; last_attempt_at?: string;
};
type PlaidAccount = { account_id: string; name: string; official_name?: string | null; mask: string | null; type: string; subtype: string | null; balances: { current: number | null; available: number | null } };
type PlaidTxn = { transaction_id: string; account_id: string; amount: number; date: string; name: string; merchant_name?: string | null; original_description?: string | null; pending: boolean };
type PlaidErr = { error_type: string; error_code: string; error_message: string; display_message: string | null };

/** A message meant for the owner (bad keys, a bank that needs a sign-in, Plaid down). */
export class FeedError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

const BASE = "https://production.plaid.com";
/** The Trial plan's limit. Removing a bank doesn't give its connection back. */
export const FREE_CONNECTIONS = 10;
/** Errors only the owner can fix, by signing in again through Link. */
const SIGN_IN = new Set(["ITEM_LOGIN_REQUIRED", "INVALID_CREDENTIALS", "INVALID_MFA", "INVALID_OTP", "PASSWORD_RESET_REQUIRED", "USER_SETUP_REQUIRED", "ITEM_LOCKED", "ACCESS_NOT_GRANTED", "PENDING_DISCONNECT"]);
const PRODUCTS: Record<BankKind, string> = { bank: "transactions", loan: "liabilities", investment: "investments", balance: "identity" };

const file = () => path.join(config.dataDir, "plaid.json");
const load = (): Conn | null => { try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return null; } };
function save(c: Conn): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(c, null, 2), { mode: 0o600 });
  fs.chmodSync(file(), 0o600);
}
const today = () => new Date().toLocaleDateString("en-CA");

async function plaid<T>(c: { client_id: string; secret: string }, route: string, body: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_id: c.client_id, secret: c.secret, ...body }) });
  } catch { throw new FeedError("Couldn't reach Plaid. The next sync will try again."); }
  const j = await res.json().catch(() => ({}));
  if (res.ok) return j as T;
  const e = j as Partial<PlaidErr>;
  if (e.error_code === "INVALID_API_KEYS") throw new FeedError("Plaid rejected the client ID or secret. Copy both again from the Plaid Dashboard (Developers → Keys, the Production secret).", e.error_code);
  throw new FeedError(e.display_message || e.error_message || `Plaid didn't answer (HTTP ${res.status}).`, e.error_code);
}

export function feedStatus() {
  const c = load();
  return {
    ready: !!c, connected: !!c?.items.length, connected_at: c?.saved_at ?? null, last_sync_at: c?.last_sync_at ?? null, last_error: c?.last_error ?? null,
    connections_used: c?.linked ?? 0, connections_free: FREE_CONNECTIONS,
    banks: (c?.items ?? []).map(({ item_id, institution, kind, added_at, history_done, error, sign_in, logo, color }) =>
      ({ item_id, institution, kind, added_at, history_done, error, sign_in: !!sign_in, logo: !!logo, color: color ?? null })),
    accounts: db().prepare("SELECT * FROM feed_accounts ORDER BY org, name").all(),
  };
}

/** Check and save the Plaid keys (creating a link token proves they work and costs nothing). */
export async function saveKeys(client_id: string, secret: string): Promise<void> {
  const keys = { client_id: client_id.trim(), secret: secret.trim() };
  await plaid(keys, "/link/token/create", linkBody("bank"));
  const c = load();
  save(c ? { ...c, ...keys } : { ...keys, saved_at: new Date().toISOString(), linked: 0, items: [], last_sync_at: null, last_error: null });
}

function linkBody(kind: BankKind, access_token?: string) {
  const base = { client_name: "finance", language: "en", country_codes: ["US"], user: { client_user_id: "owner" } };
  if (access_token) return { ...base, access_token }; // update mode: a fresh sign-in for a bank already linked
  return { ...base, products: [PRODUCTS[kind]], ...(kind === "bank" ? { transactions: { days_requested: 730 } } : {}) };
}

/** A Link token for adding a bank, or (with item_id) for signing in to one again. */
export async function linkToken(kind: BankKind, item_id?: string): Promise<string> {
  const c = need();
  const item = item_id ? c.items.find((i) => i.item_id === item_id) : undefined;
  if (item_id && !item) throw new FeedError("That bank isn't linked.");
  if (!item && c.linked >= FREE_CONNECTIONS) throw new FeedError(`All ${FREE_CONNECTIONS} of Plaid's free connections are used. More needs a paid Plaid plan.`);
  const r = await plaid<{ link_token: string }>(c, "/link/token/create", linkBody(item?.kind ?? kind, item?.access_token));
  return r.link_token;
}

/** Swap the token Link handed back for a lasting access token, then pull the new bank. */
export async function addBank(public_token: string, institution: string, kind: BankKind) {
  const c = need();
  const r = await plaid<{ access_token: string; item_id: string }>(c, "/item/public_token/exchange", { public_token });
  c.items.push({ item_id: r.item_id, access_token: r.access_token, institution: institution || "Bank", kind, added_at: new Date().toISOString(), cursor: "", history_done: kind !== "bank", accounts: [], error: null });
  c.linked++;
  save(c);
  return sync({ force: true });
}

/** Unlink one bank at Plaid (which ends its billing) and forget its accounts. Transactions already stored stay. */
export async function removeBank(item_id: string): Promise<string> {
  const c = need();
  const item = c.items.find((i) => i.item_id === item_id);
  if (!item) throw new FeedError("That bank isn't linked.");
  await unlink(c, item);
  c.items = c.items.filter((i) => i !== item);
  dropAccounts(item.accounts);
  save(c);
  return item.institution;
}

/** Unlink every bank and forget the keys. */
export async function disconnect(): Promise<boolean> {
  const c = load();
  if (!c) return false;
  for (const item of c.items) { await unlink(c, item); dropAccounts(item.accounts); }
  fs.rmSync(file());
  return true;
}

async function unlink(c: Conn, item: Item): Promise<void> {
  try { await plaid(c, "/item/remove", { access_token: item.access_token }); }
  catch (e) { if (!(e instanceof FeedError && e.code === "ITEM_NOT_FOUND")) throw e; }
}

function dropAccounts(ids: string[]): void {
  const del = db().prepare("DELETE FROM feed_accounts WHERE feed_id=?");
  for (const id of ids) del.run(id);
}

/** A feed account was just matched: re-read its bank's whole history on the next sync so its past transactions come in. */
export function rereadHistory(feed_id: string): void {
  const c = load();
  const item = c?.items.find((i) => i.accounts.includes(feed_id));
  if (!c || !item || item.kind !== "bank") return;
  item.cursor = "";
  save(c);
}

function need(): Conn {
  const c = load();
  if (!c) throw new FeedError("Add your Plaid keys first.");
  return c;
}

/** Look up a bank's logo and brand color once (both free Plaid calls; many banks have neither). */
async function brand(c: Conn, item: Item) {
  if (item.branded) return;
  const { item: it } = await plaid<{ item: { institution_id: string | null } }>(c, "/item/get", { access_token: item.access_token });
  if (it.institution_id) {
    const { institution: inst } = await plaid<{ institution: { logo?: string | null; primary_color?: string | null } }>(c, "/institutions/get_by_id",
      { institution_id: it.institution_id, country_codes: ["US"], options: { include_optional_metadata: true } });
    item.logo = inst.logo || null;
    item.color = /^#[0-9a-f]{6}$/i.test(inst.primary_color ?? "") ? inst.primary_color! : null;
  }
  item.branded = true;
}

/** A linked bank's logo as PNG bytes, or null. */
export function bankLogo(item_id: string): Buffer | null {
  const logo = load()?.items.find((i) => i.item_id === item_id)?.logo;
  return logo ? Buffer.from(logo, "base64") : null;
}

/** Pull balances for every bank, and new transactions for banks and cards. */
export async function sync(opts: { force?: boolean } = {}): Promise<{ balances: number; transactions: number; errors: string[] }> {
  const c = need();
  if (!c.items.length) throw new FeedError("No banks are linked yet.");
  if (!opts.force && c.last_attempt_at && Date.now() - Date.parse(c.last_attempt_at) < 60_000) throw new FeedError("The bank feed synced under a minute ago. Try again shortly.");
  c.last_attempt_at = new Date().toISOString();
  save(c);

  let balances = 0, transactions = 0;
  const errors: string[] = [];
  for (const item of c.items) {
    await brand(c, item).catch(() => {}); // a missing logo never fails the sync
    try {
      const accounts = (await plaid<{ accounts: PlaidAccount[] }>(c, "/accounts/get", { access_token: item.access_token })).accounts;
      item.accounts = accounts.map((a) => a.account_id);
      upsertFeedAccounts(accounts, item.institution);
      balances += logBalances(accounts);
      if (item.kind === "bank") transactions += await syncTransactions(c, item);
      if (item.kind === "investment") await syncInvestments(c, item);
      item.error = null; item.sign_in = false;
    } catch (e) {
      if (!(e instanceof FeedError)) throw e;
      item.sign_in = !!e.code && SIGN_IN.has(e.code);
      item.error = item.sign_in ? `${item.institution} needs you to sign in again (Accounts → Linked banks).` : `${item.institution}: ${e.message}`;
      errors.push(item.error);
    }
    // The accounts table flags only what the owner can fix: a bank that wants a fresh sign-in.
    const mark = db().prepare("UPDATE feed_accounts SET error=? WHERE feed_id=?");
    for (const id of item.accounts) mark.run(item.sign_in ? item.error : null, id);
  }
  save({ ...c, last_sync_at: new Date().toISOString(), last_error: errors.length ? errors.join(" ") : null });
  return { balances, transactions, errors };
}

/**
 * Page through /transactions/sync from the saved cursor. Only matched cash and
 * card accounts keep their transactions; matching one later resets the cursor so
 * its history comes in then. Pending charges wait until they post.
 */
async function syncTransactions(c: Conn, item: Item): Promise<number> {
  const m = matched();
  const take = (t: PlaidTxn) => { const ours = m.get(t.account_id); return !t.pending && ours && ["cash", "card"].includes(ours.kind) ? ours : null; };
  for (let attempt = 0; ; attempt++) {
    let cursor = item.cursor;
    const added: NewTxn[] = [], modified: NewTxn[] = [], removed: { account_id: string; transaction_id: string }[] = [];
    try {
      for (;;) {
        const r = await plaid<{ added: PlaidTxn[]; modified: PlaidTxn[]; removed: { account_id: string; transaction_id: string }[]; next_cursor: string; has_more: boolean; transactions_update_status: string }>(
          c, "/transactions/sync", { access_token: item.access_token, count: 500, options: { include_original_description: true }, ...(cursor ? { cursor } : {}) });
        for (const t of r.added) { const ours = take(t); if (ours) added.push(row(t, ours.id)); }
        for (const t of r.modified) { const ours = take(t); if (ours) modified.push(row(t, ours.id)); }
        removed.push(...r.removed);
        if (r.next_cursor) cursor = r.next_cursor;
        item.history_done ||= r.transactions_update_status === "HISTORICAL_UPDATE_COMPLETE";
        if (!r.has_more) break;
      }
    } catch (e) {
      // Plaid changed the data mid-way: start the whole loop over from the saved cursor, once.
      if (e instanceof FeedError && e.code === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" && attempt === 0) continue;
      throw e;
    }
    const n = addTransactions(added).length;
    const upd = db().prepare("UPDATE transactions SET posted=?, amount=?, description=?, payee=? WHERE feed_id=? AND feed_txn_id=?");
    const del = db().prepare("DELETE FROM transactions WHERE feed_id=? AND feed_txn_id=?");
    db().transaction(() => {
      for (const t of modified) upd.run(t.posted, t.amount, t.description, t.payee, t.feed_id, t.feed_txn_id);
      for (const t of removed) del.run(t.account_id, t.transaction_id);
    })();
    if (modified.length) categorize();
    item.cursor = cursor;
    return n;
  }
}

type PlaidInvTxn = { investment_transaction_id: string; account_id: string; security_id: string | null; date: string; name: string; type: string; subtype: string | null; amount: number; quantity: number | null; price: number | null };

/**
 * Contributions, matches, dividends and fund moves for matched investment
 * accounts. The first run reaches back two years (Plaid's limit); after that
 * the last 45 days, which catches anything the provider posts late.
 */
async function syncInvestments(c: Conn, item: Item): Promise<number> {
  const m = matched();
  const ours = item.accounts.map((id) => m.get(id)?.id).filter(Boolean) as string[];
  if (!ours.length) return 0;
  const have = (db().prepare(`SELECT COUNT(*) AS n FROM investment_activity WHERE account_id IN (${ours.map(() => "?").join(", ")})`).get(...ours) as { n: number }).n;
  const back = (days: number) => new Date(Date.now() - days * 86_400_000).toLocaleDateString("en-CA");
  const put = db().prepare(`INSERT INTO investment_activity (id, account_id, date, type, subtype, name, security, amount, quantity, price)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET date=excluded.date, amount=excluded.amount, quantity=excluded.quantity, price=excluded.price`);
  let offset = 0, total = 1, n = 0;
  while (offset < total) {
    const r = await plaid<{ investment_transactions: PlaidInvTxn[]; securities: { security_id: string; name: string | null }[]; total_investment_transactions: number }>(
      c, "/investments/transactions/get", { access_token: item.access_token, start_date: back(have ? 45 : 730), end_date: today(), options: { count: 500, offset } });
    const fund = new Map(r.securities.map((s) => [s.security_id, s.name]));
    db().transaction(() => {
      for (const t of r.investment_transactions) {
        const account = m.get(t.account_id)?.id;
        if (account) n += put.run(t.investment_transaction_id, account, t.date, t.type, t.subtype, t.name, (t.security_id && fund.get(t.security_id)) || null, t.amount, t.quantity, t.price).changes;
      }
    })();
    total = r.total_investment_transactions;
    offset += r.investment_transactions.length;
    if (!r.investment_transactions.length) break;
  }
  return n;
}

/** Plaid counts money out as positive; this app counts it as negative. */
const row = (t: PlaidTxn, account_id: string): NewTxn => ({
  account_id, posted: t.date, amount: -t.amount, description: t.original_description || t.name || t.merchant_name || "(no description)",
  payee: t.merchant_name || null, feed_id: t.account_id, feed_txn_id: t.transaction_id,
});

/** Owed is stored negative here, as the feed table always has (Plaid reports a card or loan's balance owed as positive). */
const signed = (a: PlaidAccount) => a.balances.current == null ? null : ["credit", "loan"].includes(a.type) ? -a.balances.current : a.balances.current;

function upsertFeedAccounts(accounts: PlaidAccount[], institution: string): void {
  const ins = db().prepare(`INSERT INTO feed_accounts (feed_id, name, org, balance, balance_date) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (feed_id) DO UPDATE SET name=excluded.name, org=excluded.org, seen_at=datetime('now'), balance=excluded.balance, balance_date=excluded.balance_date`);
  for (const a of accounts) {
    const isNew = !db().prepare("SELECT 1 FROM feed_accounts WHERE feed_id=?").get(a.account_id);
    ins.run(a.account_id, a.mask ? `${a.name} ••${a.mask}` : a.name, institution, signed(a), today());
    if (isNew) autoMatch(a.account_id);
  }
}

/** Match a new feed account to ours when it's unambiguous: same institution and our last 4 appear in its name. */
function autoMatch(feedId: string): void {
  const f = db().prepare("SELECT * FROM feed_accounts WHERE feed_id=?").get(feedId) as { name: string; org: string | null };
  const taken = new Set((db().prepare("SELECT account_id FROM feed_accounts WHERE account_id IS NOT NULL").all() as { account_id: string }[]).map((r) => r.account_id));
  const org = (f.org ?? "").toLowerCase();
  const hits = (db().prepare("SELECT id, institution, last4 FROM accounts WHERE closed=0 AND last4 IS NOT NULL").all() as { id: string; institution: string | null; last4: string }[])
    .filter((a) => !taken.has(a.id) && f.name.includes(a.last4) && a.institution && (org.includes(a.institution.toLowerCase()) || a.institution.toLowerCase().includes(org.split(" ")[0] || "\0")));
  if (hits.length === 1) db().prepare("UPDATE feed_accounts SET account_id=? WHERE feed_id=?").run(hits[0].id, feedId);
}

const matched = () => new Map((db().prepare(`SELECT f.feed_id, a.id, a.kind FROM feed_accounts f JOIN accounts a ON a.id=f.account_id WHERE f.ignored=0`).all() as
  { feed_id: string; id: string; kind: string }[]).map((r) => [r.feed_id, r]));

/**
 * Log each matched account's balance as of today. Cards and loans are stored
 * as what's owed. A balance typed or filed from a statement on the same day
 * wins over the feed's.
 */
function logBalances(accounts: PlaidAccount[]): number {
  const m = matched(), as_of = today();
  const drop = db().prepare("DELETE FROM balances WHERE account_id=? AND source='feed' AND substr(as_of, 1, 7)=substr(?, 1, 7) AND as_of<>?");
  const put = db().prepare(`INSERT INTO balances (account_id, as_of, balance, rate, source)
    VALUES (?, ?, ?, (SELECT rate FROM balances WHERE account_id=? AND rate IS NOT NULL ORDER BY as_of DESC LIMIT 1), 'feed')
    ON CONFLICT (account_id, as_of) DO UPDATE SET balance=excluded.balance WHERE balances.source='feed'`);
  let n = 0;
  db().transaction(() => {
    for (const a of accounts) {
      const ours = m.get(a.account_id), b = signed(a);
      if (!ours || b == null) continue;
      const value = ["card", "loan"].includes(ours.kind) ? -b : b;
      drop.run(ours.id, as_of, as_of);
      n += put.run(ours.id, as_of, Math.round(value * 100) / 100, ours.id).changes;
    }
  })();
  return n;
}

/**
 * Sync once a day after FEED_HOUR (local time), with a 20-hour gap so restarts
 * don't double up, and 3 hours after a failure. A bank linked in the last day
 * whose history Plaid is still gathering gets checked every 15 minutes until it's in.
 */
export function scheduleFeedSync(onChange: (summary: string) => void): void {
  const tick = () => {
    const c = load();
    if (!c?.items.length) return;
    const since = (t?: string | null) => (t ? Date.now() - Date.parse(t) : Infinity);
    const gathering = c.items.some((i) => !i.history_done && since(i.added_at) < 24 * 3_600_000) && since(c.last_attempt_at) > 15 * 60_000;
    const daily = new Date().getHours() >= config.feedHour && since(c.last_sync_at) > 20 * 3_600_000 && since(c.last_attempt_at) > 3 * 3_600_000;
    if (!gathering && !daily) return;
    sync().then((r) => { if (r.balances || r.transactions || r.errors.length) onChange(feedSummary(r)); })
      .catch((e) => { console.error("[feed]", e.message); onChange(`Bank feed sync failed: ${e.message}`); });
  };
  setTimeout(tick, 30_000);
  setInterval(tick, 5 * 60_000);
}

export const feedSummary = (r: { balances: number; transactions: number; errors: string[] }) =>
  `Bank feed: ${r.balances} balance${r.balances === 1 ? "" : "s"}, ${r.transactions} new transaction${r.transactions === 1 ? "" : "s"}` +
  (r.errors.length ? `. ${r.errors.join(" ")}` : "");
