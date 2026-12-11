import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, OWNER, PASSWORD, NOW, DAY } from "./fixture.mjs";
import { sendRenewalReminders } from "../reminders.js";

function setup() {
  const f = fixture(), sent = [];
  Object.assign(f.env, { SUBSCRIPTIONS: "on", LINE_SECRET_KEY: randomBytes(32).toString("base64"), TELEGRAM_BOT_TOKEN: "fake" });
  f.env.TELEGRAM_FETCH = async (url, opt) => { sent.push({ method: url.split("/").pop(), body: JSON.parse(opt.body) }); return Response.json({ ok: true, result: { message_id: sent.length } }); };
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('555','Owner','owner','member',?,?,1)").run(NOW(), OWNER);
  return { ...f, sent };
}
async function invited(f, name) {
  const code = (await f.invite(f.ownerToken, { account_duration_days: 30 })).body.invite.invite_code;
  const r = await f.request("/auth/register", { method: "POST", body: { invite_code: code, username: name, email: name + "@example.test", password: PASSWORD } });
  assert.equal(r.status, 201);
  return { id: r.body.user.id, token: r.body.token };
}
const link = (f, userId, tg) => f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES(?,?,?,'member',?,?,1)").run(tg, "C", "c" + tg, NOW(), userId);
const setUntil = (f, userId, status, until) => f.db.prepare("UPDATE sub_accounts SET status=?,plan_id=?,paid_until=? WHERE user_id=?").run(status, status === "trial" ? "tier1" : "tier3", until, userId);
const texts = (f, chat) => f.sent.filter((s) => s.body.chat_id === chat).map((s) => s.body.text);

test("renewal reminders go out 7 and 2 days before the end, once each, and start fresh after a renewal", async () => {
  const f = setup(); const c = await invited(f, "renewer"); link(f, c.id, "777");
  const rev = (await f.request("/admin/app-settings", { token: f.ownerToken })).body.settings.revision;
  await f.request("/admin/app-settings", { method: "PUT", token: f.ownerToken, body: { revision: rev, multiview_max: 4, provider_limits: { primary: 0, secondary: 0, tertiary: 0, quaternary: 0 },
    update: { version_code: 0, message: "", url: "" }, support: { whatsapp_url: "https://wa.me/message/EXAMPLE123" } } });
  setUntil(f, c.id, "active", NOW() + 6 * DAY);
  assert.equal(await sendRenewalReminders(f.env), 1);
  assert.match(texts(f, "777")[0], /Fourplay plan ends in 6 days/); assert.match(texts(f, "777")[0], /Pay for a plan/); assert.match(texts(f, "777")[0], /wa\.me\/message\/EXAMPLE123/);
  assert.equal(await sendRenewalReminders(f.env), 0, "never twice");
  setUntil(f, c.id, "active", NOW() + DAY + 3600);
  assert.equal(await sendRenewalReminders(f.env), 1); assert.match(texts(f, "777")[1], /ends in 2 days/);
  assert.equal(await sendRenewalReminders(f.env), 0);
  // Renewed: a new end date, so its reminders can come again later.
  setUntil(f, c.id, "active", NOW() + 5 * DAY);
  assert.equal(await sendRenewalReminders(f.env), 1);

  // A trial only gets the 2-day reminder; plans ending later get none yet.
  const t = await invited(f, "trialist"); link(f, t.id, "888");
  setUntil(f, t.id, "trial", NOW() + 6 * DAY);
  assert.equal(await sendRenewalReminders(f.env), 0);
  setUntil(f, t.id, "trial", NOW() + 40 * 3600);
  assert.equal(await sendRenewalReminders(f.env), 1); assert.match(texts(f, "888")[0], /free trial ends in 2 days/);
  setUntil(f, t.id, "trial", NOW() + 20 * 3600);
  assert.equal(await sendRenewalReminders(f.env), 1); assert.match(texts(f, "888")[1], /Last day: your free trial ends within 24 hours/);
  assert.equal(await sendRenewalReminders(f.env), 0, "the last-day reminder goes once");

  // Paid plans off: nothing is sent.
  f.env.SUBSCRIPTIONS = "off"; setUntil(f, t.id, "active", NOW() + 3 * DAY);
  assert.equal(await sendRenewalReminders(f.env), 0);
});

