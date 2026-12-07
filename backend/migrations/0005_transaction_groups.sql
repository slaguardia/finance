-- A group the owner puts transactions in, e.g. "Portugal trip". NULL = not in a group.
ALTER TABLE transactions ADD COLUMN group_name TEXT;
CREATE INDEX transactions_group ON transactions (group_name);
