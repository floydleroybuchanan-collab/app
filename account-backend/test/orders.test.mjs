import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, OWNER, PASSWORD, NOW, DAY } from "./fixture.mjs";
import { accountCode, addProof, findReference, sweepOrders } from "../orders.js";

function setup(extra = {}) {
  const f = fixture(), sent = [], mails = [];
  Object.assign(f.env, { SUBSCRIPTIONS: "on", OPEN_SIGNUP: "on", LINE_SECRET_KEY: randomBytes(32).toString("base64"), TELEGRAM_BOT_TOKEN: "fake",
    PROOF_EMAIL_TO: "owner@example.test", PROOF_EMAIL_FROM: "alerts@example.test", PROOF_MAIL_SEND: async (m) => { mails.push(m); }, ...extra });
  f.env.TELEGRAM_FETCH = async (url, opt) => {
    if (url.includes("/file/bot")) return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
    const method = url.split("/").pop(), body = JSON.parse(opt.body);
    sent.push({ method, body });
    const result = method === "getFile" ? { file_path: "photos/file_1.png", file_size: 4 } : { message_id: sent.length };
    return Response.json({ ok: true, result });
  };
  // The owner has a private chat with Mr. Charm and is linked to their account.
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('555','Owner','owner','member',?,?,1)").run(NOW(), OWNER);
  return { ...f, sent, mails };
}
async function customer(f, name = "buyer") {
  const r = await f.request("/auth/signup", { method: "POST", body: { username: name, email: name + "@example.test", password: PASSWORD } });
  assert.equal(r.status, 201);
  return { token: r.body.token, id: r.body.user.id };
}
async function method(f, body = { name: "Skrill", kind: "wallet", details: "pay@example.test", instructions: "Put the reference in the note." }) {
  const r = await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body });
  assert.equal(r.status, 201);
  return r.body.id;
}

test("with the switch off there are no invoices", async () => {
  const f = fixture(); f.user("viewer");
  assert.equal((await f.request("/orders", { token: f.token("viewer") })).status, 404);
  assert.equal((await f.request("/orders", { method: "POST", token: f.token("viewer"), body: {} })).status, 404);
});

test("an invoice carries the customer's own code, repeats for the same choice, and alerts staff when paid", async () => {
  const f = setup(); const skrill = await method(f); const c = await customer(f);
  const start = await f.request("/orders", { token: c.token });
  assert.equal(start.status, 200);
  assert.equal(start.body.methods[0].name, "Skrill"); assert.ok(start.body.plans.every((p) => p.id !== "free"));
  assert.equal(start.body.account_code, await accountCode(c.id));
  const ent = (await f.request("/me/entitlements", { token: c.token })).body.entitlements;
  assert.deepEqual(ent.payment_methods, ["Skrill"]);

  const made = await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier3", method_id: skrill } });
  assert.equal(made.status, 201);
  const o = made.body.order;
  assert.match(o.reference, new RegExp("^CM-" + start.body.account_code + "-[A-Z0-9]{6}$"));
  assert.equal(o.amount_cents, 5600); assert.equal(o.months, 9); assert.equal(o.status, "open");
  assert.ok(o.expires_at - NOW() > 47 * 3600);
  const again = await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier3", method_id: skrill } });
  assert.equal(again.body.order.reference, o.reference, "same plan and method gives the same invoice");
  const other = await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: skrill } });
  assert.notEqual(other.body.order.reference, o.reference);
  assert.equal(other.body.order.reference.slice(0, 7), o.reference.slice(0, 7), "the account code is the same on every invoice");
  assert.equal(findReference("paid for cm " + o.reference.slice(3).replace("-", " ").toLowerCase()), o.reference);

  assert.equal((await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "free", method_id: skrill } })).status, 400);
  assert.equal((await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: "nope" } })).status, 400);
  assert.equal((await f.request("/orders/" + o.reference + "/paid", { method: "POST", token: c.token, body: { txn_id: "x" } })).status, 400);

  f.sent.length = 0;
  const paid = await f.request("/orders/" + o.reference + "/paid", { method: "POST", token: c.token, body: { txn_id: "7F3K-29QX" } });
  assert.equal(paid.status, 200); assert.equal(paid.body.order.status, "submitted");
  const alert = f.sent.find((s) => s.method === "sendMessage" && s.body.chat_id === "555");
  assert.ok(alert, "the owner is alerted on Telegram");
  assert.match(alert.body.text, /needs verifying/); assert.match(alert.body.text, /really arrived/); assert.match(alert.body.text, new RegExp(o.reference));
  assert.equal(alert.body.reply_markup.inline_keyboard[0][0].callback_data, "pay:ok:" + o.reference);
  assert.equal(f.mails.length, 1); assert.equal(f.mails[0].to, "owner@example.test"); assert.match(f.mails[0].raw, /7F3K-29QX/);

  // Someone else's invoice is invisible; an open invoice can be canceled, a submitted one cannot.
  const stranger = await customer(f, "stranger");
  assert.equal((await f.request("/orders/" + o.reference + "/paid", { method: "POST", token: stranger.token, body: { txn_id: "ABCD1234" } })).status, 404);
  assert.equal((await f.request("/orders/" + o.reference + "/cancel", { method: "POST", token: c.token })).status, 409);
  const canceled = await f.request("/orders/" + other.body.order.reference + "/cancel", { method: "POST", token: c.token });
  assert.equal(canceled.body.order.status, "canceled");
});