test("the panel lists who is ending soon, reminds by hand once an hour, and can change a plan or end date", async () => {
  const f = setup(); const c = await invited(f, "soon"); link(f, c.id, "777");
  setUntil(f, c.id, "active", NOW() + 3 * DAY);
  const list = (await f.request("/admin/subscriptions?status=expiring7", { token: f.ownerToken })).body.subscriptions;
  assert.equal(list.length, 1); assert.equal(list[0].on_telegram, true); assert.equal(list[0].last_reminder, null);
  const r = await f.request(`/admin/subscriptions/${c.id}/remind`, { method: "POST", token: f.ownerToken });
  assert.equal(r.status, 200); assert.equal(r.body.delivered, true);
  assert.equal((await f.request(`/admin/subscriptions/${c.id}/remind`, { method: "POST", token: f.ownerToken })).status, 429);
  assert.ok((await f.request("/admin/subscriptions?status=expiring7", { token: f.ownerToken })).body.subscriptions[0].last_reminder.delivered);

  const later = NOW() + 100 * DAY;
  const changed = await f.request(`/admin/subscriptions/${c.id}/change`, { method: "POST", token: f.ownerToken, body: { plan_id: "tier5", paid_until: later, note: "Upgrade" } });
  assert.equal(changed.status, 200);
  const ent = (await f.request("/me/entitlements", { token: c.token })).body.entitlements;
  assert.equal(ent.plan.id, "tier5"); assert.equal(ent.paid_until, later); assert.equal(ent.connections, 4);
  assert.equal((await f.request(`/admin/subscriptions/${c.id}/change`, { method: "POST", token: f.ownerToken, body: { paid_until: NOW() - 5 } })).status, 400);
  assert.equal((await f.request(`/admin/subscriptions/${c.id}/change`, { method: "POST", token: f.ownerToken, body: { plan_id: "free" } })).status, 400);
});

test("payments: change method before paying, undo an approval, reopen a rejection, money summary and spreadsheet", async () => {
  const f = setup();
  const m1 = (await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Skrill", details: "a@x.test" } })).body.id;
  const m2 = (await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Revolut", details: "@charming" } })).body.id;
  const c = await invited(f, "payer");
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: m1 } })).body.order;
  const switched = await f.request(`/orders/${o.reference}/method`, { method: "POST", token: c.token, body: { method_id: m2 } });
  assert.equal(switched.status, 200); assert.equal(switched.body.order.reference, o.reference); assert.equal(switched.body.order.method_name, "Revolut");
  assert.equal(f.db.prepare("SELECT method_details FROM sub_orders").get().method_details, "@charming");

  await f.request(`/orders/${o.reference}/paid`, { method: "POST", token: c.token, body: { txn_id: "RV-1234" } });
  assert.equal((await f.request(`/orders/${o.reference}/method`, { method: "POST", token: c.token, body: { method_id: m1 } })).status, 409, "not after saying it was paid");
  await f.request(`/admin/orders/${o.reference}/approve`, { method: "POST", token: f.ownerToken, body: { confirmed: true } });
  assert.equal((await f.request("/me/entitlements", { token: c.token })).body.entitlements.status, "active");

  const checker = await f.staff("checker", { can_approve_payments: 1 });
  assert.equal((await f.request(`/admin/orders/${o.reference}/reverse`, { method: "POST", token: checker.token, body: { reason: "Chargeback" } })).status, 403);
  const reversed = await f.request(`/admin/orders/${o.reference}/reverse`, { method: "POST", token: f.ownerToken, body: { reason: "Chargeback from Revolut" } });
  assert.equal(reversed.status, 200, JSON.stringify(reversed.body)); assert.equal(reversed.body.order.status, "reversed"); assert.equal(reversed.body.ended, true);
  assert.equal((await f.request("/me/entitlements", { token: c.token })).body.entitlements.status, "free", "the time it added is gone");
  assert.equal(f.db.prepare("SELECT status FROM sub_payments WHERE provider_ref=?").get(o.reference).status, "refunded");
  const receipt = await (await (await import("../worker.js")).default.fetch(new Request("https://t.example" + reversed.body.order.download_path + ".txt"), f.env)).text();
  assert.match(receipt, /PAYMENT REVERSED/);

  const o2 = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier2", method_id: m1 } })).body.order;
  await f.request(`/orders/${o2.reference}/paid`, { method: "POST", token: c.token, body: { txn_id: "SK-9999" } });
  await f.request(`/admin/orders/${o2.reference}/reject`, { method: "POST", token: checker.token, body: { reason: "Not found" } });
  const reopened = await f.request(`/admin/orders/${o2.reference}/reopen`, { method: "POST", token: checker.token });
  assert.equal(reopened.status, 200); assert.equal(reopened.body.order.status, "submitted");
  await f.request(`/admin/orders/${o2.reference}/approve`, { method: "POST", token: checker.token, body: { confirmed: true } });

  const money = await f.request("/admin/subscription-money", { token: f.ownerToken });
  assert.equal(money.status, 200);
  assert.ok(money.body.rows.some((r) => r.method === "Skrill" && r.status === "paid" && r.cents === 4000));
  assert.ok(money.body.rows.some((r) => r.method === "Revolut" && r.status === "refunded" && r.cents === 2100));
  assert.equal((await f.request("/admin/subscription-money", { token: checker.token })).status, 403, "owner only");
  const csv = await (await import("../worker.js")).default.fetch(new Request("https://t.example/admin/subscription-money.csv", { headers: { Authorization: "Bearer " + f.ownerToken } }), f.env);
  assert.match(csv.headers.get("Content-Disposition"), /attachment; filename="Charming-MediaLab-payments-/);
  const bytes = new Uint8Array(await csv.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], "marked UTF-8 so Excel shows names correctly");
  const text = new TextDecoder().decode(bytes);
  assert.match(text, /^Date \(UTC\),Customer,Plan,Paid with,Reference,Amount,Currency,Status/);
  assert.match(text, new RegExp(`payer,Just Friends,Revolut,${o.reference},21\\.00,USD,refunded`));
});

