// Locks in what the full review of the paid-plans work found and fixed.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, OWNER, PASSWORD, NOW, DAY } from "./fixture.mjs";
import { sendRenewalReminders } from "../reminders.js";
import { sendInvoiceNudges, processBroadcasts, sendDailySummary } from "../growth.js";
import worker from "../worker.js";

function setup({ bot = true } = {}) {
  const f = fixture(), sent = [];
  Object.assign(f.env, { SUBSCRIPTIONS: "on", LINE_SECRET_KEY: randomBytes(32).toString("base64"), TELEGRAM_BOT_TOKEN: "fake" });
  f.env.TELEGRAM_FETCH = async (url, opt) => { sent.push({ method: url.split("/").pop(), body: JSON.parse(opt.body) }); return Response.json({ ok: true, result: { message_id: sent.length } }); };
  if (bot) f.db.prepare("UPDATE bot_settings SET json=json_set(json,'$.enabled',json('true')) WHERE id=1").run();
  return { ...f, sent };
}

test("admin accounts keep full access: they cannot buy, redeem or be given plan time, and get no renewal reminders", async () => {
  const f = setup();
  const m = (await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Cash App", details: "$x" } })).body.id;
  const staff = await f.staff("viewerstaff");
  f.db.prepare("UPDATE users SET expires_at=? WHERE id=?").run(NOW() + 3 * DAY, staff.id);
  f.db.prepare("UPDATE admin_profiles SET viewer_access=1 WHERE user_id=?").run(staff.id); // an admin who also watches
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('4321','S','s','member',?,?,1)").run(NOW(), staff.id);
  const res = await f.request("/me/entitlements", { token: staff.token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const ent = res.body.entitlements;
  assert.equal(ent.status, "legacy");
  const buy = await f.request("/orders", { method: "POST", token: staff.token, body: { plan_id: "tier1", method_id: m } });
  assert.equal(buy.status, 409); assert.equal(buy.body.code, "admin_account");
  const codes = (await f.request("/admin/subscription-codes", { method: "POST", token: f.ownerToken, body: { plan_id: "tier1", count: 1 } })).body.codes;
  const redeem = await f.request("/redeem", { method: "POST", token: staff.token, body: { code: codes[0] } });
  assert.equal(redeem.status, 409);
  assert.equal((await f.request("/me/entitlements", { token: staff.token })).body.entitlements.status, "legacy", "still full access");
  assert.equal(await sendRenewalReminders(f.env), 0, "admins are never nagged to renew");
});

test("when Mr. Charm is switched off in the panel, nothing is sent to anyone", async () => {
  const f = setup({ bot: false });
  const m = (await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Cash App", details: "$x" } })).body.id;
  const code = (await f.invite(f.ownerToken, { account_duration_days: 30 })).body.invite.invite_code;
  const c = (await f.request("/auth/register", { method: "POST", body: { invite_code: code, username: "quiet", email: "quiet@example.test", password: PASSWORD } })).body;
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('777','Q','q','member',?,?,1)").run(NOW(), c.user.id);
  f.db.prepare("UPDATE sub_accounts SET status='active',plan_id='tier1',paid_until=? WHERE user_id=?").run(NOW() + DAY, c.user.id);
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier2", method_id: m } })).body.order;
  f.db.prepare("UPDATE sub_orders SET created_at=?,expires_at=? WHERE reference=?").run(NOW() - 40 * 3600, NOW() + 3 * 3600, o.reference);
  await f.request(`/orders/${o.reference}/paid`, { method: "POST", token: c.token, body: { txn_id: "QQ-1234" } });
  f.env.DAILY_SUMMARY_HOUR_UTC = String(new Date().getUTCHours());
  assert.equal(await sendRenewalReminders(f.env), 0);
  assert.equal(await sendInvoiceNudges(f.env), 0);
  assert.equal(await sendDailySummary(f.env), false);
  assert.equal(await processBroadcasts(f.env), 0);
  assert.equal(f.sent.filter((s) => s.method === "sendMessage" || s.method === "sendPhoto").length, 0, "no alerts, notices or reminders");
});

test("system errors are never shown to users; our own reason codes are", async () => {
  const f = setup();
  f.user("viewer");
  // A database failure carries a system code (like ERR_SQLITE_ERROR): users get the generic message.
  const realPrepare = f.env.DB.prepare;
  f.env.DB.prepare = (sql) => { if (/FROM sub_accounts/.test(sql)) { const e = new Error("no such table: secret_internal_detail"); e.code = "ERR_SQLITE_ERROR"; throw e; } return realPrepare(sql); };
  const r = await worker.fetch(new Request("https://t.example/me/entitlements", { headers: { Authorization: "Bearer " + f.token("viewer") } }), f.env);
  const body = await r.json();
  assert.equal(r.status, 500); assert.doesNotMatch(body.error, /secret_internal_detail/); assert.equal(body.code, undefined);
  f.env.DB.prepare = realPrepare;
  // Our own reason codes still reach the app.
  const free = await f.request("/auth/signup", { method: "POST", body: { username: "x", email: "x@example.test", password: PASSWORD } });
  assert.equal(free.status, 404);
});
