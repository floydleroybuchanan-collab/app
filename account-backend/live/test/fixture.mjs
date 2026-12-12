// Test fixture for the merged live server: the exact live database layout (live-schema.sql,
// exported from charmiptv-accounts, no data) plus the paid-plans migrations, in node:sqlite.
// Run `node build.mjs` first; the tests use dist/account-worker.js, the file that is deployed.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";

export const PASSWORD = "Local-testing-only-Password!";
export const NOW = () => Math.floor(Date.now() / 1000);
export const DAY = 86400;
export const OWNER = "00000000-0000-4000-8000-000000000001";
export const GROUP = "-100123456789";
const salt = Buffer.alloc(16, 7);
export const PASSWORD_HASH = ["pbkdf2-sha256", 60000, salt.toString("base64"), pbkdf2Sync(PASSWORD, salt, 60000, 32, "sha256").toString("base64")].join("$");
const here = new URL(".", import.meta.url);
const migrations = new URL("../../migrations/", import.meta.url);

/** A D1-like binding over node:sqlite (prepare/bind/first/all/run/batch). */
export function d1(db) {
  function prepare(sql, values = []) {
    const execute = (kind) => {
      const st = db.prepare(sql);
      const numbered = /\?[0-9]/.test(sql);
      if (numbered) {
        const used = new Set([...sql.matchAll(/\?([0-9]+)/g)].map((m) => m[1]));
        // Like D1: more values than the highest ?N is an error.
        const highest = Math.max(...[...used].map(Number));
        if (values.length > highest) throw new Error(`D1_ERROR: ${values.length} values bound, highest parameter ?${highest}: ${sql.slice(0, 80)}`);
        return st[kind](Object.fromEntries(values.map((v, i) => [String(i + 1), v ?? null]).filter(([k]) => used.has(k))));
      }
      return st[kind](...values.map((v) => v ?? null));
    };
    return {
      bind: (...v) => prepare(sql, v),
      _run() { const r = execute("run"); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
      async run() { return this._run(); },
      async all() { return { results: execute("all") }; },
      async first(column) { const row = execute("get") || null; return column && row ? row[column] : row; },
    };
  }
  return {
    prepare,
    async batch(statements) {
      db.exec("BEGIN IMMEDIATE");
      try { const r = statements.map((s) => s._run()); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
  };
}

export function applyPlanMigrations(db) {
  for (const name of ["0009_subscriptions.sql", "0010_orders.sql"]) db.exec(readFileSync(new URL(name, migrations), "utf8"));
}

export async function loadWorker() {
  return (await import(new URL("../dist/account-worker.js", import.meta.url).href + "?t=" + Date.now())).default;
}

export async function fixture({ plans = true, pii = false, extraEnv = {} } = {}) {
  const worker = await loadWorker();
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("live-schema.sql", here), "utf8"));
  db.exec("PRAGMA foreign_keys=ON");
  applyPlanMigrations(db);
  const insertUser = db.prepare("INSERT INTO users(id,username,email,password_hash,role,status,max_sessions,created_at,activated_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)");
  function user(username, extra = {}) {
    const u = { id: extra.id || crypto.randomUUID(), username, email: username + "@example.test", role: "user", status: "active", max_sessions: 2, created_at: NOW() - 10 * DAY, expires_at: NOW() + 30 * DAY, ...extra };
    insertUser.run(u.id, u.username, u.email, PASSWORD_HASH, u.role, u.status, u.max_sessions, u.created_at, u.created_at, u.expires_at);
    return u;
  }
  user("owner", { id: OWNER, role: "admin", expires_at: null });
  db.prepare("INSERT INTO admin_owner(singleton,user_id) VALUES(1,?)").run(OWNER);
  db.prepare("INSERT INTO admin_profiles(user_id,enabled,viewer_access) VALUES(?,1,1)").run(OWNER);
  db.prepare("INSERT INTO admin_account_stats(admin_user_id) VALUES(?)").run(OWNER);
  db.prepare("INSERT INTO app_controls(id,json,revision,updated_at) VALUES(1,?,0,0)").run(JSON.stringify({
    multiview_max: 4, provider_limits: { primary: 0, secondary: 0, tertiary: 0, quaternary: 0 }, update: { version_code: 0, message: "", url: "" } }));
  db.prepare("INSERT INTO bot_settings(id,json,revision) VALUES(1,?,1)").run(JSON.stringify({
    enabled: true, group_id: GROUP, bot_username: "MrCharmBot", accounts_enabled: true, auto_tokens: false, token_days: 30, connections: 1, invite_days: 7,
    app_version: "", download_codes: [] }));
  // Single-row settings tables that the live database always has.
  db.prepare("INSERT INTO charm_popup_control(id,paused,revision,stopped_at,legacy_json) VALUES(1,0,1,0,NULL)").run();
  db.prepare("INSERT INTO app_usage_metadata(id,started_at) VALUES(1,?)").run(NOW());
  db.prepare("INSERT INTO charm_ai_settings(id,json,revision) VALUES(1,?,1)").run(JSON.stringify({ enabled: false }));
  const sent = [];
  const env = {
    DB: d1(db),
    M3U_URL: "http://provider.example.test/one", EPG_URL: "http://provider.example.test/guide",
    M3U_URL_2: "https://provider.example.test/two", EPG_URL_2: "http://provider.example.test/guide2",
    TELEGRAM_BOT_TOKEN: "fake", TELEGRAM_WEBHOOK_SECRET: "hook-secret",
    LINE_SECRET_KEY: randomBytes(32).toString("base64"),
    ...(plans ? { SUBSCRIPTIONS: "on" } : {}),
    ...(pii ? { PII_KEY: randomBytes(32).toString("base64") } : {}),
    TELEGRAM_FETCH: async (url, opt) => {
      const method = url.split("/").pop();
      const body = typeof opt.body === "string" ? JSON.parse(opt.body) : {};
      sent.push({ method, body });
      const result = method === "getChatMember" ? { status: "member", user: { id: Number(body.user_id), first_name: "T" } } : method === "getFile" ? { file_path: "p/f.png", file_size: 4 } : { message_id: sent.length, chat: { id: body.chat_id } };
      return Response.json({ ok: true, result });
    },
    ...extraEnv,
  };
  function token(userId) {
    const t = crypto.randomUUID() + crypto.randomUUID();
    db.prepare("INSERT INTO sessions(id,user_id,token_hash,created_at,last_activity_at,expires_at,revoked) VALUES(?,?,?,?,?,?,0)")
      .run(crypto.randomUUID(), userId, createHash("sha256").update(t).digest("hex"), NOW(), NOW(), NOW() + DAY);
    return t;
  }
  async function request(path, { method = "GET", token: bearer, body, version, headers = {} } = {}) {
    const response = await worker.fetch(new Request("https://test.example" + path, {
      method, headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: "Bearer " + bearer } : {}), ...(version ? { "X-Charm-App-Version": String(version) } : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), env, { waitUntil() {} });
    const text = await response.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: response.status, body: json, headers: response.headers };
  }
  let updateId = 1000;
  async function telegramUpdate(update) {
    const response = await worker.fetch(new Request("https://test.example/telegram/webhook", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "hook-secret" },
      body: JSON.stringify({ update_id: updateId++, ...update }),
    }), env, { waitUntil() {} });
    return { status: response.status, text: await response.text() };
  }
  const dm = (from, extra) => telegramUpdate({ message: { message_id: updateId, date: NOW(), chat: { id: Number(from), type: "private" }, from: { id: Number(from), first_name: "T" + from }, ...extra } });
  const groupMessage = (from, text) => telegramUpdate({ message: { message_id: updateId, date: NOW(), chat: { id: Number(GROUP), type: "supergroup" }, from: { id: Number(from), first_name: "T" + from }, text } });
  async function scheduled() {
    const pending = [];
    await worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, env, { waitUntil: (p) => pending.push(p) });
    const results = await Promise.allSettled(pending);
    return results.filter((r) => r.status === "rejected").map((r) => String(r.reason?.stack || r.reason));
  }
  const ownerToken = token(OWNER);
  return { db, env, worker, user, token, request, telegramUpdate, dm, groupMessage, scheduled, sent, ownerToken };
}