test("update required: old apps get no channels but still get the update notice; new apps are unaffected", async () => {
  const f = fixture(); f.user("viewer"); const t = f.token("viewer");
  const base = { revision: (await f.request("/admin/app-settings", { token: f.ownerToken })).body.settings.revision, multiview_max: 4, provider_limits: { primary: 0, secondary: 0, tertiary: 0, quaternary: 0 } };
  const bad = await f.request("/admin/app-settings", { method: "PUT", token: f.ownerToken, body: { ...base, update: { version_code: 0, message: "", url: "", required: true } } });
  assert.equal(bad.status, 400, "needs a version first");
  assert.equal((await f.request("/admin/app-settings", { method: "PUT", token: f.ownerToken, body: { ...base, update: { version_code: 0, message: "", url: "" }, support: { whatsapp_url: "https://evil.example/x" } } })).status, 400);
  const ok = await f.request("/admin/app-settings", { method: "PUT", token: f.ownerToken, body: { ...base, update: { version_code: 2800, message: "Update to 2.8 to keep watching.", url: "https://example.test/download", required: true } } });
  assert.equal(ok.status, 200); assert.equal(ok.body.settings.update.required, true);
  const worker = (await import("../worker.js")).default;
  const ask = async (version) => (await worker.fetch(new Request("https://t.example/content/access", { headers: { Authorization: "Bearer " + t, ...(version ? { "X-Charm-App-Version": String(version) } : {}) } }), f.env)).json();
  const old = await ask(null);
  assert.equal(old.success, true); assert.deepEqual(old.content.sources, []); assert.equal(old.content.update_required, true);
  assert.equal(old.content.app_policy.update.version_code, 2800, "the old app still shows the update popup");
  assert.deepEqual((await ask(2701)).content.sources, []);
  assert.equal((await ask(2800)).content.sources.length, 2);
});

test("only the owner sees money amounts; admins see the customer, tier, length and status", async () => {
  const f = setup();
  const m = (await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Skrill", details: "a@x.test" } })).body.id;
  const checker = await f.staff("checker", { can_approve_payments: 1 });
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('666','Checker','checker','member',?,?,1)").run(NOW(), checker.id);
  const c = await invited(f, "buyer");
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier3", method_id: m } })).body.order;
  f.sent.length = 0;
  await f.request(`/orders/${o.reference}/paid`, { method: "POST", token: c.token, body: { txn_id: "SK-4242" } });
  const ownerAlert = texts(f, "555")[0], staffAlert = texts(f, "666")[0];
  assert.match(ownerAlert, /Amount: \$56\.00 by Skrill/);
  assert.doesNotMatch(staffAlert, /\$|56/); assert.match(staffAlert, /Fourplay \(9 months\)/); assert.match(staffAlert, /owner has confirmed/);

  const staffList = (await f.request("/admin/orders", { token: checker.token })).body;
  assert.equal(staffList.can_see_money, false);
  assert.equal(staffList.orders[0].amount_cents, undefined); assert.equal(staffList.orders[0].download_path, undefined); assert.equal(staffList.orders[0].months, 9);
  const staffDetails = (await f.request(`/admin/orders/${o.reference}`, { token: checker.token })).body;
  assert.equal(staffDetails.order.amount_cents, undefined); assert.equal(staffDetails.order.status, "submitted");
  assert.equal((await f.request("/admin/orders", { token: f.ownerToken })).body.orders[0].amount_cents, 5600);
});

test("the app hears about a payment decision too (not only Telegram)", async () => {
  const f = setup();
  const m = (await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Skrill" } })).body.id;
  const c = await invited(f, "notg");
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: m } })).body.order;
  assert.equal((await f.request("/me/entitlements", { token: c.token })).body.entitlements.latest_payment, null);
  await f.request(`/orders/${o.reference}/paid`, { method: "POST", token: c.token, body: { txn_id: "TX-1111" } });
  await f.request(`/admin/orders/${o.reference}/reject`, { method: "POST", token: f.ownerToken, body: { reason: "Nothing arrived" } });
  const latest = (await f.request("/me/entitlements", { token: c.token })).body.entitlements.latest_payment;
  assert.equal(latest.reference, o.reference); assert.equal(latest.status, "rejected"); assert.equal(latest.note, "Nothing arrived");
});

