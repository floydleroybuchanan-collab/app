-- TEST SERVER ONLY (charmiptv-accounts-staging): bring a database made with the earlier 0009/0010
-- up to the current ones (new tier numbers, extra invites, invites tied to the inviter).
-- A fresh database needs only 0009 + 0010. sub_referrals was empty when this ran (checked first).
UPDATE sub_plans SET profiles=4 WHERE id='tier2';
UPDATE sub_plans SET name='Netflix & Chill', connections=4, profiles=6 WHERE id='tier4';
UPDATE sub_plans SET connections=6, profiles=8 WHERE id='tier5';
ALTER TABLE sub_accounts ADD COLUMN via_referral TEXT;
ALTER TABLE sub_orders ADD COLUMN kind TEXT NOT NULL DEFAULT 'plan' CHECK(kind IN('plan','invite'));
ALTER TABLE sub_orders ADD COLUMN package_id TEXT;
DROP TABLE IF EXISTS sub_referrals;
CREATE TABLE IF NOT EXISTS sub_referrals (
 id TEXT PRIMARY KEY,
 owner_user_id TEXT NOT NULL,
 source_ref TEXT NOT NULL,
 plan_id TEXT NOT NULL,
 months INTEGER NOT NULL,
 -- free: included with the plan (uses one of the inviter's devices); bought: an extra invite package.
 kind TEXT NOT NULL DEFAULT 'free' CHECK(kind IN('free','bought')),
 -- ended: the friend's invited plan ended (inviter's plan ended or dropped below it, own plan bought, payment reversed).
 status TEXT NOT NULL CHECK(status IN('available','unused','active','expired','revoked','ended')),
 ended_at INTEGER,
 end_reason TEXT,
 -- A bought invite: the plan purchase (billing cycle) it was bought in.
 cycle_ref TEXT,
 granted_at INTEGER NOT NULL,
 valid_until INTEGER NOT NULL,
 invite_code TEXT,
 code_created_at INTEGER,
 code_expires_at INTEGER,
 redeemed_by TEXT,
 redeemed_at INTEGER,
 hidden INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sub_referrals_code ON sub_referrals(invite_code) WHERE invite_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sub_referrals_owner ON sub_referrals(owner_user_id, status);
ALTER TABLE sub_plans ADD COLUMN extra_invites INTEGER NOT NULL DEFAULT 0;
UPDATE sub_plans SET extra_invites=1 WHERE id='tier4';
UPDATE sub_plans SET extra_invites=2 WHERE id='tier5';
CREATE TABLE IF NOT EXISTS sub_invite_packages (
 id TEXT PRIMARY KEY,
 plan_id TEXT NOT NULL REFERENCES sub_plans(id),
 months INTEGER NOT NULL CHECK(months BETWEEN 1 AND 60),
 price_cents INTEGER NOT NULL CHECK(price_cents >= 0),
 currency TEXT NOT NULL DEFAULT 'USD',
 active INTEGER NOT NULL DEFAULT 1,
 updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO sub_invite_packages(id,plan_id,months,price_cents) VALUES
 ('t4-6m','tier4',6,1500),('t4-12m','tier4',12,4000),
 ('t5-6m','tier5',6,1500),('t5-12m','tier5',12,4000),('t5-18m','tier5',18,6500);
