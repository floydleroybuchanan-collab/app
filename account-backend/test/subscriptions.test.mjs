import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, PASSWORD, NOW, DAY } from "./fixture.mjs";
import worker from "../worker.js";
import { addMonths, completePayment, sweepSubscriptions } from "../subscriptions.js";

function on(f, extra = {}) {
  Object.assign(f.env, { SUBSCRIPTIONS: "on", OPEN_SIGNUP: "on", LINE_SECRET_KEY: randomBytes(32).toString("base64"), ...extra });
  return f;
}
async function signup(f, name = "free" + Math.random().toString(36).slice(2, 8)) {
  const r = await f.request("/auth/signup", { method: "POST", body: { username: name, email: name + "@example.test", password: PASSWORD } });
  return r;
}

test("with the switch off nothing changes: no plans, no sign-up, shared sources as before", async () => {
  const f = fixture(); f.user("viewer");
  const t = f.token("viewer");
  const ent = await f.request("/me/entitlements", { token: t });
  assert.equal(ent.status, 200); assert.deepEqual(ent.body.entitlements, { enabled: false });
  assert.equal((await f.request("/trial/start", { method: "POST", token: t, body: {} })).status, 404);
  assert.equal((await f.request("/redeem", { method: "POST", token: t, body: { code: "ABCD-EFGH-JKLM" } })).status, 404);
  assert.equal((await signup(f)).status, 404);
  assert.equal((await f.request("/checkout", { method: "POST", token: t, body: {} })).status, 404);
  const access = await f.request("/content/access", { token: t });
  assert.equal(access.status, 200); assert.equal(access.body.content.sources.length, 2);
  assert.equal(await sweepSubscriptions(f.env), 0);
});

test("accounts from before the switch keep everything as legacy members", async () => {
  const f = on(fixture()); const u = f.user("viewer");
  const ent = (await f.request("/me/entitlements", { token: f.token("viewer") })).body.entitlements;
  assert.equal(ent.enabled, true); assert.equal(ent.status, "legacy");
  assert.ok(ent.features.includes("supplied_channels") && ent.features.includes("vod"));
  assert.equal(ent.paid_until, u.expires_at);
  assert.equal(ent.trial.available, false);
  assert.equal((await f.request("/content/access", { token: f.token("viewer") })).status, 200);
});

test("open sign-up gives the free tier: no supplied channels, one device, and is rate limited", async () => {
  const f = on(fixture());
  const r = await signup(f, "freebie");
  assert.equal(r.status, 201); assert.equal(r.body.user.expires_at, null); assert.equal(r.body.user.max_sessions, 1);
  const ent = (await f.request("/me/entitlements", { token: r.body.token })).body.entitlements;
  assert.equal(ent.status, "free"); assert.deepEqual(ent.features, []); assert.equal(ent.trial.available, true);
  assert.ok(ent.plans.length >= 6 && ent.plans.every((p) => p.public));
  const access = await f.request("/content/access", { token: r.body.token });
  assert.equal(access.status, 403); assert.equal(access.body.code, "plan_required");
  assert.equal((await signup(f, "freebie")).status, 409);
  await signup(f); await signup(f);
  assert.equal((await signup(f)).status, 429, "fourth sign-up from one network on one day");
  assert.equal((await signup(on(fixture(), { OPEN_SIGNUP: "off" }))).status, 404);
});

