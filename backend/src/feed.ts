// The bank feed: SimpleFIN Bridge (https://www.simplefin.org/protocol.html).
// The owner pastes a one-time setup token; claiming it returns an access URL
// with credentials in it, kept in DATA_DIR/simplefin.json (mode 600) and never
// sent to the PWA, the connector or the backups. Once a day the sync logs each
// matched account's balance (one per account per month, the latest wins, so
// charts stay monthly) and adds new transactions for cash and card accounts.
import fs from "node:fs";
import path from "node:path";
import { config } from "./config";
import { db } from "./store";
import { addTransactions, type NewTxn } from "./transactions";

type Conn = {
  access_url: string; connected_at: string; last_sync_at: string | null; last_error: string | null;
  last_attempt_at?: string; history_for?: string[]; // feed accounts whose full history has been pulled
};
type SfTxn = { id: string; posted: number; amount: string; description: string; payee?: string; memo?: string; mcc?: string; pending?: boolean };
type SfAccount = { id: string; name: string; conn_id: string; currency: string; balance: string; "balance-date": number; transactions?: SfTxn[] };
type SfSet = { errlist?: { code: string; msg: string; conn_id?: string; account_id?: string }[]; errors?: string[]; connections?: { conn_id: string; name: string }[]; accounts: SfAccount[] };

/** A message meant for the owner (bad token, revoked access, the bank needs a sign-in). */
export class FeedError extends Error {}

const file = () => path.join(config.dataDir, "simplefin.json");
const load = (): Conn | null => { try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return null; } };
function save(c: Conn): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(c, null, 2), { mode: 0o600 });
  fs.chmodSync(file(), 0o600);
}
const localDate = (epoch: number) => new Date(epoch * 1000).toLocaleDateString("en-CA");

export function feedStatus() {
  const c = load();
  return {
    connected: !!c, connected_at: c?.connected_at ?? null, last_sync_at: c?.last_sync_at ?? null, last_error: c?.last_error ?? null,
    accounts: db().prepare("SELECT * FROM feed_accounts ORDER BY org, name").all(),
  };
}

/** Claim a setup token, save the access URL, and run the first sync (which pulls all the history the banks allow). */
export async function connect(token: string) {
  let claim: URL;
  try { claim = new URL(Buffer.from(token.trim(), "base64").toString("utf8")); } catch { throw new FeedError("That isn't a SimpleFIN setup token. Copy the whole token from SimpleFIN Bridge."); }
  if (claim.protocol !== "https:" || !/(^|\.)simplefin\.org$/.test(claim.hostname)) throw new FeedError("That token doesn't point at SimpleFIN Bridge.");
  const res = await fetch(claim, { method: "POST", headers: { "Content-Length": "0" } });
  if (res.status === 403) throw new FeedError("SimpleFIN refused that token: it was already used or doesn't exist. If you didn't use it, disable it in SimpleFIN Bridge and make a new one.");
  if (!res.ok) throw new FeedError(`SimpleFIN didn't accept the token (HTTP ${res.status}). Try again in a minute.`);
  const access = (await res.text()).trim();
  try { new URL(access); } catch { throw new FeedError("SimpleFIN sent back something unexpected. Make a new setup token and try again."); }
  save({ access_url: access, connected_at: new Date().toISOString(), last_sync_at: null, last_error: null });
  return sync();
}

/** Forget the access URL. The owner also disables it in SimpleFIN Bridge to cut it off there. */
export function disconnect(): boolean {
  if (!load()) return false;
  fs.rmSync(file());
  return true;
}

async function fetchAccounts(c: Conn, start: number, end: number): Promise<SfSet> {
  const u = new URL(c.access_url);
  const auth = Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64");
  u.username = ""; u.password = "";
  const res = await fetch(`${u.toString().replace(/\/$/, "")}/accounts?version=2&start-date=${start}&end-date=${end}`, { headers: { Authorization: `Basic ${auth}` } });
  if (res.status === 403) throw new FeedError("SimpleFIN says this app's access was disabled or its credentials are wrong. Reconnect with a new setup token.");
  if (res.status === 402) throw new FeedError("SimpleFIN says your Bridge subscription needs payment.");
  if (!res.ok) throw new FeedError(`SimpleFIN didn't answer (HTTP ${res.status}). The next sync will try again.`);
  return res.json() as Promise<SfSet>;
}

