// Family & Friend invite rules (paid plans): free invites share the inviter's devices,
// extra invites are bought per billing cycle, and invited plans follow the inviter's plan.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, PASSWORD, NOW, DAY } from "./fixture.mjs";
import { sweepSubscriptions } from "../subscriptions.js";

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
async function methodId(f) {
  const listed = (await f.request("/admin/payment-methods", { token: f.ownerToken })).body.methods.find((x) => x.active);
  return listed?.id || (await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Cash App", details: "$charm" } })).body.id;
}
async function pay(f, c, body) {
  const made = await f.request("/orders", { method: "POST", token: c.token, body: { method_id: await methodId(f), ...body } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const o = made.body.order;
  await f.request(`/orders/${o.reference}/paid`, { method: "POST", token: c.token, body: { txn_id: "TX-" + o.reference.slice(-6) } });
  return { reference: o.reference, approve: () => f.request(`/admin/orders/${o.reference}/approve`, { method: "POST", token: f.ownerToken, body: { confirmed: true } }) };
}
async function buyPlan(f, c, planId) {
  const r = await (await pay(f, c, { plan_id: planId })).approve();
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
async function friendJoins(f, c, name, kind) {
  const made = await f.request("/referrals/invites", { method: "POST", token: c.token, body: kind ? { kind } : undefined });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const r = await f.request("/auth/register", { method: "POST", body: { invite_code: made.body.invitation.invite_code, username: name, email: name + "@example.test", password: PASSWORD } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { id: r.body.user.id, token: r.body.token };
}
const devices = (f, id) => f.db.prepare("SELECT max_sessions FROM users WHERE id=?").get(id).max_sessions;
const ent = async (f, c) => (await f.request("/me/entitlements", { token: c.token })).body.entitlements;
const summary = async (f, c) => (await f.request("/referrals", { token: c.token })).body.referral;

test("new tier numbers: Netflix & Chill 4 devices / 6 profiles, We're Dating Now 6 / 8, We're Talking Now 4 profiles", async () => {
  const f = setup();
  const plans = Object.fromEntries((await f.request("/admin/subscription-plans", { token: f.ownerToken })).body.plans.map((p) => [p.id, p]));
  assert.deepEqual([plans.tier2.profiles, plans.tier4.name, plans.tier4.connections, plans.tier4.profiles, plans.tier4.extra_invites], [4, "Netflix & Chill", 4, 6, 1]);
  assert.deepEqual([plans.tier5.connections, plans.tier5.profiles, plans.tier5.extra_invites, plans.tier5.referral_invites], [6, 8, 2, 2]);
  const pk = (await f.request("/admin/subscription-invite-packages", { token: f.ownerToken })).body.packages;
  assert.deepEqual(pk.filter((p) => p.plan_id === "tier4").map((p) => [p.months, p.price_cents]), [[6, 1500], [12, 4000]]);
  assert.deepEqual(pk.filter((p) => p.plan_id === "tier5").map((p) => [p.months, p.price_cents]), [[6, 1500], [12, 4000], [18, 6500]]);
});

test("a free invite uses one of the inviter's devices; the friend watches on one device and is told the plan comes from an invite", async () => {
  const f = setup(); const c = await invited(f, "host");
  await buyPlan(f, c, "tier4");
  assert.equal(devices(f, c.id), 4);
  const friend = await friendJoins(f, c, "pal");
  assert.equal(devices(f, c.id), 3, "the free invite uses one of the 4 devices");
  assert.equal(devices(f, friend.id), 1);
  const fe = await ent(f, friend);
  assert.equal(fe.plan.id, "tier4"); assert.equal(fe.via_invite, true);
  assert.equal((await summary(f, c)).devices_shared, 1);
});

test("extra invites: bought per billing cycle, don't use devices, can't be bought twice in a cycle", async () => {
  const f = setup(); const c = await invited(f, "buyer");
  // Not on a plan that sells them.
  assert.equal((await f.request("/orders", { token: c.token })).body.invite_packages.packages.length, 0);
  await buyPlan(f, c, "tier4");
  let offer = (await f.request("/orders", { token: c.token })).body.invite_packages;
  assert.equal(offer.per_cycle, 1); assert.equal(offer.remaining, 1); assert.deepEqual(offer.packages.map((p) => p.id), ["t4-6m", "t4-12m"]);
  const bought = await pay(f, c, { package_id: "t4-12m" });
  const inv = (await f.request("/orders", { token: c.token })).body.orders.find((o) => o.reference === bought.reference);
  assert.equal(inv.kind, "invite"); assert.equal(inv.amount_cents, 4000); assert.equal(inv.months, 12);
  // The one extra invite this cycle is taken by the waiting invoice.
  assert.equal((await f.request("/orders", { method: "POST", token: c.token, body: { package_id: "t4-6m", method_id: await methodId(f) } })).status, 409);
  const approved = await bought.approve();
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  offer = (await f.request("/orders", { token: c.token })).body.invite_packages;
  assert.equal(offer.remaining, 0);
  const s = await summary(f, c);
  assert.equal(s.available_free, 1); assert.equal(s.available_bought, 1);
  // A bought invite: the friend gets 12 months, and the buyer keeps all 4 devices.
  const friend = await friendJoins(f, c, "extra", "bought");
  const fe = await ent(f, friend);
  assert.equal(fe.plan.id, "tier4"); assert.ok(Math.abs(fe.paid_until - (NOW() + 365 * DAY)) < 2 * DAY);
  assert.equal(devices(f, c.id), 4, "bought invites use none of the buyer's devices");
  // Renewing starts a new billing cycle: another extra invite can be bought.
  await buyPlan(f, c, "tier4");
  assert.equal((await f.request("/orders", { token: c.token })).body.invite_packages.remaining, 1);
});

test("invited friends follow the inviter: inviter's plan ends or drops below theirs, they go to the free plan", async () => {
  const f = setup(); const c = await invited(f, "boss");
  await buyPlan(f, c, "tier5");
  const one = await friendJoins(f, c, "one");
  const two = await friendJoins(f, c, "two");
  assert.equal(devices(f, c.id), 4, "6 devices less 2 free invites in use");
  // The owner moves the inviter down to Netflix & Chill: friends on We're Dating Now drop to free.
  assert.equal((await f.request(`/admin/subscriptions/${c.id}/change`, { method: "POST", token: f.ownerToken, body: { plan_id: "tier4", paid_until: NOW() + 100 * DAY } })).status, 200);
  for (const friend of [one, two]) { const e = await ent(f, friend); assert.equal(e.status, "free"); assert.equal(e.via_invite, false); }
  assert.equal(devices(f, c.id), 4, "the devices come back (Netflix & Chill has 4)");
  const ended = (await summary(f, c)).invitations.filter((i) => i.status === "account_expired");
  assert.equal(ended.length, 2); assert.ok(ended.every((i) => i.end_reason === "inviter_plan_ended"));
});

test("an inviter who doesn't renew: friends drop to free at the scheduled check, even with time left", async () => {
  const f = setup(); const c = await invited(f, "lapser");
  await buyPlan(f, c, "tier4");
  const friend = await friendJoins(f, c, "left");
  f.db.prepare("UPDATE sub_accounts SET paid_until=? WHERE user_id=?").run(NOW() - 10, c.id);
  await sweepSubscriptions(f.env);
  assert.equal(f.db.prepare("SELECT status FROM sub_accounts WHERE user_id=?").get(friend.id).status, "free");
  assert.equal(devices(f, friend.id), 1);
});

test("a friend who buys their own plan is no longer tied to the inviter, and the inviter gets the device back", async () => {
  const f = setup(); const c = await invited(f, "giver");
  await buyPlan(f, c, "tier4");
  const friend = await friendJoins(f, c, "grown");
  assert.equal(devices(f, c.id), 3);
  await buyPlan(f, friend, "tier2");
  const fe = await ent(f, friend);
  assert.equal(fe.plan.id, "tier2"); assert.equal(fe.via_invite, false); assert.equal(devices(f, friend.id), 2);
  assert.ok(Math.abs(fe.paid_until - (NOW() + 91 * DAY)) < 4 * DAY, "their own plan starts now; the invite's time is not carried over");
  assert.equal(devices(f, c.id), 4);
  // Now the inviter lapses: the friend keeps their own plan.
  f.db.prepare("UPDATE sub_accounts SET paid_until=? WHERE user_id=?").run(NOW() - 10, c.id);
  await sweepSubscriptions(f.env);
  assert.equal((await ent(f, friend)).status, "active");
});

test("a reversed extra-invite payment takes the invite back; a friend already using it goes to free", async () => {
  const f = setup(); const c = await invited(f, "rev");
  await buyPlan(f, c, "tier5");
  const bought = await pay(f, c, { package_id: "t5-18m" });
  assert.equal((await bought.approve()).status, 200);
  const friend = await friendJoins(f, c, "rfriend", "bought");
  assert.equal((await ent(f, friend)).status, "active");
  const r = await f.request(`/admin/orders/${bought.reference}/reverse`, { method: "POST", token: f.ownerToken, body: { reason: "chargeback" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await ent(f, friend)).status, "free");
  assert.equal((await ent(f, c)).status, "active", "the buyer's own plan is untouched");
});

test("the owner can change a package's price and switch it off", async () => {
  const f = setup();
  const r = await f.request("/admin/subscription-invite-packages/t4-6m", { method: "PUT", token: f.ownerToken, body: { price_cents: 1800, active: false } });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.package.price_cents, 1800); assert.equal(r.body.package.active, false);
  const c = await invited(f, "late"); await buyPlan(f, c, "tier4");
  assert.deepEqual((await f.request("/orders", { token: c.token })).body.invite_packages.packages.map((p) => p.id), ["t4-12m"]);
  const added = await f.request("/admin/subscription-invite-packages", { method: "POST", token: f.ownerToken, body: { plan_id: "tier4", months: 3, price_cents: 900 } });
  assert.equal(added.status, 201);
  const staffer = await f.staff("helper");
  assert.equal((await f.request("/admin/subscription-invite-packages", { token: staffer.token })).status, 403, "owner only");
});
