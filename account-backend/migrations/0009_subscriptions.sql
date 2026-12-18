-- Paid plans, trials, per-customer lines, gift codes and payments.
-- Everything here is used only while the SUBSCRIPTIONS setting is "on";
-- with it off the account service behaves exactly as before.

CREATE TABLE IF NOT EXISTS sub_plans (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 tier INTEGER NOT NULL UNIQUE,
 months INTEGER NOT NULL DEFAULT 0,          -- 0 = no fixed length (free, legacy)
 price_cents INTEGER NOT NULL DEFAULT 0,
 currency TEXT NOT NULL DEFAULT 'USD',
 connections INTEGER NOT NULL DEFAULT 1,     -- devices signed in at once
 profiles INTEGER NOT NULL DEFAULT 1,
 features TEXT NOT NULL DEFAULT '[]',        -- JSON list of feature names
 public INTEGER NOT NULL DEFAULT 1,          -- shown on the Upgrade page
 active INTEGER NOT NULL DEFAULT 1,
 updated_at INTEGER NOT NULL DEFAULT 0
);

-- Tier names and prices are the owner's starting point; edit them in the admin panel.
INSERT OR IGNORE INTO sub_plans(id,name,tier,months,price_cents,connections,profiles,features,public) VALUES
 ('free',  'Breadcrumbs',        0,  0,     0, 1, 1, '["free_channels"]', 1),
 ('tier1', 'Just Friends',       1,  1,  1000, 1, 2, '["supplied_channels","vod","multiview"]', 1),
 ('tier2', 'We''re Talking Now', 2,  3,  2400, 2, 4, '["supplied_channels","vod","multiview"]', 1),
 ('tier3', 'Fourplay',           3,  9,  6500, 2, 4, '["supplied_channels","vod","multiview"]', 1),
 ('tier4', 'Netflix & Chill',    4, 12,  7500, 4, 6, '["supplied_channels","vod","multiview","priority_support"]', 1),
 ('tier5', 'We''re Dating Now',  5, 24, 11500, 6, 8, '["supplied_channels","vod","multiview","priority_support","early_access"]', 1),
 ('legacy','Member',            99,  0,     0, 5, 5, '["supplied_channels","vod","multiview","priority_support","early_access"]', 0);

-- One row per viewer account once subscriptions are on.
CREATE TABLE IF NOT EXISTS sub_accounts (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 plan_id TEXT NOT NULL REFERENCES sub_plans(id),
 status TEXT NOT NULL CHECK(status IN('free','trial','active','legacy')),
 started_at INTEGER,
 paid_until INTEGER,                          -- NULL = no end (free, unlimited legacy)
 trial_used_at INTEGER,
 updated_at INTEGER NOT NULL,
 -- Set while this account's plan comes from a Family & Friend invite (sub_referrals.id).
 via_referral TEXT
);
CREATE INDEX IF NOT EXISTS idx_sub_accounts_due ON sub_accounts(status,paid_until);

-- Reseller lines: a customer's own line, or a free-tier line shared by free
-- accounts (only the channels the owner chose). Secrets are stored encrypted.
CREATE TABLE IF NOT EXISTS sub_lines (
 id TEXT PRIMARY KEY,
 user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 role TEXT NOT NULL DEFAULT 'customer' CHECK(role IN('customer','free')),
 kind TEXT NOT NULL CHECK(kind IN('xtream','m3u')),
 hint TEXT,                                   -- safe to show: masked username or playlist host
 secret TEXT NOT NULL,                        -- encrypted JSON: server, username, password or playlist URL
 epg_url TEXT,
 connections INTEGER NOT NULL DEFAULT 1,
 status TEXT NOT NULL CHECK(status IN('active','disabled','spare')),
 reseller_ref TEXT,
 label TEXT,
 expires_at INTEGER,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sub_lines_user ON sub_lines(user_id,status);
CREATE INDEX IF NOT EXISTS idx_sub_lines_role ON sub_lines(role,status);

-- Work for the reseller panel when lines are made by hand (manual adapter).
CREATE TABLE IF NOT EXISTS sub_line_tasks (
 id TEXT PRIMARY KEY,
 user_id TEXT,
 action TEXT NOT NULL CHECK(action IN('create','extend','disable')),
 plan_id TEXT,
 until_at INTEGER,
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN('open','done','canceled')),
 note TEXT,
 created_at INTEGER NOT NULL,
 done_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sub_line_tasks_open ON sub_line_tasks(status,created_at);

-- Every payment from any provider (card, crypto, cash, gift code...).
CREATE TABLE IF NOT EXISTS sub_payments (
 id TEXT PRIMARY KEY,
 user_id TEXT,
 plan_id TEXT,
 provider TEXT NOT NULL,
 provider_ref TEXT NOT NULL,
 amount_cents INTEGER NOT NULL DEFAULT 0,
 currency TEXT NOT NULL DEFAULT 'USD',
 status TEXT NOT NULL CHECK(status IN('paid','refunded','failed','pending')),
 created_at INTEGER NOT NULL,
 UNIQUE(provider, provider_ref)
);

-- Gift / prepaid codes. Only a hash of each code is kept.
CREATE TABLE IF NOT EXISTS sub_codes (
 code_hash TEXT PRIMARY KEY,
 hint TEXT NOT NULL,
 plan_id TEXT NOT NULL REFERENCES sub_plans(id),
 months INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'unused' CHECK(status IN('unused','used','disabled')),
 note TEXT,
 created_by TEXT,
 created_at INTEGER NOT NULL,
 used_by TEXT,
 used_at INTEGER
);

-- One free trial per device, as well as per account.
CREATE TABLE IF NOT EXISTS sub_trial_devices (
 device_hash TEXT PRIMARY KEY,
 user_id TEXT,
 used_at INTEGER NOT NULL
);

-- Open sign-up limit per network address (hashed), per day.
CREATE TABLE IF NOT EXISTS sub_signup_limits (
 ip_hash TEXT NOT NULL,
 day INTEGER NOT NULL,
 count INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(ip_hash, day)
);

CREATE TABLE IF NOT EXISTS sub_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id TEXT,
 actor TEXT,
 action TEXT NOT NULL,
 details TEXT,
 created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sub_events_user ON sub_events(user_id,created_at);