/**
 * Pull balances and transactions. The first sync walks back in 44-day windows
 * (SimpleFIN recommends at most 45) until a window is empty, up to about a year; later syncs
 * re-read from five days before the last one, so late-posting charges land.
 */
export async function sync(): Promise<{ balances: number; transactions: number; errors: string[] }> {
  const c0 = load();
  if (!c0) throw new FeedError("The bank feed isn't connected.");
  // SimpleFIN disables access that asks more than about 24 times a day, so never retry fast.
  if (c0.last_attempt_at && Date.now() - Date.parse(c0.last_attempt_at) < 60_000) throw new FeedError("The bank feed synced under a minute ago. Try again shortly.");
  const c: Conn = { ...c0, last_attempt_at: new Date().toISOString() };
  save(c);
  const now = Math.floor(Date.now() / 1000), DAY = 86_400;
  const wanted = [...matched().entries()].filter(([, a]) => ["cash", "card"].includes(a.kind)).map(([id]) => id);
  const needHistory = wanted.some((id) => !(c.history_for ?? []).includes(id));
  const windows: [number, number][] = [];
  // History (about a year) only for accounts we track; with none matched yet (just connected), one call lists the accounts.
  // Windows run newest first and stay within SimpleFIN's recommended 45 days.
  const W = 44 * DAY;
  const from = needHistory ? now - 9 * W : c.last_sync_at ? Math.floor(Date.parse(c.last_sync_at) / 1000) - 5 * DAY : now - 30 * DAY;
  for (let end = now + DAY; end > from; end -= W) windows.push([Math.max(from, end - W), end]);

  const errors = new Set<string>();
  const accountErrors = new Map<string, string>();
  let latest: SfSet | null = null, balances = 0;
  const txns: NewTxn[] = [];
  try {
    for (const [start, end] of windows) {
      const set = await fetchAccounts(c, start, end);
      latest ??= set;
      const conns = new Map((set.connections ?? []).map((x) => [x.conn_id, x.name]));
      for (const e of set.errlist ?? []) {
        errors.add(e.msg);
        for (const a of set.accounts) if (a.id === e.account_id || (e.conn_id && a.conn_id === e.conn_id)) accountErrors.set(a.id, e.msg);
      }
      // Plain-string notices are mostly advice about request size, not something the owner can act on.
      for (const e of set.errors ?? []) if (!/date range|capped/i.test(e)) errors.add(e);
      upsertFeedAccounts(set, conns, latest === set);
      txns.push(...collect(set));
      if (latest !== set && !set.accounts.some((a) => a.transactions?.length)) break; // walked past the start of the history
    }
    if (latest) balances = logBalances(latest);
  } catch (e) {
    save({ ...c, last_error: (e as Error).message });
    throw e;
  }
  const upd = db().prepare("UPDATE feed_accounts SET error=? WHERE feed_id=?");
  for (const a of latest?.accounts ?? []) upd.run(accountErrors.get(a.id) ?? null, a.id);
  const added = addTransactions(txns);
  save({ ...c, last_sync_at: new Date().toISOString(), last_error: errors.size ? [...errors].join(" ") : null,
    history_for: needHistory ? [...new Set([...(c.history_for ?? []), ...wanted])] : c.history_for });
  return { balances, transactions: added.length, errors: [...errors] };
}

