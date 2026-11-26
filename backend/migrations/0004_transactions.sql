-- Transactions and the bank feed (SimpleFIN). The feed's access URL is a
-- credential, so it lives in DATA_DIR/simplefin.json, not here.

-- Where a balance came from: NULL = typed or filed from a document, 'feed' = the bank feed.
ALTER TABLE balances ADD COLUMN source TEXT;

-- Every account the feed reports, matched (or not) to one of ours.
CREATE TABLE feed_accounts (
  feed_id      TEXT PRIMARY KEY,                -- SimpleFIN account id
  name         TEXT NOT NULL,
  org          TEXT,                            -- the institution, as the feed names it
  account_id   TEXT REFERENCES accounts(id),    -- NULL = not matched yet
  ignored      INTEGER NOT NULL DEFAULT 0,      -- 1 = don't track this one
  balance      REAL,                            -- as the feed reports it (owed = negative)
  balance_date TEXT,
  error        TEXT,                            -- the feed's last message about it, if any
  seen_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Money in (+) and out (−) of cash and card accounts, from the feed or read off a statement.
CREATE TABLE transactions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id      TEXT NOT NULL REFERENCES accounts(id),
  posted          TEXT NOT NULL,                -- YYYY-MM-DD
  amount          REAL NOT NULL,
  description     TEXT NOT NULL,
  payee           TEXT,
  memo            TEXT,
  mcc             TEXT,                         -- merchant category code, when the bank gives one
  category        TEXT,                         -- NULL = not sorted yet; Transfer and Income don't count as spending
  category_source TEXT,                         -- rule, mcc, auto (transfer/income) or manual; manual is never overwritten
  notes           TEXT,
  feed_id         TEXT,
  feed_txn_id     TEXT,
  document_id     INTEGER REFERENCES documents(id),
  added_at        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (feed_id, feed_txn_id)
);
CREATE INDEX transactions_posted ON transactions (posted);
CREATE INDEX transactions_account ON transactions (account_id, posted);

-- "Anything whose payee, description or memo contains PATTERN is CATEGORY."
CREATE TABLE category_rules (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  pattern    TEXT NOT NULL UNIQUE COLLATE NOCASE,
  category   TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