test("approval needs the funds confirmation, adds the plan's time once, and tells the customer", async () => {
  const f = setup(); const skrill = await method(f); const c = await customer(f);
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('777','Buyer','buyer','member',?,?,1)").run(NOW(), c.id);
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: skrill } })).body.order;
  await f.request("/orders/" + o.reference + "/paid", { method: "POST", token: c.token, body: { txn_id: "TXN-0001" } });

  const listed = await f.request("/admin/orders", { token: f.ownerToken });
  assert.equal(listed.status, 200); assert.equal(listed.body.orders[0].reference, o.reference); assert.equal(listed.body.orders[0].username, "buyer");
  assert.equal(listed.body.alerts.email, true);
  const details = await f.request("/admin/orders/" + o.reference, { token: f.ownerToken });
  assert.equal(details.status, 200); assert.ok(details.body.warnings.some((w) => w.code === "new_account"));

  const unconfirmed = await f.request("/admin/orders/" + o.reference + "/approve", { method: "POST", token: f.ownerToken, body: {} });
  assert.equal(unconfirmed.status, 400); assert.equal(unconfirmed.body.code, "confirm_funds");
  f.sent.length = 0;
  const approved = await f.request("/admin/orders/" + o.reference + "/approve", { method: "POST", token: f.ownerToken, body: { confirmed: true, note: "Seen in Skrill" } });
  assert.equal(approved.status, 200); assert.equal(approved.body.order.status, "approved");
  const ent = (await f.request("/me/entitlements", { token: c.token })).body.entitlements;
  assert.equal(ent.status, "active"); assert.equal(ent.plan.id, "tier1"); assert.ok(ent.features.includes("vod"));
  assert.ok(f.sent.some((s) => s.body.chat_id === "777" && /was confirmed/.test(s.body.text)), "the customer hears on Telegram");
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM sub_payments WHERE provider_ref=?").get(o.reference).n, 1);
  const twice = await f.request("/admin/orders/" + o.reference + "/approve", { method: "POST", token: f.ownerToken, body: { confirmed: true } });
  assert.equal(twice.status, 409);
  assert.equal(f.db.prepare("SELECT paid_until FROM sub_accounts WHERE user_id=?").get(c.id).paid_until, approved.body.paid_until, "time added once");
});

