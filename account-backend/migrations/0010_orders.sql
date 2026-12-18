-- Pay with a reference: the customer picks a plan and a payment method, gets an
-- invoice with a reference unique to them (CM-<account code>-<invoice code>),
-- pays outside the app and sends proof (transaction ID and/or screenshot).
-- An owner or an admin with can_approve_payments checks that the money really
-- arrived, then approves (time is added) or rejects. Nothing here runs unless
-- SUBSCRIPTIONS=on.

-- Ways to pay, set up by the owner in the admin panel. "details" is what the
-- customer sees on the invoice (wallet, Revtag, email, card name ...).
CREATE TABLE IF NOT EXISTS sub_payment_methods (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 kind TEXT NOT NULL DEFAULT 'manual' CHECK(kind IN('manual','crypto','card','bank','wallet')),
 details TEXT NOT NULL DEFAULT '',
 instructions TEXT NOT NULL DEFAULT '',
 active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),
 sort INTEGER NOT NULL DEFAULT 0,
 updated_at INTEGER NOT NULL DEFAULT 0
);

-- The owner's ways to pay. They start switched off: add the details customers
-- pay to (Bitcoin address, Paysend recipient, $Cashtag) in the panel, then switch on.
INSERT OR IGNORE INTO sub_payment_methods(id,name,kind,details,instructions,active,sort,updated_at) VALUES
 ('b17c0000-0000-4000-8000-000000000001','Bitcoin (BTC)','crypto','','Send the exact US dollar amount on this invoice in Bitcoin, at the rate when you send. Send only Bitcoin on the Bitcoin network. Afterwards send us the transaction ID (hash).',0,1,0),
 ('5e2d0000-0000-4000-8000-000000000002','Paysend','bank','','Send the exact amount with Paysend. Put your invoice reference in the message to the recipient, then send us the Paysend transfer number.',0,2,0),
 ('ca5a0000-0000-4000-8000-000000000003','Cash App','wallet','','Send the exact amount to our $Cashtag. Put your invoice reference in the "For" note, then send us the Cash App payment ID.',0,3,0);

CREATE TABLE IF NOT EXISTS sub_orders (
 id TEXT PRIMARY KEY,
 reference TEXT NOT NULL UNIQUE,
 user_id TEXT NOT NULL,
 plan_id TEXT NOT NULL,
 plan_name TEXT NOT NULL,
 months INTEGER NOT NULL,
 amount_cents INTEGER NOT NULL,
 currency TEXT NOT NULL DEFAULT 'USD',
 method_id TEXT NOT NULL,
 method_name TEXT NOT NULL,
 -- The payment details as shown when the invoice was made (later edits do not change old invoices).
 method_details TEXT NOT NULL DEFAULT '',
 method_instructions TEXT NOT NULL DEFAULT '',
 -- Random key in the private download link of the invoice copy (PDF, PNG, ...).
 download_key TEXT,
 -- A discount code used on this invoice and the price before it.
 discount_code TEXT,
 original_cents INTEGER,
 -- When the "your invoice expires soon" reminder went out.
 nudged_at INTEGER,
 -- plan: a plan (or renewal); invite: an extra Family & Friend invite (package_id).
 kind TEXT NOT NULL DEFAULT 'plan' CHECK(kind IN('plan','invite')),
 package_id TEXT,
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN('open','submitted','approved','rejected','expired','canceled','reversed')),
 txn_id TEXT,
 txn_key TEXT,
 customer_note TEXT NOT NULL DEFAULT '',
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 submitted_at INTEGER,
 decided_at INTEGER,
 decided_by TEXT,
 decision_note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sub_orders_user ON sub_orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sub_orders_status ON sub_orders(status, submitted_at);
CREATE INDEX IF NOT EXISTS idx_sub_orders_txn ON sub_orders(txn_key);

