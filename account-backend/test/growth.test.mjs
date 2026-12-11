import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, OWNER, PASSWORD, NOW, DAY } from "./fixture.mjs";
import { handleUpdate } from "../bot-telegram.js";
import { processBroadcasts, sendDailySummary, sendInvoiceNudges } from "../growth.js";
import { q } from "../bot-store.js";

const configuration = { enabled: true, group_id: "-100123456789", bot_username: "MrCharmBot", auto_tokens: false, token_days: 90, connections: 2, invite_days: 7, accounts_enabled: true, downloads_enabled: true, reminder_enabled: false, reminder_hours: 6 };
let n = 1;
const dm = (from, text) => ({ update_id: n++, message: { message_id: n, chat: { id: Number(from), type: "private" }, from: { id: Number(from), first_name: "T" }, text } });
const press = (from, data) => ({ update_id: n++, callback_query: { id: "cb" + n, data, from: { id: Number(from), first_name: "T" }, message: { message_id: 9, chat: { id: Number(from), type: "private" } } } });

async function setup() {
  const f = fixture(), sent = [];
  Object.assign(f.env, { SUBSCRIPTIONS: "on", LINE_SECRET_KEY: randomBytes(32).toString("base64"), TELEGRAM_BOT_TOKEN: "fake" });
  f.env.TELEGRAM_FETCH = async (url, opt) => { sent.push({ method: url.split("/").pop(), body: JSON.parse(opt.body) }); return Response.json({ ok: true, result: { message_id: sent.length } }); };
  await q(f.env, "UPDATE bot_settings SET json=?1", JSON.stringify(configuration)).run();
  f.db.prepare("INSERT INTO account_telegram_contacts(user_id,username,telegram_id,updated_at) VALUES(?,?,?,?)").run(OWNER, "CharmOwner", "555", NOW());
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,dm_started) VALUES('555','Owner','CharmOwner','member',?,1)").run(NOW());
  const m = (await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Cash App", details: "$CharmingMedia" } })).body.id;
  const customers = [];
  for (const name of ["amy", "bob", "cat"]) {
    const code = (await f.invite(f.ownerToken, { account_duration_days: 30 })).body.invite.invite_code;
    const r = await f.request("/auth/register", { method: "POST", body: { invite_code: code, username: name, email: name + "@example.test", password: PASSWORD } });
    const tg = String(700 + customers.length);
    f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES(?,?,?,'member',?,?,1)").run(tg, name, name, NOW(), r.body.user.id);
    customers.push({ id: r.body.user.id, token: r.body.token, tg });
  }
  const texts = (chat) => sent.filter((s) => String(s.body.chat_id) === String(chat) && s.method === "sendMessage").map((s) => s.body.text);
  return { ...f, sent, method: m, customers, texts };
}

