// The merged live server (dist/account-worker.js) on the exact live database layout.
// Run: node build.mjs && node --test test/
import test from "node:test";
import assert from "node:assert/strict";
import { fixture, PASSWORD, NOW, DAY, OWNER, GROUP } from "./fixture.mjs";

const NEW_APP = 2800;
async function invited(f, name, terms = {}) {
  const inv = await f.request("/admin/invites", { method: "POST", token: f.ownerToken, body: { account_duration_days: 30, max_sessions: 2, invite_expires_days: 3, ...terms } });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  const r = await f.request("/auth/register", { method: "POST", body: { invite_code: inv.body.invite.invite_code, username: name, email: name + "@example.test", password: PASSWORD } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { id: r.body.user.id, token: r.body.token };
}
async function payMethod(f) {
  const r = await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Cash App", details: "$charm", instructions: "Put the reference in the note." } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id;
}
async function buy(f, c, planId, methodId) {
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: planId, method_id: methodId } })).body.order;
  assert.ok(o?.reference);
  assert.equal((await f.request(`/orders/${o.reference}/paid`, { method: "POST", token: c.token, body: { txn_id: "TX-" + o.reference.slice(-6) } })).status, 200);
  const r = await f.request(`/admin/orders/${o.reference}/approve`, { method: "POST", token: f.ownerToken, body: { confirmed: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return o.reference;
}
// version null = an app from before 2.8 (it sends no version).
const login = (f, loginValue, version = NEW_APP) => f.request("/auth/login", { method: "POST", version, body: { login: loginValue, password: PASSWORD } });
async function setControls(f, update, support) {
  const current = (await f.request("/admin/app-settings", { token: f.ownerToken })).body.settings;
  return f.request("/admin/app-settings", { method: "PUT", token: f.ownerToken, body: { revision: current.revision, multiview_max: current.multiview_max, provider_limits: current.provider_limits, update, ...(support ? { support } : {}) } });
}

test("switch off: behaves like today's live server", async () => {
  const f = await fixture({ plans: false });
  const viewer = f.user("viewer");
  const expired = f.user("gone", { expires_at: NOW() - DAY });
  assert.equal((await login(f, "viewer")).status, 200);
  const old = await login(f, "gone");
  assert.equal(old.status, 403, "expired account is held, not moved to a free plan");
  assert.equal(f.db.prepare("SELECT status FROM users WHERE id=?").get(expired.id).status, "expired");
  const content = await f.request("/content/access", { token: f.token(viewer.id) });
  assert.equal(content.status, 200); assert.equal(content.body.content.sources.length, 2);
  assert.equal((await f.request("/admin/me", { token: f.ownerToken })).body.paid_plans, false);
  assert.equal((await f.request("/orders", { token: f.token(viewer.id) })).status, 404);
  assert.equal((await f.request("/me/entitlements", { token: f.token(viewer.id) })).body.entitlements.enabled, false);
  // Mr. Charm ignores paying words with the switch off (only "Mr Charm ..." messages are read).
  f.sent.length = 0;
  await f.dm(777, { text: "/pay" });
  assert.equal(f.sent.filter((s) => s.method === "sendMessage").length, 0);
});

test("switch on: an ended account moves to the free plan; unlimited and admins keep full access", async () => {
  const f = await fixture();
  const ended = f.user("ended", { expires_at: NOW() - DAY });
  const held = f.user("held", { status: "expired", expires_at: NOW() - 5 * DAY });
  const forever = f.user("forever", { expires_at: null });
  for (const name of ["ended", "held"]) {
    const r = await login(f, name);
    assert.equal(r.status, 200, name + ": " + JSON.stringify(r.body));
  }
  for (const u of [ended, held]) {
    const row = f.db.prepare("SELECT u.status,u.expires_at,s.status plan FROM users u JOIN sub_accounts s ON s.user_id=u.id WHERE u.id=?").get(u.id);
    assert.deepEqual({ ...row }, { status: "active", expires_at: null, plan: "free" });
  }
  const unlimited = (await f.request("/me/entitlements", { token: f.token(forever.id) })).body.entitlements;
  assert.equal(unlimited.status, "legacy");
  const owner = (await f.request("/me/entitlements", { token: f.ownerToken })).body.entitlements;
  assert.ok(["legacy", "admin"].includes(owner.status) || owner.enabled === false || owner.unrestricted, JSON.stringify(owner));
  assert.equal((await f.request("/admin/me", { token: f.ownerToken })).body.paid_plans, true);
  // The cron sweep does the same for everyone else, without deleting anyone.
  const later = f.user("later", { expires_at: NOW() - 40 * DAY, status: "expired" });
  assert.deepEqual(await f.scheduled(), []);
  assert.equal(f.db.prepare("SELECT status FROM users WHERE id=?").get(later.id)?.status, "active", "not deleted after 30 days");
});

test("required update: strict blocks old apps at sign-in and channels; soft keeps them signed in without channels", async () => {
  const f = await fixture();
  const viewer = f.user("viewer", { expires_at: null });
  let saved = await setControls(f, { version_code: 2800, message: "Get 2.8 now.", url: "https://example.test/app", required: true, mode: "strict" }, { whatsapp_url: "https://wa.me/message/STCRVBTJ5BA6E1", telegram_url: "" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.settings.update.required, true); assert.equal(saved.body.settings.update.version_code, 2800);
  assert.equal(saved.body.settings.support.whatsapp_url, "https://wa.me/message/STCRVBTJ5BA6E1");

  const oldLogin = await login(f, "viewer", null);
  assert.equal(oldLogin.status, 426); assert.equal(oldLogin.body.code, "update_required"); assert.match(oldLogin.body.error, /Get 2\.8 now/);
  assert.equal((await login(f, "viewer", 2800)).status, 200);
  assert.equal((await login(f, "owner", null)).status, 200, "admins are never blocked");
  const t = f.token(viewer.id);
  const oldContent = await f.request("/content/access", { token: t });
  assert.equal(oldContent.status, 403); assert.equal(oldContent.body.code, "update_required");
  const newContent = await f.request("/content/access", { token: t, version: 2800 });
  assert.equal(newContent.status, 200);
  assert.equal(newContent.body.content.app_policy.update.required, true, "the new app sees the required update");

  saved = await setControls(f, { version_code: 2800, message: "Get 2.8 now.", url: "https://example.test/app", required: true, mode: "soft" });
  const soft = await f.request("/content/access", { token: t });
  assert.equal(soft.status, 200); assert.equal(soft.body.content.update_required, true); assert.deepEqual(soft.body.content.sources, []);
  assert.equal((await login(f, "viewer", null)).status, 200, "soft does not block sign-in");

  // Not required: the notice stays with App Update Popups, exactly as live today.
  saved = await setControls(f, { version_code: 2900, message: "x", url: "https://example.test/app", required: false, mode: "soft" });
  assert.equal(saved.body.settings.update.version_code, 0);
  // (A fresh session: the sign-ins above used up this viewer's 2-device limit.)
  assert.equal((await f.request("/content/access", { token: f.token(viewer.id) })).body.content.sources.length > 0, true);
  // The CORS preflight allows the app's version header.
  const pre = await f.worker.fetch(new Request("https://test.example/auth/login", { method: "OPTIONS" }), f.env, { waitUntil() {} });
  assert.match(pre.headers.get("Access-Control-Allow-Headers"), /X-Charm-App-Version/);
});

test("emails are encrypted at rest and still work for sign-in, reset lookup, admin search and registration", async () => {
  const f = await fixture({ pii: true });
  const viewer = f.user("viewer");
  assert.deepEqual(await f.scheduled(), []);
  const stored = f.db.prepare("SELECT email,email_hash FROM users WHERE id=?").get(viewer.id);
  assert.match(stored.email, /^enc1:/); assert.ok(stored.email_hash);
  const r = await login(f, "viewer@example.test");
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.user.email, "viewer@example.test");
  assert.equal((await f.request("/me", { token: r.body.token })).body.user.email, "viewer@example.test");
  const reset = await f.request("/auth/challenges", { method: "POST", body: { kind: "reset", login: "viewer@example.test" } });
  assert.ok(reset.status < 500, JSON.stringify(reset.body));
  const search = await f.request("/admin/users?search=" + encodeURIComponent("viewer@example.test"), { token: f.ownerToken });
  assert.equal(search.status, 200); assert.equal(search.body.users.length, 1);
  assert.equal(search.body.users[0].email, "viewer@example.test"); assert.equal(search.body.users[0].plan.status, "free");
  const detail = await f.request("/admin/users/" + viewer.id, { token: f.ownerToken });
  assert.equal(detail.body.user.email, "viewer@example.test");

  const c = await invited(f, "newbie");
  const row = f.db.prepare("SELECT email,email_hash,expires_at FROM users WHERE id=?").get(c.id);
  assert.match(row.email, /^enc1:/); assert.equal(row.expires_at, null, "new accounts start on the free plan");
  const inv = await f.request("/admin/invites", { method: "POST", token: f.ownerToken, body: { account_duration_days: 30, max_sessions: 1, invite_expires_days: 3 } });
  const dup = await f.request("/auth/register", { method: "POST", body: { invite_code: inv.body.invite.invite_code, username: "other", email: "NEWBIE@example.test", password: PASSWORD } });
  assert.equal(dup.status, 409, "the same email cannot register twice");
  const admin = await f.request("/admin/admins", { method: "POST", token: f.ownerToken, body: { username: "helper", email: "helper@example.test", password: PASSWORD, owner_password: PASSWORD, permissions: { can_approve_payments: 1 } } });
  assert.equal(admin.status, 201, JSON.stringify(admin.body));
  assert.match(f.db.prepare("SELECT email FROM users WHERE username='helper'").get().email, /^enc1:/);
  assert.equal(f.db.prepare("SELECT can_approve_payments FROM admin_profiles WHERE user_id=?").get(admin.body.admin.id).can_approve_payments, 1);
});

test("paying: invoice, proof, approval; plan shows for admins; Family & Friend code gives the same tier", async () => {
  const f = await fixture({ pii: true });
  const m = await payMethod(f);
  const c = await invited(f, "buyer");
  await buy(f, c, "tier4", m);
  const ent = (await f.request("/me/entitlements", { token: c.token })).body.entitlements;
  assert.equal(ent.status, "active"); assert.equal(ent.plan.id, "tier4");
  const users = (await f.request("/admin/users", { token: f.ownerToken })).body.users;
  assert.equal(users.find((u) => u.username === "buyer").plan.status, "active");

  const made = await f.request("/referrals/invites", { method: "POST", token: c.token });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal((await f.request("/auth/registration-policy", { method: "POST", body: { invite_code: made.body.invitation.invite_code } })).body.requires_telegram_approval, false);
  const friend = await f.request("/auth/register", { method: "POST", body: { invite_code: made.body.invitation.invite_code, username: "buddy", email: "buddy@example.test", password: PASSWORD } });
  assert.equal(friend.status, 201, JSON.stringify(friend.body));
  const fe = (await f.request("/me/entitlements", { token: friend.body.token })).body.entitlements;
  assert.equal(fe.plan.id, "tier4");

  const money = await f.request("/admin/subscription-money", { token: f.ownerToken });
  assert.equal(money.status, 200, JSON.stringify(money.body));
  const invoice = await f.request("/admin/orders", { token: f.ownerToken });
  assert.equal(invoice.status, 200);
});

test("Mr. Charm: private payment commands, typed choices, link code, group privacy", async () => {
  const f = await fixture();
  const m = await payMethod(f);
  const c = await invited(f, "teller", {});
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('4242','Teller','teller','member',?,?,1)").run(NOW(), c.id);
  const say = () => f.sent.filter((s) => s.method === "sendMessage" || s.method === "sendRichMessage");
  const lastText = () => { const s = say().at(-1)?.body; return String(s?.text || s?.rich_message?.html || ""); };

  f.sent.length = 0;
  await f.dm(4242, { text: "/pay" });
  assert.ok(say().length >= 1, "Mr. Charm answered /pay");
  assert.match(lastText(), /Which plan/);
  assert.match(lastText(), /Mr Charm/, "buttons become typed choices on the live bot");

  // Typed choice "Mr Charm <plan label>" maps back to the plan button, then to the method.
  const choice = JSON.parse(f.db.prepare("SELECT value FROM bot_runtime WHERE key='talk:4242'").get().value).choices;
  const tier1 = choice.find((x) => x.data === "buy:p:tier1");
  assert.ok(tier1, JSON.stringify(choice));
  f.sent.length = 0;
  await f.dm(4242, { text: "Mr Charm " + tier1.label });
  assert.match(lastText(), /How will you pay/);
  const methodChoice = JSON.parse(f.db.prepare("SELECT value FROM bot_runtime WHERE key='talk:4242'").get().value).choices.find((x) => x.data.startsWith("buy:m:tier1:"));
  f.sent.length = 0;
  await f.dm(4242, { text: "Mr Charm " + methodChoice.label });
  const order = f.db.prepare("SELECT reference,status FROM sub_orders WHERE user_id=?").get(c.id);
  assert.equal(order.status, "open"); assert.match(lastText(), new RegExp(order.reference));

  // A payment screenshot sent privately is attached to the open invoice.
  f.sent.length = 0;
  await f.dm(4242, { photo: [{ file_id: "PHOTO1", width: 10, height: 10 }], caption: order.reference + " txn 55667788" });
  assert.equal(f.db.prepare("SELECT status FROM sub_orders WHERE reference=?").get(order.reference).status, "submitted");

  // "Mr Charm my plan" is a plan word, not an AI question.
  f.sent.length = 0;
  await f.dm(4242, { text: "Mr Charm my plan" });
  assert.match(lastText(), /Your plan/);

  // The app's link code (/start link_CODE) links a new Telegram user.
  const other = await invited(f, "linker");
  const link = await f.request("/me/telegram-link", { method: "POST", token: other.token });
  assert.equal(link.status, 200, JSON.stringify(link.body));
  const code = new URL(link.body.link.url).searchParams.get("start");
  f.sent.length = 0;
  await f.dm(9090, { text: "/start " + code });
  assert.equal(f.db.prepare("SELECT account_id FROM bot_members WHERE telegram_id='9090'").get()?.account_id, other.id);

  // In the group, paying commands are answered privately only.
  f.sent.length = 0;
  await f.groupMessage(4242, "/pay");
  assert.match(lastText(), /private chat/);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM sub_orders WHERE user_id=?").get(c.id).n, 1, "nothing created from the group");

  // My Account shows the plan.
  f.sent.length = 0;
  await f.dm(4242, { text: "Mr Charm my account" });
  assert.match(lastText(), /Plan:/);
});

test("scheduled jobs run cleanly with the switch on", async () => {
  const f = await fixture({ pii: true });
  f.user("a", { expires_at: NOW() + 3 * DAY });
  f.user("b", { expires_at: NOW() - DAY });
  assert.deepEqual(await f.scheduled(), []);
  assert.deepEqual(await f.scheduled(), []);
});

test("admin panel: serves every live page plus Plans and Payments, and can point at the test server", async () => {
  const { build } = await import("esbuild");
  const out = new URL("../dist/panel-test.mjs", import.meta.url);
  await build({ entryPoints: [new URL("../panel/worker.js", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1")], bundle: true, format: "esm", outfile: out.pathname.replace(/^\/([A-Z]:)/, "$1"),
    loader: { ".html": "text", ".css": "text", ".png": "binary" }, plugins: [{ name: "client-text", setup(b) { b.onLoad({ filter: /\.client\.js$/ }, async (a) => ({ contents: (await import("node:fs")).readFileSync(a.path, "utf8"), loader: "text" })); } }], logLevel: "error" });
  const panel = (await import(out.href + "?t=" + Date.now())).default;
  for (const path of ["/", "/styles.css", "/panel.js", "/bot.js", "/app-settings.js", "/announcements.js", "/rich-codec.js", "/rich-editor.js", "/mobile.css", "/mobile.js", "/medialab-banner.png", "/medialab-wordmark.png", "/plans.js", "/payments.js"]) {
    const r = await panel.fetch(new Request("https://panel.example" + path), {});
    assert.equal(r.status, 200, path);
  }
  const live = await (await panel.fetch(new Request("https://panel.example/"), {})).text();
  assert.match(live, /charmiptv-account-api\.agentleakage\.workers\.dev/); assert.match(live, /plans\.js/); assert.match(live, /plansTab/);
  const staged = await panel.fetch(new Request("https://panel.example/"), { API_ORIGIN: "https://charmiptv-account-api-staging.agentleakage.workers.dev" });
  const html = await staged.text();
  assert.match(html, /charmiptv-account-api-staging/); assert.doesNotMatch(html, /"https:\/\/charmiptv-account-api\.agentleakage/);
  assert.match(staged.headers.get("Content-Security-Policy"), /connect-src 'self' https:\/\/charmiptv-account-api-staging/);
  assert.match(staged.headers.get("Content-Security-Policy"), /img-src 'self' blob:/);
});

test("Mr. Charm (live bot): buying an extra Family & Friend invite with typed choices", async () => {
  const f = await fixture();
  const m = await payMethod(f);
  const c = await invited(f, "host");
  await buy(f, c, "tier4", m);
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('5151','Host','host','member',?,?,1)").run(NOW(), c.id);
  const choices = () => JSON.parse(f.db.prepare("SELECT value FROM bot_runtime WHERE key='talk:5151'").get().value).choices;
  await f.dm(5151, { text: "/buyinvite" });
  const pkg = choices().find((x) => x.data === "buy:x:t4-12m");
  assert.ok(pkg, JSON.stringify(choices()));
  await f.dm(5151, { text: "Mr Charm " + pkg.label });
  const way = choices().find((x) => x.data.startsWith("buy:y:t4-12m:"));
  assert.ok(way, JSON.stringify(choices()));
  await f.dm(5151, { text: "Mr Charm " + way.label });
  const order = f.db.prepare("SELECT kind,package_id,amount_cents,months FROM sub_orders WHERE user_id=? AND kind='invite'").get(c.id);
  assert.deepEqual({ ...order }, { kind: "invite", package_id: "t4-12m", amount_cents: 4000, months: 12 });
});