test("a 7-day trial unlocks paid features once per account and per device, then ends", async () => {
  const f = on(fixture());
  const a = (await signup(f, "triala")).body.token;
  const ent = (await f.request("/trial/start", { method: "POST", token: a, body: { device_id: "tv-1" } })).body.entitlements;
  assert.equal(ent.status, "trial"); assert.ok(ent.features.includes("supplied_channels"));
  assert.ok(Math.abs(ent.paid_until - (NOW() + 7 * DAY)) < 5);
  assert.equal((await f.request("/content/access", { token: a })).status, 200);
  assert.equal((await f.request("/trial/start", { method: "POST", token: a, body: {} })).body.code, "not_free");
  const b = (await signup(f, "trialb")).body.token;
  const again = await f.request("/trial/start", { method: "POST", token: b, body: { device_id: "tv-1" } });
  assert.equal(again.status, 409); assert.equal(again.body.code, "trial_used");
  const tasks = (await f.request("/admin/subscription-tasks", { token: f.ownerToken })).body.tasks;
  assert.equal(tasks.length, 1); assert.equal(tasks[0].action, "create");
  f.db.prepare("UPDATE sub_accounts SET paid_until=? WHERE status='trial'").run(NOW() - 1);
  assert.equal(await sweepSubscriptions(f.env), 1);
  const after = (await f.request("/me/entitlements", { token: a })).body.entitlements;
  assert.equal(after.status, "free"); assert.equal(after.trial.available, false);
  assert.equal((await f.request("/content/access", { token: a })).status, 403);
});

test("gift codes add stacking time once, wrong codes are limited", async () => {
  const f = on(fixture());
  const made = await f.request("/admin/subscription-codes", { method: "POST", token: f.ownerToken, body: { plan_id: "tier1", count: 2, note: "test" } });
  assert.equal(made.status, 201); assert.equal(made.body.codes.length, 2); assert.equal(made.body.months, 3);
  const listed = await f.request("/admin/subscription-codes", { token: f.ownerToken });
  assert.equal(JSON.stringify(listed.body).includes(made.body.codes[0]), false, "plain codes are never stored");
  const t = (await signup(f, "gifted")).body.token;
  const first = (await f.request("/redeem", { method: "POST", token: t, body: { code: made.body.codes[0].toLowerCase() } })).body.entitlements;
  assert.equal(first.status, "active"); assert.equal(first.plan.id, "tier1");
  assert.equal(first.paid_until, addMonths(NOW(), 3));
  const second = (await f.request("/redeem", { method: "POST", token: t, body: { code: made.body.codes[1] } })).body.entitlements;
  assert.equal(second.paid_until, addMonths(addMonths(NOW(), 3), 3), "time stacks");
  assert.equal((await f.request("/redeem", { method: "POST", token: t, body: { code: made.body.codes[0] } })).status, 409);
  for (let i = 0; i < 9; i++) await f.request("/redeem", { method: "POST", token: t, body: { code: "WRONG-CODE-0000" } });
  assert.equal((await f.request("/redeem", { method: "POST", token: t, body: { code: "WRONG-CODE-0001" } })).status, 429);
});

test("a customer's own line replaces the shared sources; secrets stay encrypted and hidden", async () => {
  const f = on(fixture());
  const signed = await signup(f, "liner"); const t = signed.body.token, id = signed.body.user.id;
  await f.request(`/admin/subscriptions/${id}/grant`, { method: "POST", token: f.ownerToken, body: { plan_id: "tier2", months: 6 } });
  const added = await f.request("/admin/subscription-lines", { method: "POST", token: f.ownerToken,
    body: { user_id: id, kind: "xtream", server_url: "http://line.example.test:8080/", username: "cust1", password: "s3cret!", connections: 2 } });
  assert.equal(added.status, 201); assert.equal(JSON.stringify(added.body).includes("s3cret"), false);
  const stored = f.db.prepare("SELECT secret FROM sub_lines WHERE id=?").get(added.body.line.id).secret;
  assert.ok(stored.startsWith("v1:") && !stored.includes("s3cret"));
  const access = await f.request("/content/access", { token: t });
  assert.equal(access.status, 200); assert.equal(access.body.content.sources.length, 1);
  assert.equal(access.body.content.sources[0].playlist_url, "http://line.example.test:8080/get.php?username=cust1&password=s3cret!&type=m3u_plus&output=ts");
  assert.equal(access.body.content.sources[0].epg_url, "http://line.example.test:8080/xmltv.php?username=cust1&password=s3cret!");
  assert.equal(access.body.content.primary.playlist_url, access.body.content.sources[0].playlist_url);
  await f.request(`/admin/subscriptions/${id}/end`, { method: "POST", token: f.ownerToken });
  assert.equal(f.db.prepare("SELECT status FROM sub_lines WHERE id=?").get(added.body.line.id).status, "disabled");
  assert.equal((await f.request("/content/access", { token: t })).status, 403);
  const keyless = on(fixture(), { LINE_SECRET_KEY: "" });
  const r = await keyless.request("/admin/subscription-lines", { method: "POST", token: keyless.ownerToken, body: { kind: "m3u", playlist_url: "http://x.example.test/p.m3u", epg_url: "http://x.example.test/epg.xml" } });
  assert.equal(r.status, 412); assert.equal(r.body.code, "no_line_key");
});