-- Screenshots sent to Mr. Charm. Only Telegram's file id is kept; the image
-- stays on Telegram and the admin panel fetches it through the account service.
CREATE TABLE IF NOT EXISTS sub_order_proofs (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 order_id TEXT NOT NULL,
 source TEXT NOT NULL DEFAULT 'telegram',
 telegram_id TEXT,
 file_id TEXT,
 caption TEXT NOT NULL DEFAULT '',
 created_at INTEGER NOT NULL,
 deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sub_order_proofs_order ON sub_order_proofs(order_id);

-- Paid-plan settings kept by the service itself. started_at = when paid plans
-- were first switched on: only accounts made before then are "legacy" members.
CREATE TABLE IF NOT EXISTS sub_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Renewal reminders sent (7d / 2d once per plan end date; manual:... from the panel).
CREATE TABLE IF NOT EXISTS sub_reminders (
 user_id TEXT NOT NULL,
 until_at INTEGER NOT NULL,
 kind TEXT NOT NULL,
 sent_at INTEGER NOT NULL,
 delivered INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(user_id, until_at, kind)
);

-- Family & Friend invites earned by plans: how many invites a purchase of the
-- plan gives, and how many months each invite gives the friend (same tier).
ALTER TABLE sub_plans ADD COLUMN referral_invites INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sub_plans ADD COLUMN referral_months INTEGER NOT NULL DEFAULT 0;
UPDATE sub_plans SET referral_invites=1, referral_months=7 WHERE id='tier4';
UPDATE sub_plans SET referral_invites=2, referral_months=12 WHERE id='tier5';

-- Extra Family & Friend invites a customer may buy per billing cycle, and the packages on sale.
-- A bought invite does not use the buyer's devices; the friend gets the buyer's plan for the package months.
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

-- One row per invite earned. available -> unused (code made) -> active (friend joined);
-- or expired (plan time ended) / revoked (payment reversed).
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

-- One-time links from the app that connect an account to Mr. Charm (hash only, 15 minutes).
CREATE TABLE IF NOT EXISTS bot_link_codes (
 code_hash TEXT PRIMARY KEY,
 user_id TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 used_at INTEGER
);

-- Discount codes: percent off, between two dates, for some or all plans, limited uses.
CREATE TABLE IF NOT EXISTS sub_discounts (
 code TEXT PRIMARY KEY,
 percent INTEGER NOT NULL CHECK(percent BETWEEN 1 AND 90),
 plan_ids TEXT NOT NULL DEFAULT '[]',
 starts_at INTEGER NOT NULL,
 ends_at INTEGER NOT NULL,
 max_uses INTEGER NOT NULL DEFAULT 0,
 uses INTEGER NOT NULL DEFAULT 0,
 active INTEGER NOT NULL DEFAULT 1,
 note TEXT NOT NULL DEFAULT '',
 created_by TEXT,
 created_at INTEGER NOT NULL
);

-- Messages to groups of customers through Mr. Charm, sent a few at a time.
CREATE TABLE IF NOT EXISTS sub_broadcasts (
 id TEXT PRIMARY KEY,
 segment TEXT NOT NULL,
 text TEXT NOT NULL,
 button TEXT NOT NULL DEFAULT 'none',
 created_by TEXT,
 created_at INTEGER NOT NULL,
 total INTEGER NOT NULL DEFAULT 0,
 sent INTEGER NOT NULL DEFAULT 0,
 failed INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'sending' CHECK(status IN('sending','done','canceled'))
);
CREATE TABLE IF NOT EXISTS sub_broadcast_queue (
 broadcast_id TEXT NOT NULL,
 telegram_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN('queued','sent','failed')),
 PRIMARY KEY(broadcast_id, telegram_id)
);
-- People who sent /stopoffers (offers and announcements; plan reminders still come).
CREATE TABLE IF NOT EXISTS sub_optout (telegram_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL);

-- Encrypted emails are looked up by a keyed fingerprint (see pii.js).
ALTER TABLE users ADD COLUMN email_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_hash ON users(email_hash) WHERE email_hash IS NOT NULL;

-- Admins who may approve or reject payments.
ALTER TABLE admin_profiles ADD COLUMN can_approve_payments INTEGER NOT NULL DEFAULT 0 CHECK (can_approve_payments IN (0,1));
