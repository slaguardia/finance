-- Retirement and brokerage activity from the bank feed (Plaid Investments):
-- every contribution, match, dividend, fee and move between funds. Plaid keeps
-- about two years, so storing it here keeps the history after it drops off.
CREATE TABLE investment_activity (
  id          TEXT PRIMARY KEY,                 -- Plaid's investment_transaction_id
  account_id  TEXT NOT NULL REFERENCES accounts(id),
  date        TEXT NOT NULL,                    -- YYYY-MM-DD
  type        TEXT NOT NULL,                    -- buy, sell, cash, fee, transfer
  subtype     TEXT,                             -- contribution, dividend, …
  name        TEXT NOT NULL,                    -- as the provider words it, e.g. "Index Fund - MATCH CONTRIBUTION"
  security    TEXT,                             -- the fund's name
  amount      REAL NOT NULL,                    -- as Plaid reports it (a contribution is positive)
  quantity    REAL,
  price       REAL
);
CREATE INDEX investment_activity_account ON investment_activity (account_id, date);