test("plans and paid time: device limit follows the plan, payments count once, owner only", async () => {
  const f = on(fixture());
  const signed = await signup(f, "payer"); const id = signed.body.user.id;
  const pay = { provider: "card", provider_ref: "pi_123", user_id: id, plan_id: "tier4", amount_cents: 7000, currency: "usd" };
  const result = await completePayment(f.env, pay);
  assert.equal(result.plan_id, "tier4"); assert.equal(result.paid_until, addMonths(NOW(), 12));
  assert.deepEqual(await completePayment(f.env, pay), { duplicate: true });
  assert.equal(f.db.prepare("SELECT max_sessions FROM users WHERE id=?").get(id).max_sessions, 3);
  const plans = await f.request("/admin/subscription-plans", { token: f.ownerToken });
  assert.equal(plans.body.plans.find((p) => p.id === "tier4").name, "Couch & Chill");
  const edit = await f.request("/admin/subscription-plans/tier1", { method: "PUT", token: f.ownerToken, body: { price_cents: 1999, features: ["supplied_channels"] } });
  assert.equal(edit.status, 200); assert.equal(edit.body.plan.price_cents, 1999);
  assert.equal((await f.request("/admin/subscription-plans/tier1", { method: "PUT", token: f.ownerToken, body: { features: ["free_money"] } })).status, 400);
  assert.equal((await f.request("/admin/subscription-plans/free", { method: "PUT", token: f.ownerToken, body: { price_cents: 100 } })).status, 400);
  const staff = await f.staff("seller");
  assert.equal((await f.request("/admin/subscription-plans", { token: staff.token })).status, 403);
  const checkout = await f.request("/checkout", { method: "POST", token: signed.body.token, body: { plan_id: "tier1" } });
  assert.equal(checkout.status, 501); assert.equal(checkout.body.code, "payments_not_ready");
});

test("deleting a subscribed account removes its plan and frees its line", async () => {
  const f = on(fixture());
  const signed = await signup(f, "leaver"); const id = signed.body.user.id;
  const line = await f.request("/admin/subscription-lines", { method: "POST", token: f.ownerToken, body: { user_id: id, kind: "m3u", playlist_url: "http://x.example.test/p.m3u", epg_url: "http://x.example.test/epg.xml" } });
  const gone = await f.request("/me", { method: "DELETE", token: signed.body.token, body: { confirmation: "please cancel me", password: PASSWORD } });
  assert.equal(gone.status, 200);
  assert.equal(f.db.prepare("SELECT COUNT(*) c FROM sub_accounts WHERE user_id=?").get(id).c, 0);
  assert.equal(f.db.prepare("SELECT user_id FROM sub_lines WHERE id=?").get(line.body.line.id).user_id, null);
});

test("the scheduled job sweeps due plans only when switched on", async () => {
  const f = on(fixture());
  const signed = await signup(f, "sweeper");
  await f.request(`/admin/subscriptions/${signed.body.user.id}/grant`, { method: "POST", token: f.ownerToken, body: { plan_id: "tier1", months: 3 } });
  f.db.prepare("UPDATE sub_accounts SET paid_until=? WHERE user_id=?").run(NOW() - 10, signed.body.user.id);
  const waits = [];
  await worker.scheduled({}, f.env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.equal(f.db.prepare("SELECT status FROM sub_accounts WHERE user_id=?").get(signed.body.user.id).status, "free");
});