function upsertFeedAccounts(set: SfSet, conns: Map<string, string>, newest: boolean): void {
  const ins = db().prepare(`INSERT INTO feed_accounts (feed_id, name, org, balance, balance_date) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (feed_id) DO UPDATE SET name=excluded.name, org=excluded.org, seen_at=datetime('now'),
      balance=CASE WHEN ? THEN excluded.balance ELSE feed_accounts.balance END,
      balance_date=CASE WHEN ? THEN excluded.balance_date ELSE feed_accounts.balance_date END`);
  for (const a of set.accounts) {
    const isNew = !db().prepare("SELECT 1 FROM feed_accounts WHERE feed_id=?").get(a.id);
    ins.run(a.id, a.name, conns.get(a.conn_id) ?? null, Number(a.balance), localDate(a["balance-date"]), newest ? 1 : 0, newest ? 1 : 0);
    if (isNew) autoMatch(a.id);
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

/** Transactions for matched cash and card accounts; loans and retirement accounts only get balances. */
function collect(set: SfSet): NewTxn[] {
  const m = matched(), out: NewTxn[] = [];
  for (const a of set.accounts) {
    const ours = m.get(a.id);
    if (!ours || !["cash", "card"].includes(ours.kind)) continue;
    for (const t of a.transactions ?? []) {
      if (t.pending || !t.posted) continue;
      out.push({
        account_id: ours.id, posted: localDate(t.posted), amount: Number(t.amount), description: t.description || t.payee || "(no description)",
        payee: t.payee || null, memo: t.memo || null, mcc: t.mcc || null, feed_id: a.id, feed_txn_id: t.id,
      });
    }
  }
  return out;
}

/**
 * Log each matched account's balance on the feed's date. Cards and loans are
 * stored as what's owed (the feed reports that as negative). A balance typed or
 * filed from a statement on the same day wins over the feed's.
 */
function logBalances(set: SfSet): number {
  const m = matched();
  const drop = db().prepare("DELETE FROM balances WHERE account_id=? AND source='feed' AND substr(as_of, 1, 7)=substr(?, 1, 7) AND as_of<>?");
  const put = db().prepare(`INSERT INTO balances (account_id, as_of, balance, rate, source)
    VALUES (?, ?, ?, (SELECT rate FROM balances WHERE account_id=? AND rate IS NOT NULL ORDER BY as_of DESC LIMIT 1), 'feed')
    ON CONFLICT (account_id, as_of) DO UPDATE SET balance=excluded.balance WHERE balances.source='feed'`);
  let n = 0;
  db().transaction(() => {
    for (const a of set.accounts) {
      const ours = m.get(a.id);
      if (!ours) continue;
      const as_of = localDate(a["balance-date"]);
      const value = ["card", "loan"].includes(ours.kind) ? -Number(a.balance) : Number(a.balance);
      drop.run(ours.id, as_of, as_of);
      n += put.run(ours.id, as_of, Math.round(value * 100) / 100, ours.id).changes;
    }
  })();
  return n;
}

/** Sync once a day after FEED_HOUR (local time), with a 20-hour gap so restarts don't double up, and 3 hours after a failure. */
export function scheduleFeedSync(onChange: (summary: string) => void): void {
  const tick = () => {
    const c = load();
    if (!c || new Date().getHours() < config.feedHour) return;
    if (c.last_sync_at && Date.now() - Date.parse(c.last_sync_at) < 20 * 3_600_000) return;
    if (c.last_attempt_at && Date.now() - Date.parse(c.last_attempt_at) < 3 * 3_600_000) return; // after a failure, wait a few hours
    sync().then((r) => { if (r.balances || r.transactions || r.errors.length) onChange(feedSummary(r)); })
      .catch((e) => { console.error("[feed]", e.message); onChange(`Bank feed sync failed: ${e.message}`); });
  };
  setTimeout(tick, 30_000);
  setInterval(tick, 10 * 60_000);
}

export const feedSummary = (r: { balances: number; transactions: number; errors: string[] }) =>
  `Bank feed: ${r.balances} balance${r.balances === 1 ? "" : "s"}, ${r.transactions} new transaction${r.transactions === 1 ? "" : "s"}` +
  (r.errors.length ? `. SimpleFIN says: ${r.errors.join(" ")}` : "");
