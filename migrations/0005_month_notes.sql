-- Lossless additive migration: add monthly comparison notes table (admin-editable).
-- Existing transactions, categories, members, budgets, and approvals are NOT modified.

CREATE TABLE IF NOT EXISTS month_notes (
  month TEXT PRIMARY KEY,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO month_notes (month, note, updated_at) VALUES
  ('2026-07', '还爹妈钱 ¥5,000 + 包 ¥890 + 生日 ¥600', '2026-12-25T07:00:00.000Z'),
  ('2026-08', '餐饮充值与生活消费略多', '2026-12-25T07:00:00.000Z'),
  ('2026-09', '十一出去玩 ¥1,000 + 生日 ¥588', '2026-12-25T07:00:00.000Z'),
  ('2026-10', '自行车 ¥3,498', '2026-12-25T07:00:00.000Z'),
  ('2026-11', '很接近（F 有包 ¥1,409，J 有云南 ¥2,600）', '2026-12-25T07:00:00.000Z'),
  ('2026-12', '几乎持平', '2026-12-25T07:00:00.000Z');

INSERT INTO app_meta(key, value) VALUES('schema_version', '5')
ON CONFLICT(key) DO UPDATE SET value = excluded.value;