test("discount codes: percent off, plan limits, use limits, end dates; counted on approval; in the bot too", async () => {
  const f = await setup(); const [amy, bob] = f.customers;
  const made = await f.request("/admin/subscription-discounts", { method: "POST", token: f.ownerToken, body: { code: "spring20", percent: 20, days: 7, max_uses: 1, plan_ids: ["tier3"] } });
  assert.equal(made.status, 201); assert.equal(made.body.code, "SPRING20");
  assert.equal((await f.request("/admin/subscription-discounts", { method: "POST", token: f.ownerToken, body: { code: "SPRING20", percent: 10, days: 1 } })).status, 409);
  const wrongPlan = await f.request("/orders", { method: "POST", token: amy.token, body: { plan_id: "tier1", method_id: f.method, discount_code: "SPRING20" } });
  assert.equal(wrongPlan.status, 400); assert.match(wrongPlan.body.error, /doesn't apply to this plan/);
  const o = (await f.request("/orders", { method: "POST", token: amy.token, body: { plan_id: "tier3", method_id: f.method, discount_code: "spring20" } })).body.order;
  assert.equal(o.amount_cents, 5200); assert.equal(o.original_cents, 6500); assert.equal(o.discount_code, "SPRING20");
  const copy = await (await (await import("../worker.js")).default.fetch(new Request("https://t.example" + o.download_path + ".txt"), f.env)).text();
  assert.match(copy, /Discount: SPRING20, was \$65\.00/);
  await f.request(`/orders/${o.reference}/paid`, { method: "POST", token: amy.token, body: { txn_id: "CA-1234" } });
  await f.request(`/admin/orders/${o.reference}/approve`, { method: "POST", token: f.ownerToken, body: { confirmed: true } });
  assert.equal(f.db.prepare("SELECT uses FROM sub_discounts WHERE code='SPRING20'").get().uses, 1);
  const usedUp = await f.request("/orders", { method: "POST", token: bob.token, body: { plan_id: "tier3", method_id: f.method, discount_code: "SPRING20" } });
  assert.equal(usedUp.status, 400); assert.match(usedUp.body.error, /used up/);
  const staff = await f.staff("viewer", { can_approve_payments: 1 });
  assert.equal((await f.request("/admin/orders?status=all", { token: staff.token })).body.orders[0].original_cents, undefined, "admins never see money");
  // In Mr. Charm: /pay CODE then pick a plan and way to pay.
  await f.request("/admin/subscription-discounts", { method: "POST", token: f.ownerToken, body: { code: "TEN", percent: 10, days: 3 } });
  await handleUpdate(f.env, dm(bob.tg, "/pay TEN"), configuration);
  await handleUpdate(f.env, press(bob.tg, "buy:m:tier1:" + f.method), configuration);
  assert.match(f.texts(bob.tg).at(-1), /Amount: \$9\.00 \(discount TEN, was \$10\.00\)/);
  // Ended codes are refused; owners can switch codes off.
  f.db.prepare("UPDATE sub_discounts SET ends_at=? WHERE code='TEN'").run(NOW() - 1);
  assert.match((await f.request("/orders", { method: "POST", token: amy.token, body: { plan_id: "tier2", method_id: f.method, discount_code: "TEN" } })).body.error, /ended/);
  assert.equal((await f.request("/admin/subscription-discounts/SPRING20/disable", { method: "POST", token: f.ownerToken })).status, 200);
});

test("the owner can add a new plan; it starts hidden and off", async () => {
  const f = await setup();
  const r = await f.request("/admin/subscription-plans", { method: "POST", token: f.ownerToken, body: { name: "Weekend Pass" } });
  assert.equal(r.status, 201); assert.equal(r.body.plan.public, false); assert.equal(r.body.plan.active, false); assert.equal(r.body.plan.tier, 6);
  const edit = await f.request("/admin/subscription-plans/" + r.body.plan.id, { method: "PUT", token: f.ownerToken, body: { months: 1, price_cents: 500, public: true, active: true } });
  assert.equal(edit.status, 200);
  const plans = (await f.request("/orders", { token: f.customers[0].token })).body.plans.map((p) => p.name);
  assert.ok(plans.includes("Weekend Pass"), "it shows up for customers once switched on");
});

test("unpaid invoices get one nudge in their last 6 hours; the app gets the invoice and pending facts", async () => {
  const f = await setup(); const [amy] = f.customers;
  const o = (await f.request("/orders", { method: "POST", token: amy.token, body: { plan_id: "tier1", method_id: f.method } })).body.order;
  assert.equal(await sendInvoiceNudges(f.env), 0, "not yet");
  f.db.prepare("UPDATE sub_orders SET created_at=?, expires_at=? WHERE reference=?").run(NOW() - 40 * 3600, NOW() + 4 * 3600, o.reference);
  assert.equal(await sendInvoiceNudges(f.env), 1);
  assert.match(f.texts(amy.tg).at(-1), /expires in about 4 hours/);
  assert.equal(await sendInvoiceNudges(f.env), 0, "only once");
  let ent = (await f.request("/me/entitlements", { token: amy.token })).body.entitlements;
  assert.equal(ent.open_invoice.reference, o.reference); assert.equal(ent.pending_payment, false);
  await f.request(`/orders/${o.reference}/paid`, { method: "POST", token: amy.token, body: { txn_id: "CA-9999" } });
  ent = (await f.request("/me/entitlements", { token: amy.token })).body.entitlements;
  assert.equal(ent.pending_payment, true);
});

test("the owner's daily summary, /summary and /history", async () => {
  const f = await setup(); const [amy] = f.customers;
  const o = (await f.request("/orders", { method: "POST", token: amy.token, body: { plan_id: "tier2", method_id: f.method } })).body.order;
  await f.request(`/orders/${o.reference}/paid`, { method: "POST", token: amy.token, body: { txn_id: "CA-1111" } });
  f.env.DAILY_SUMMARY_HOUR_UTC = String(new Date().getUTCHours());
  assert.equal(await sendDailySummary(f.env), true);
  assert.match(f.texts("555").at(-1), /Payments waiting to be checked: 1 \(\/orders\)/);
  assert.equal(await sendDailySummary(f.env), false, "once a day");
  await handleUpdate(f.env, dm("555", "/summary"), configuration);
  assert.match(f.texts("555").at(-1), /Good morning!/);
  await handleUpdate(f.env, dm("555", "/history amy"), configuration);
  const h = f.texts("555").at(-1);
  assert.match(h, /History of amy/); assert.match(h, /Invoice made · CM-/); assert.match(h, /Joined \(free plan\)/); assert.match(h, /\$24\.00/, "the owner sees amounts");
  await handleUpdate(f.env, dm(amy.tg, "/history amy"), configuration);
  assert.match(f.texts(amy.tg).at(-1), /for Charming MediaLab admins/);
});

test("messages to groups of customers: right people, a few at a time, opt-out respected, stoppable", async () => {
  const f = await setup(); const [amy, bob, cat] = f.customers;
  f.db.prepare("UPDATE sub_accounts SET status='active',plan_id='tier1',paid_until=? WHERE user_id=?").run(NOW() + 3 * DAY, cat.id);
  const info = (await f.request("/admin/subscription-broadcasts", { token: f.ownerToken })).body;
  assert.equal(info.counts.free, 2); assert.equal(info.counts.ending7, 1); assert.equal(info.counts.everyone, 3);
  await handleUpdate(f.env, dm(bob.tg, "/stopoffers"), configuration);
  assert.match(f.texts(bob.tg).at(-1), /won't get offers/);
  const sentReq = await f.request("/admin/subscription-broadcasts", { method: "POST", token: f.ownerToken, body: { segment: "free", text: "20% off this week with code SPRING20!", button: "plans" } });
  assert.equal(sentReq.status, 201); assert.equal(sentReq.body.total, 1, "bob opted out");
  assert.equal(await processBroadcasts(f.env), 1);
  const msg = f.sent.filter((s) => String(s.body.chat_id) === amy.tg && /SPRING20/.test(s.body.text || "")).at(-1);
  assert.match(msg.body.text, /\/stopoffers/); assert.equal(msg.body.reply_markup.inline_keyboard[0][0].callback_data, "buy:start");
  const list = (await f.request("/admin/subscription-broadcasts", { token: f.ownerToken })).body.broadcasts;
  assert.equal(list[0].sent, 1); assert.equal(list[0].status, "done");
  const second = await f.request("/admin/subscription-broadcasts", { method: "POST", token: f.ownerToken, body: { segment: "everyone", text: "Big news coming soon", button: "none" } });
  assert.equal((await f.request(`/admin/subscription-broadcasts/${second.body.id}/cancel`, { method: "POST", token: f.ownerToken })).status, 200);
  assert.equal(await processBroadcasts(f.env), 0, "a stopped message sends nothing more");
  await f.request("/admin/subscription-broadcasts", { method: "POST", token: f.ownerToken, body: { segment: "everyone", text: "Third message", button: "none" } });
  assert.equal((await f.request("/admin/subscription-broadcasts", { method: "POST", token: f.ownerToken, body: { segment: "everyone", text: "Fourth message", button: "none" } })).status, 429, "at most 3 an hour");
  const staff = await f.staff("checker", { can_approve_payments: 1 });
  assert.equal((await f.request("/admin/subscription-broadcasts", { token: staff.token })).status, 403, "owner only");
  await handleUpdate(f.env, dm(bob.tg, "/startoffers"), configuration);
  assert.equal((await f.request("/admin/subscription-broadcasts", { token: f.ownerToken })).body.opted_out, 0);
});

test("one-time codes work once; a code works once per account; approval never pays a code twice", async () => {
  const f = await setup(); const [amy, bob] = f.customers;
  const batch = await f.request("/admin/subscription-discounts", { method: "POST", token: f.ownerToken, body: { one_time: true, count: 3, percent: 50, days: 30, prefix: "vip" } });
  assert.equal(batch.status, 201); assert.equal(batch.body.codes.length, 3); assert.ok(batch.body.codes.every((c) => /^VIP-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(c)));
  assert.equal(new Set(batch.body.codes).size, 3, "all different");
  const code = batch.body.codes[0];
  const first = (await f.request("/orders", { method: "POST", token: amy.token, body: { plan_id: "tier1", method_id: f.method, discount_code: code } })).body.order;
  assert.equal(first.amount_cents, 500);
  const taken = await f.request("/orders", { method: "POST", token: bob.token, body: { plan_id: "tier1", method_id: f.method, discount_code: code } });
  assert.equal(taken.status, 400); assert.match(taken.body.error, /used up/, "an unpaid invoice already holds the one use");
  await f.request(`/orders/${first.reference}/paid`, { method: "POST", token: amy.token, body: { txn_id: "CA-5555" } });
  await f.request(`/admin/orders/${first.reference}/approve`, { method: "POST", token: f.ownerToken, body: { confirmed: true } });
  // A shared code without a limit still works only once per account.
  await f.request("/admin/subscription-discounts", { method: "POST", token: f.ownerToken, body: { code: "SHARED", percent: 10, days: 10 } });
  const a1 = (await f.request("/orders", { method: "POST", token: amy.token, body: { plan_id: "tier2", method_id: f.method, discount_code: "SHARED" } })).body.order;
  await f.request(`/orders/${a1.reference}/paid`, { method: "POST", token: amy.token, body: { txn_id: "CA-6666" } });
  const again = await f.request("/orders", { method: "POST", token: amy.token, body: { plan_id: "tier3", method_id: f.method, discount_code: "SHARED" } });
  assert.equal(again.status, 400); assert.match(again.body.error, /already used this discount code/);
  // Even if a second invoice slipped through, approval refuses to pay the code out twice.
  f.db.prepare("UPDATE sub_orders SET status='approved' WHERE reference=?").run(a1.reference);
  const sneaky = (await f.request("/orders", { method: "POST", token: amy.token, body: { plan_id: "tier1", method_id: f.method } })).body.order;
  f.db.prepare("UPDATE sub_orders SET discount_code='SHARED', status='submitted' WHERE reference=?").run(sneaky.reference);
  const refused = await f.request(`/admin/orders/${sneaky.reference}/approve`, { method: "POST", token: f.ownerToken, body: { confirmed: true } });
  assert.equal(refused.status, 409); assert.match(refused.body.error, /already used discount SHARED/);
});
