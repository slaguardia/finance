// Transactions: adding them (from the bank feed or read off a statement) and
// sorting them into categories. Sorting order, strongest first: a manual choice
// (never overwritten), a rule, a transfer between two tracked accounts, money
// into a cash account (Income), then the merchant category code the bank sent.
import { db } from "./store";

export type NewTxn = {
  account_id: string; posted: string; amount: number; description: string;
  payee?: string | null; memo?: string | null; mcc?: string | null;
  feed_id?: string | null; feed_txn_id?: string | null; document_id?: number | null;
};

/** The usual categories (others are allowed). The last two aren't spending. */
export const CATEGORIES = ["Groceries", "Dining", "Gas", "Car", "Transport", "Travel", "Shopping", "Subscriptions", "Utilities", "Health & wellness",
  "Fun", "Housing", "Bills", "Fees", "Gifts", "Other", "Transfer", "Income"];
/** Categories that aren't spending. */
export const NOT_SPENDING = ["Transfer", "Income"];

// The common merchant category codes; anything else waits for a rule or for Claude.
const MCC: [RegExp, string][] = [
  [/^(5411|5422|5441|5451|5462|5499)$/, "Groceries"],
  [/^(5812|5813|5814)$/, "Dining"],
  [/^(5541|5542|5983)$/, "Gas"],
  [/^(4111|4121|4131|4784|7523)$/, "Transport"],
  [/^(3\d{3}|4511|4722|7011|7012)$/, "Travel"],
  [/^(4814|4899|4900)$/, "Utilities"],
  [/^(5815|5816|5817|5818)$/, "Subscriptions"],
  [/^(5912|8011|8021|8031|8041|8042|8043|8049|8050|8062|8071|8099)$/, "Health & wellness"],
  [/^(7230|7298|7941|7997)$/, "Health & wellness"],
  [/^(7832|7922|7929|7991|7994|7996|7999)$/, "Fun"],
  [/^(5300|5310|5311|5331|5399|5651|5691|5699|5732|5734|5940|5941|5942|5945|5999|5200|5251|5712|5719)$/, "Shopping"],
];

/**
 * Add transactions, skipping ones already stored. A feed row that matches a
 * statement row (same account, date and amount, no feed id yet) takes it over
 * instead of duplicating it, so a statement filed before the feed worked is fine.
 */
export function addTransactions(rows: NewTxn[]): number[] {
  const added: number[] = [];
  const byFeed = db().prepare("SELECT id FROM transactions WHERE feed_id=? AND feed_txn_id=?");
  const loose = db().prepare("SELECT id FROM transactions WHERE account_id=? AND posted=? AND amount=? AND feed_id IS NULL AND (? IS NULL OR description=?) LIMIT 1");
  const adopt = db().prepare("UPDATE transactions SET feed_id=?, feed_txn_id=?, payee=COALESCE(payee, ?), mcc=COALESCE(mcc, ?) WHERE id=?");
  const ins = db().prepare(`INSERT INTO transactions (account_id, posted, amount, description, payee, memo, mcc, feed_id, feed_txn_id, document_id)
    VALUES (@account_id, @posted, @amount, @description, @payee, @memo, @mcc, @feed_id, @feed_txn_id, @document_id)`);
  db().transaction(() => {
    for (const r of rows) {
      const t = { payee: null, memo: null, mcc: null, feed_id: null, feed_txn_id: null, document_id: null, ...r };
      if (t.feed_id && byFeed.get(t.feed_id, t.feed_txn_id)) continue;
      // From a statement, the description must match too; from the feed, date and amount are enough to adopt.
      const same = loose.get(t.account_id, t.posted, t.amount, t.feed_id ? null : t.description, t.description) as { id: number } | undefined;
      if (same) {
        if (t.feed_id) adopt.run(t.feed_id, t.feed_txn_id, t.payee, t.mcc, same.id);
        continue;
      }
      added.push(Number(ins.run(t).lastInsertRowid));
    }
  })();
  if (added.length) categorize();
  return added;
}

type Row = { id: number; account_id: string; posted: string; amount: number; description: string; payee: string | null; memo: string | null; mcc: string | null; kind: string };

/** Sort every transaction that isn't set by hand. Cheap enough to run over all of them. */
export function categorize(): void {
  const rules = db().prepare("SELECT pattern, category FROM category_rules ORDER BY length(pattern) DESC").all() as { pattern: string; category: string }[];
  const rows = db().prepare(`SELECT t.id, t.account_id, t.posted, t.amount, t.description, t.payee, t.memo, t.mcc, a.kind
    FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE t.category_source IS NOT 'manual'`).all() as Row[];
  const transfers = pairTransfers(rows);
  const set = db().prepare("UPDATE transactions SET category=?, category_source=? WHERE id=?");
  db().transaction(() => {
    for (const r of rows) {
      const text = [r.payee, r.description, r.memo].filter(Boolean).join(" ").toLowerCase();
      const rule = rules.find((x) => text.includes(x.pattern.toLowerCase()));
      const mcc = r.mcc ? MCC.find(([re]) => re.test(r.mcc!))?.[1] : undefined;
      const [category, source] = rule ? [rule.category, "rule"]
        : transfers.has(r.id) ? ["Transfer", "auto"]
        // A card payment whose other half hasn't posted yet (or comes from an account the feed can't see).
        : r.kind === "card" && r.amount > 0 && /\bpayment\b/.test(text) ? ["Transfer", "auto"]
        : r.kind === "cash" && r.amount > 0 ? ["Income", "auto"]
        : mcc ? [mcc, "mcc"] : [null, null];
      set.run(category, source, r.id);
    }
  })();
}

/** Money leaving one tracked account and arriving in another (a card payment, a move to savings) within four days. */
function pairTransfers(rows: Row[]): Set<number> {
  const out = new Set<number>();
  const cents = (n: number) => Math.round(Math.abs(n) * 100);
  const ins = new Map<number, Row[]>();
  for (const r of rows) if (r.amount > 0) (ins.get(cents(r.amount)) ?? ins.set(cents(r.amount), []).get(cents(r.amount))!).push(r);
  for (const o of rows.filter((r) => r.amount < 0)) {
    const match = ins.get(cents(o.amount))?.find((i) => !out.has(i.id) && i.account_id !== o.account_id
      && Math.abs(Date.parse(i.posted) - Date.parse(o.posted)) <= 4 * 86_400_000);
    if (match) { out.add(o.id); out.add(match.id); }
  }
  return out;
}