test("rejecting needs a reason; repeated transaction IDs are flagged; only permitted admins check payments", async () => {
  const f = setup(); const skrill = await method(f);
  const a = await customer(f, "alpha"), b = await customer(f, "bravo");
  const oa = (await f.request("/orders", { method: "POST", token: a.token, body: { plan_id: "tier1", method_id: skrill } })).body.order;
  const ob = (await f.request("/orders", { method: "POST", token: b.token, body: { plan_id: "tier1", method_id: skrill } })).body.order;
  await f.request("/orders/" + oa.reference + "/paid", { method: "POST", token: a.token, body: { txn_id: "SAME-1234" } });
  await f.request("/orders/" + ob.reference + "/paid", { method: "POST", token: b.token, body: { txn_id: "same 1234" } });
  const warn = await f.request("/admin/orders/" + ob.reference, { token: f.ownerToken });
  assert.ok(warn.body.warnings.some((w) => w.code === "duplicate_txn" && w.text.includes(oa.reference)));
  assert.equal((await f.request("/admin/orders", { token: f.ownerToken })).body.orders.every((o) => o.duplicate_txn), true);

  const plain = await f.staff("plainstaff");
  assert.equal((await f.request("/admin/orders", { token: plain.token })).status, 403);
  const checker = await f.staff("checker", { can_approve_payments: 1 });
  assert.equal((await f.request("/admin/orders", { token: checker.token })).status, 200);
  assert.equal((await f.request("/admin/payment-methods", { method: "POST", token: checker.token, body: { name: "Mine" } })).status, 403);
  assert.equal((await f.request("/admin/orders/" + ob.reference + "/reject", { method: "POST", token: checker.token, body: { reason: "" } })).status, 400);
  const rejected = await f.request("/admin/orders/" + ob.reference + "/reject", { method: "POST", token: checker.token, body: { reason: "No payment arrived." } });
  assert.equal(rejected.status, 200); assert.equal(rejected.body.order.status, "rejected");
  const mine = (await f.request("/orders", { token: b.token })).body.orders[0];
  assert.equal(mine.status, "rejected"); assert.equal(mine.decision_note, "No payment arrived.");
  assert.equal((await f.request("/me/entitlements", { token: b.token })).body.entitlements.status, "free");
});

test("screenshots attach by reference, are shown to admins through the service, then expire", async () => {
  const f = setup(); const skrill = await method(f); const c = await customer(f);
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier2", method_id: skrill } })).body.order;
  f.sent.length = 0;
  const added = await addProof(f.env, o.reference.toLowerCase(), { telegram_id: "999", file_id: "FILE-1", caption: "paid " + o.reference, txn_id: "TX-77" });
  assert.equal(added.order.status, "submitted"); assert.equal(added.order.txn_id, "TX-77");
  const photo = f.sent.find((s) => s.method === "sendPhoto");
  assert.equal(photo.body.photo, "FILE-1"); assert.equal(photo.body.chat_id, "555"); assert.match(photo.body.caption, /proof posted/);
  assert.equal((await addProof(f.env, "CM-AAAA-BBBBBB", { file_id: "x" })).error, "not_found");

  const details = (await f.request("/admin/orders/" + o.reference, { token: f.ownerToken })).body;
  assert.equal(details.proofs.length, 1); assert.equal(details.proofs[0].has_image, true);
  const image = await (await import("../worker.js")).default.fetch(new Request("https://test.example/admin/orders/" + o.reference + "/proofs/" + details.proofs[0].id + "/image",
    { headers: { Authorization: "Bearer " + f.ownerToken } }), f.env);
  assert.equal(image.status, 200); assert.equal(image.headers.get("Content-Type"), "image/png"); assert.equal(image.headers.get("Cache-Control"), "private, no-store");
  assert.equal((await f.request("/admin/orders/" + o.reference + "/proofs/" + details.proofs[0].id + "/image")).status, 401);

  await f.request("/admin/orders/" + o.reference + "/reject", { method: "POST", token: f.ownerToken, body: { reason: "Fake screenshot." } });
  f.db.prepare("UPDATE sub_orders SET decided_at=? WHERE reference=?").run(NOW() - 31 * DAY, o.reference);
  await sweepOrders(f.env);
  assert.equal(f.db.prepare("SELECT file_id FROM sub_order_proofs").get().file_id, null, "screenshots are forgotten 30 days after a decision");

  const late = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: skrill } })).body.order;
  f.db.prepare("UPDATE sub_orders SET expires_at=? WHERE reference=?").run(NOW() - 1, late.reference);
  assert.equal(await sweepOrders(f.env), 1);
  assert.equal((await addProof(f.env, late.reference, { file_id: "y" })).error, "closed");
});

test("payment methods are owner-managed and inactive ones cannot be used", async () => {
  const f = setup(); const id = await method(f);
  assert.equal((await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "" } })).status, 400);
  assert.equal((await f.request("/admin/payment-methods/" + id, { method: "PUT", token: f.ownerToken, body: { active: false } })).status, 200);
  const c = await customer(f);
  assert.equal((await f.request("/orders", { token: c.token })).body.methods.length, 0);
  assert.equal((await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: id } })).status, 400);
  const list = await f.request("/admin/payment-methods", { token: f.ownerToken });
  assert.equal(list.body.methods[0].active, false);
});
