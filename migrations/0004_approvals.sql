-- Lossless additive migration: add joint-account approval requests table.
-- Existing transactions, categories, members, and budgets are NOT modified.

CREATE TABLE IF NOT EXISTS approval_requests (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL CHECK(action IN ('create','update','delete')),
  target_tx_id TEXT NOT NULL,
  payload_json TEXT,
  before_json TEXT,
  requested_by TEXT NOT NULL,
  approver TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','cancelled')),
  reason TEXT,
  decision_note TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_approvals_status ON approval_requests(status, created_at);
CREATE INDEX IF NOT EXISTS idx_approvals_approver ON approval_requests(approver, status);
CREATE INDEX IF NOT EXISTS idx_approvals_requester ON approval_requests(requested_by, status);

INSERT INTO app_meta(key, value) VALUES('schema_version', '4')
ON CONFLICT(key) DO UPDATE SET value = excluded.value;
