-- Add the shared Jerry&Flora account idempotently.
INSERT OR IGNORE INTO members(id,name,sort_order,is_active,updated_at)
VALUES('cf-member-jerry-flora','Jerry&Flora',30,1,'2026-12-24T00:00:00.000Z');

UPDATE members
SET is_active=1, sort_order=30, updated_at='2026-12-24T00:00:00.000Z'
WHERE name='Jerry&Flora' AND is_active=0;

INSERT OR REPLACE INTO app_meta(key,value)
VALUES('schema_version','2');
