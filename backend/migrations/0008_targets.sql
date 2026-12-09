-- Spending targets: a monthly cap for an everyday category (Groceries, Dining), or a
-- yearly pot for what comes in lumps (Travel, Gifts), set aside a twelfth a month.
CREATE TABLE targets (
  category TEXT PRIMARY KEY,
  amount   REAL NOT NULL CHECK (amount >= 0),
  period   TEXT NOT NULL CHECK (period IN ('month', 'year'))
);
