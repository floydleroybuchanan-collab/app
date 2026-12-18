import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, PASSWORD, NOW, DAY } from "./fixture.mjs";
import { addMonths } from "../subscriptions.js";

function setup() {
  const f = fixture();
  Object.assign(f.env, { SUBSCRIPTIONS: "on", LINE_SECRET_KEY: randomBytes(32).toString("base64") });
  return f;
}
async function invited(f, name) {
  const code = (await f.invite(f.ownerToken, { account_duration_days: 30 })).body.invite.invite_code;
  const r = await f.request("/auth/register", { method: "POST", body: { invite_code: code, username: name, email: name + "@example.test", password: PASSWORD } });
  assert.equal(r.status, 201);
  return { id: r.body.user.id, token: r.body.token };
}
async function buy(f, c, planId) {
  const m = (await f.request("/admin/payment-methods", { token: f.ownerToken })).body.methods.find((x) => x.active)?.id
    || (await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Skrill", details: "pay@example.test" } })).body.id;
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: planId, method_id: m } })).body.order;
  await f.request(`/orders/${o.reference}/paid`, { method: "POST", token: c.token, body: { txn_id: "TX-" + o.reference.slice(-6) } });
  const r = await f.request(`/admin/orders/${o.reference}/approve`, { method: "POST", token: f.ownerToken, body: { confirmed: true } });
  assert.equal(r.status, 200);
  return o.reference;
}
const summary = async (f, c) => (await f.request("/referrals", { token: c.token })).body.referral;

test("12-month plans earn 1 invite (7 months for the friend); lower tiers earn none", async () => {
  const f = setup(); const c = await invited(f, "yearly");
  await buy(f, c, "tier3");
  let s = await summary(f, c);
  assert.equal(s.mode, "plan"); assert.equal(s.available, 0); assert.match(s.generation_disabled_reason, /12-month and 2-year plans/);
  await buy(f, c, "tier4");
  s = await summary(f, c);
  assert.equal(s.available, 1); assert.equal(s.reward_months, 7); assert.equal(s.friend_plan, "Netflix & Chill");

  const made = await f.request("/referrals/invites", { method: "POST", token: c.token });
  assert.equal(made.status, 201); assert.match(made.body.invitation.invite_code, /^FRIEND-[A-Z0-9]{5}-[A-Z0-9]{5}$/);
  assert.equal((await f.request("/referrals/invites", { method: "POST", token: c.token })).status, 409, "no second invite until renewing");

  const friend = await f.request("/auth/register", { method: "POST", body: { invite_code: made.body.invitation.invite_code, username: "buddy", email: "buddy@example.test", password: PASSWORD } });
  assert.equal(friend.status, 201);
  const ent = (await f.request("/me/entitlements", { token: friend.body.token })).body.entitlements;
  assert.equal(ent.plan.id, "tier4", "the friend gets the tier the invite came from"); assert.ok(Math.abs(ent.paid_until - addMonths(NOW(), 7)) < 60, "7 months");
  s = await summary(f, c);
  assert.equal(s.available, 0); assert.equal(s.active_accounts, 1); assert.equal(s.invitations[0].friend, "buddy");
  assert.equal((await f.request("/auth/register", { method: "POST", body: { invite_code: made.body.invitation.invite_code, username: "second", email: "s2@example.test", password: PASSWORD } })).status, 409);

  // The friend's days end: they go to free.
  f.db.prepare("UPDATE sub_accounts SET paid_until=? WHERE user_id=?").run(NOW() - 1, friend.body.user.id);
  assert.equal((await f.request("/me/entitlements", { token: friend.body.token })).body.entitlements.status, "free");
  assert.equal((await summary(f, c)).invitations[0].status, "account_expired");

  // Renewing the 12-month plan gives a new invite.
  await buy(f, c, "tier4");
  assert.equal((await summary(f, c)).available, 1);
});

