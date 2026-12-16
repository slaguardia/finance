-- A health savings account (HSA) gets its own kind, so it has its own total
-- instead of sitting inside Cash. SQLite can't change a CHECK constraint, so
-- the table is rebuilt with the same rows (the runner has foreign keys off
-- while migrating and checks them after).
CREATE TABLE accounts_new (
  id          TEXT PRIMARY KEY,                -- slug, e.g. 'checking', 'student-loan-1'
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('cash','investment','retirement','health','insurance','card','loan')),
  institution TEXT,                            -- groups loans by lender, cards by issuer
  last4       TEXT,                            -- never a full account number
  sort        INTEGER NOT NULL DEFAULT 0,
  closed      INTEGER NOT NULL DEFAULT 0,
  notes       TEXT
);
INSERT INTO accounts_new (id, name, kind, institution, last4, sort, closed, notes)
  SELECT id, name, kind, institution, last4, sort, closed, notes FROM accounts;
DROP TABLE accounts;
ALTER TABLE accounts_new RENAME TO accounts;
