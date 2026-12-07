-- Groups were replaced by plain categories (a trip is its own category); the column has been empty since.
DROP INDEX IF EXISTS transactions_group;
ALTER TABLE transactions DROP COLUMN group_name;
