-- Lossless additive migration 0006:
-- 1) Configurable joint split ratio & monthly provident fund auto-accrual settings in app_meta.
-- 2) Separate asset_entries table (provident fund monthly accruals + custom assets/liabilities; NEVER mixes into transactions).
-- 3) One-time historical data hygiene (#7): normalize 4 legacy 水电气话费缴费 -> 水电气话费支出 and clear category2 on 4 income rows.

CREATE TABLE IF NOT EXISTS asset_entries (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('provident_fund','asset','liability')),
  name TEXT NOT NULL,
  month TEXT,
  amount_cents INTEGER NOT NULL,
  include_in_savings INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_pf_unique
  ON asset_entries(member, kind, month)
  WHERE kind = 'provident_fund' AND month IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_asset_member ON asset_entries(member, kind);

-- #4 Configurable joint split ratio (default 5:4)
INSERT OR IGNORE INTO app_meta(key, value) VALUES('joint_split_jerry', '5');
INSERT OR IGNORE INTO app_meta(key, value) VALUES('joint_split_flora', '4');

-- #6 Monthly provident fund auto-accrual config (in cents, UTC+8 months)
-- Jerry: 1920 * 6 (2026-07..2026-12) = 11520; Flora: 4320 * 5 (2026-08..2026-12) = 21600
INSERT OR IGNORE INTO app_meta(key, value) VALUES('pf_monthly_jerry_cents', '192000');
INSERT OR IGNORE INTO app_meta(key, value) VALUES('pf_monthly_flora_cents', '432000');
INSERT OR IGNORE INTO app_meta(key, value) VALUES('pf_start_month_jerry', '2026-07');
INSERT OR IGNORE INTO app_meta(key, value) VALUES('pf_start_month_flora', '2026-08');
INSERT OR IGNORE INTO app_meta(key, value) VALUES('pf_auto_enabled', '1');

-- Seed exact historical provident fund monthly records (2026-07..2026-12)
INSERT OR IGNORE INTO asset_entries(id, member, kind, name, month, amount_cents, include_in_savings, updated_at) VALUES
  ('pf-jerry-2026-07', 'Jerry', 'provident_fund', '公积金', '2026-07', 192000, 1, '2026-12-25T07:38:00.000Z'),
  ('pf-jerry-2026-08', 'Jerry', 'provident_fund', '公积金', '2026-08', 192000, 1, '2026-12-25T07:38:00.000Z'),
  ('pf-jerry-2026-09', 'Jerry', 'provident_fund', '公积金', '2026-09', 192000, 1, '2026-12-25T07:38:00.000Z'),
  ('pf-jerry-2026-10', 'Jerry', 'provident_fund', '公积金', '2026-10', 192000, 1, '2026-12-25T07:38:00.000Z'),
  ('pf-jerry-2026-11', 'Jerry', 'provident_fund', '公积金', '2026-11', 192000, 1, '2026-12-25T07:38:00.000Z'),
  ('pf-jerry-2026-12', 'Jerry', 'provident_fund', '公积金', '2026-12', 192000, 1, '2026-12-25T07:38:00.000Z'),
  ('pf-flora-2026-08', 'Flora', 'provident_fund', '公积金', '2026-08', 432000, 1, '2026-12-25T07:38:00.000Z'),
  ('pf-flora-2026-09', 'Flora', 'provident_fund', '公积金', '2026-09', 432000, 1, '2026-12-25T07:38:00.000Z'),
  ('pf-flora-2026-10', 'Flora', 'provident_fund', '公积金', '2026-10', 432000, 1, '2026-12-25T07:38:00.000Z'),
  ('pf-flora-2026-11', 'Flora', 'provident_fund', '公积金', '2026-11', 432000, 1, '2026-12-25T07:38:00.000Z'),
  ('pf-flora-2026-12', 'Flora', 'provident_fund', '公积金', '2026-12', 432000, 1, '2026-12-25T07:38:00.000Z');

-- #7 Historical data hygiene (strictly zero impact on amounts, dates, members, or balances)
UPDATE transactions
SET category1 = '水电气话费支出',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE category1 = '水电气话费缴费';

UPDATE transactions
SET category2 = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE type = 'income' AND category2 IS NOT NULL;

INSERT INTO app_meta(key, value) VALUES('schema_version', '6')
ON CONFLICT(key) DO UPDATE SET value = excluded.value;