test("2-year plans earn 2 invites of 12 months; unused codes come back; invites end with the plan; a reversal takes them back", async () => {
  const f = setup(); const c = await invited(f, "twoyear");
  const ref = await buy(f, c, "tier5");
  let s = await summary(f, c);
  assert.equal(s.available, 2); assert.equal(s.reward_months, 12); assert.equal(s.friend_plan, "We're Dating Now");
  const code = (await f.request("/referrals/invites", { method: "POST", token: c.token })).body.invitation.invite_code;
  f.db.prepare("UPDATE sub_referrals SET code_expires_at=? WHERE invite_code=?").run(NOW() - 1, code);
  assert.equal((await summary(f, c)).available, 2, "an unused code returns after 7 days");
  assert.equal((await f.request("/auth/register", { method: "POST", body: { invite_code: code, username: "late", email: "late@example.test", password: PASSWORD } })).status, 409);

  await f.request(`/admin/orders/${ref}/reverse`, { method: "POST", token: f.ownerToken, body: { reason: "Chargeback" } });
  assert.equal((await summary(f, c)).available, 0, "a reversed payment takes back its unused invites");

  await buy(f, c, "tier5");
  f.db.prepare("UPDATE sub_referrals SET valid_until=? WHERE owner_user_id=? AND status='available'").run(NOW() - 1, c.id);
  assert.equal((await summary(f, c)).available, 0, "unused invites end with the plan time that earned them");
});

test("time the owner gives by hand earns no invites; the plan editor sets the numbers", async () => {
  const f = setup(); const c = await invited(f, "gifted");
  await f.request(`/admin/subscriptions/${c.id}/grant`, { method: "POST", token: f.ownerToken, body: { plan_id: "tier5", months: 24 } });
  assert.equal((await summary(f, c)).available, 0);
  const r = await f.request("/admin/subscription-plans/tier3", { method: "PUT", token: f.ownerToken, body: { referral_invites: 1, referral_months: 3 } });
  assert.equal(r.status, 200); assert.equal(r.body.plan.referral_invites, 1);
  assert.equal((await f.request("/admin/subscription-plans/free", { method: "PUT", token: f.ownerToken, body: { referral_invites: 1, referral_months: 3 } })).status, 400);
});

test("upgrading mid-plan moves to the new tier and keeps the time left (2 weeks + 9 months)", async () => {
  const f = setup(); const c = await invited(f, "upgrader");
  await buy(f, c, "tier1");
  const twoWeeks = NOW() + 14 * DAY;
  f.db.prepare("UPDATE sub_accounts SET paid_until=? WHERE user_id=?").run(twoWeeks, c.id);
  await buy(f, c, "tier3");
  const ent = (await f.request("/me/entitlements", { token: c.token })).body.entitlements;
  assert.equal(ent.plan.id, "tier3"); assert.equal(ent.paid_until, addMonths(twoWeeks, 9));
});

test("a friend gets 12 months of the 2-year tier, earns no invites from it, but does from their own purchase", async () => {
  const f = setup(); const c = await invited(f, "bigspender");
  await buy(f, c, "tier5");
  const code = (await f.request("/referrals/invites", { method: "POST", token: c.token })).body.invitation.invite_code;
  const friend = await f.request("/auth/register", { method: "POST", body: { invite_code: code, username: "pal", email: "pal@example.test", password: PASSWORD } });
  const ent = (await f.request("/me/entitlements", { token: friend.body.token })).body.entitlements;
  assert.equal(ent.plan.id, "tier5"); assert.ok(Math.abs(ent.paid_until - addMonths(NOW(), 12)) < 60, "12 months");
  const pal = { id: friend.body.user.id, token: friend.body.token };
  assert.equal((await summary(f, pal)).available, 0, "an invited friend has no invites to give");
  assert.equal((await f.request("/referrals/invites", { method: "POST", token: pal.token })).status, 409);
  await buy(f, pal, "tier4");
  assert.equal((await summary(f, pal)).available, 1, "buying a 12-month plan themselves earns an invite");
});
