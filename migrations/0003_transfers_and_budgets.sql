-- Lossless schema upgrade:
-- 1. Add transfer support (to_member + type='transfer') to transactions.
-- 2. Create budgets table for shared household monthly budgets.
-- All existing transaction rows are copied verbatim with to_member = NULL.

CREATE TABLE IF NOT EXISTS transactions_v3 (
    id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    date TEXT NOT NULL,
    member TEXT NOT NULL,
    to_member TEXT,
    type TEXT NOT NULL CHECK(type IN ('expense','income','transfer')),
    category1 TEXT,
    category2 TEXT,
    amount_cents INTEGER NOT NULL CHECK(amount_cents >= 0),
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    device_id TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0
);

INSERT INTO transactions_v3 (
    id, project, date, member, to_member, type, category1, category2,
    amount_cents, note, created_at, updated_at, device_id, is_deleted
)
SELECT
    id, project, date, member, NULL, type, category1, category2,
    amount_cents, note, created_at, updated_at, device_id, is_deleted
FROM transactions;

DROP TABLE transactions;
ALTER TABLE transactions_v3 RENAME TO transactions;

CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
CREATE INDEX IF NOT EXISTS idx_tx_updated ON transactions(updated_at);
CREATE INDEX IF NOT EXISTS idx_tx_to_member ON transactions(to_member);

CREATE TABLE IF NOT EXISTS budgets (
    id TEXT PRIMARY KEY,
    scope_type TEXT NOT NULL CHECK(scope_type IN ('total','category1','member')),
    scope_key TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK(amount_cents >= 0),
    updated_at TEXT NOT NULL,
    UNIQUE(scope_type, scope_key)
);

INSERT OR REPLACE INTO app_meta(key, value)
VALUES ('schema_version', '3');