test("every admin sees each account's plan on the Users page; free accounts do not fill an admin's invite budget", async () => {
  const f = setup();
  const staff = await f.staff("inviter", { max_open_accounts: 1, max_accounts_total: 5, max_pending_invites: 3 });
  const first = await f.invite(staff.token, { account_duration_days: 30, max_sessions: 1 });
  assert.equal(first.status, 201);
  const reg = await f.request("/auth/register", { method: "POST", body: { invite_code: first.body.invite.invite_code, username: "freeguy", email: "fg@example.test", password: PASSWORD } });
  assert.equal(reg.status, 201);
  // The new account is on the free plan, so the admin can still invite someone else.
  assert.equal((await f.invite(staff.token, { account_duration_days: 30, max_sessions: 1 })).status, 201);
  const users = (await f.request("/admin/users", { token: staff.token })).body.users;
  const row = users.find((u) => u.username === "freeguy");
  assert.equal(row.plan.status, "free"); assert.equal(row.plan.paid_until, null);
  assert.equal(JSON.stringify(row).includes("price"), false);
  const one = (await f.request("/admin/users/" + row.id, { token: staff.token })).body.user;
  assert.equal(one.plan.name, "Breadcrumbs");
});

test("recent accounts: list the last 60 days with their old end date, then give a tier to the picked ones", async () => {
  const f = setup();
  const recent = f.user("recentone", { created_at: NOW() - 10 * DAY, expires_at: NOW() + 50 * DAY });
  const other = f.user("recenttwo", { created_at: NOW() - 20 * DAY, expires_at: NOW() + 5 * DAY });
  f.user("oldtimer", { created_at: NOW() - 200 * DAY });
  const list = (await f.request("/admin/subscription-recent?days=60", { token: f.ownerToken })).body.accounts;
  assert.deepEqual(list.map((a) => a.username), ["recentone", "recenttwo"]);
  assert.equal(list[0].old_end, recent.expires_at); assert.equal(list[0].plan.status, "free");
  const staff = await f.staff("nosy");
  assert.equal((await f.request("/admin/subscription-recent", { token: staff.token })).status, 403, "owner only");

  // Until the end date they had before paid plans.
  let r = await f.request("/admin/subscription-bulk", { method: "POST", token: f.ownerToken, body: { user_ids: [recent.id, other.id], plan_id: "tier2", mode: "old_end" } });
  assert.equal(r.status, 200); assert.ok(r.body.results.every((x) => x.ok));
  const a = (await f.request("/me/entitlements", { token: f.token("recentone") })).body.entitlements;
  assert.equal(a.plan.id, "tier2"); assert.equal(a.paid_until, recent.expires_at);
  // A number of months, added on top.
  r = await f.request("/admin/subscription-bulk", { method: "POST", token: f.ownerToken, body: { user_ids: [other.id], plan_id: "tier2", mode: "months", months: 3 } });
  assert.ok(r.body.results[0].ok && r.body.results[0].paid_until > other.expires_at + 80 * DAY);
  // An unknown account is reported, the rest still go through.
  r = await f.request("/admin/subscription-bulk", { method: "POST", token: f.ownerToken, body: { user_ids: ["nope", recent.id], plan_id: "tier1", mode: "until", paid_until: NOW() + 30 * DAY } });
  assert.equal(r.body.results[0].ok, false); assert.equal(r.body.results[1].ok, true);
  assert.equal((await f.request("/admin/subscription-bulk", { method: "POST", token: f.ownerToken, body: { user_ids: [], plan_id: "tier1", mode: "months", months: 1 } })).status, 400);

  const worker = (await import("../worker.js")).default;
  const csv = await worker.fetch(new Request("https://t.example/admin/subscription-recent.csv?days=60", { headers: { Authorization: "Bearer " + f.ownerToken } }), f.env);
  const text = new TextDecoder().decode(await csv.arrayBuffer());
  assert.match(text, /^Username,Email,Created,Created by,Old end date,Plan now,Plan ends,On Mr\. Charm/);
  assert.match(text, /recentone,recentone@example\.test,/); assert.doesNotMatch(text, /oldtimer/);
});
