import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, OWNER, PASSWORD, NOW } from "./fixture.mjs";
import { handleUpdate } from "../bot-telegram.js";
import { txnFrom } from "../bot-payments.js";

const configuration = { enabled: true, group_id: "-100123456789", bot_username: "TestBot", auto_tokens: false, token_days: 90, connections: 2, invite_days: 7, accounts_enabled: true, downloads_enabled: true, reminder_enabled: false, reminder_hours: 6 };
let update = 1;
const dm = (from, extra) => ({ update_id: update++, message: { message_id: update, chat: { id: Number(from), type: "private" }, from: { id: Number(from), first_name: "T" + from }, ...extra } });
const press = (from, data, chat = { id: Number(from), type: "private" }) => ({ update_id: update++, callback_query: { id: "cb" + update, data, from: { id: Number(from), first_name: "T" + from }, message: { message_id: 9, chat } } });

async function setup(extra = {}) {
  const f = fixture(), sent = [];
  f.db.prepare("UPDATE bot_settings SET json=json_set(json,'$.enabled',json('true'),'$.bot_username','MrCharmBot') WHERE id=1").run(); // Mr. Charm switched on
  Object.assign(f.env, { SUBSCRIPTIONS: "on", OPEN_SIGNUP: "on", LINE_SECRET_KEY: randomBytes(32).toString("base64"), TELEGRAM_BOT_TOKEN: "fake", ...extra });
  f.env.TELEGRAM_FETCH = async (url, opt) => {
    const method = url.split("/").pop(), body = JSON.parse(opt.body);
    sent.push({ method, body });
    let result = { message_id: sent.length };
    if (method === "getChatMember") result = { status: "member", user: { id: body.user_id, first_name: "T" } };
    if (method === "getChatAdministrators") result = [];
    return Response.json({ ok: true, result });
  };
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('555','Owner','owner','member',?,?,1)").run(NOW(), OWNER);
  const m = await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Revolut", kind: "bank", details: "@charming" } });
  const c = await f.request("/auth/signup", { method: "POST", body: { username: "buyer", email: "buyer@example.test", password: PASSWORD } });
  const order = (await f.request("/orders", { method: "POST", token: c.body.token, body: { plan_id: "tier2", method_id: m.body.id } })).body.order;
  const texts = (chat) => sent.filter((s) => String(s.body.chat_id) === String(chat) && ["sendMessage", "sendPhoto"].includes(s.method)).map((s) => s.body.text || s.body.caption);
  return { ...f, sent, order, customer: c.body, texts };
}

test("transaction IDs are found next to a reference", () => {
  assert.equal(txnFrom("CM-ABCD-EFGH23 txn: 7F3K29QX", "CM-ABCD-EFGH23"), "7F3K29QX");
  assert.equal(txnFrom("paid cm abcd efgh23 ID 123456", "CM-ABCD-EFGH23"), "123456");
  assert.equal(txnFrom("CM-ABCD-EFGH23 A1B2C3D4", "CM-ABCD-EFGH23"), "A1B2C3D4");
  assert.equal(txnFrom("CM-ABCD-EFGH23 thanks", "CM-ABCD-EFGH23"), null);
});

test("a screenshot with the reference reaches the admins; the invoice link works without a caption", async () => {
  const f = await setup();
  await handleUpdate(f.env, dm("4242", { photo: [{ file_id: "small" }, { file_id: "BIG-1" }], caption: "Paid " + f.order.reference + " txn 88AA77BB" }), configuration);
  assert.match(f.texts("4242").at(-1), /Got it/);
  const alert = f.sent.find((s) => s.method === "sendPhoto" && s.body.chat_id === "555");
  assert.equal(alert.body.photo, "BIG-1"); assert.match(alert.body.caption, /needs verifying/);
  assert.equal(f.db.prepare("SELECT txn_id,status FROM sub_orders").get().txn_id, "88AA77BB");

  // Opening the QR link, then sending a photo with no caption.
  await handleUpdate(f.env, dm("5151", { text: "/start " + f.order.reference }), configuration);
  assert.match(f.texts("5151").at(-1), /send the screenshot/);
  await handleUpdate(f.env, dm("5151", { photo: [{ file_id: "BIG-2" }] }), configuration);
  assert.match(f.texts("5151").at(-1), /Got it/);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM sub_order_proofs").get().n, 2);

  // No reference anywhere: Mr. Charm asks for it instead of guessing.
  await handleUpdate(f.env, dm("6161", { photo: [{ file_id: "BIG-3" }] }), configuration);
  assert.match(f.texts("6161").at(-1), /Which invoice/);
});

test("approving from Telegram asks about the money first and only works for permitted admins", async () => {
  const f = await setup();
  await handleUpdate(f.env, dm("4242", { text: f.order.reference + " txn 99XX88YY" }), configuration);
  assert.equal(f.db.prepare("SELECT status FROM sub_orders").get().status, "submitted");

  await handleUpdate(f.env, press("4242", "pay:yes:" + f.order.reference), configuration);
  assert.match(f.texts("4242").at(-1), /Only the owner/);
  assert.equal(f.db.prepare("SELECT status FROM sub_orders").get().status, "submitted");

  await handleUpdate(f.env, press("555", "pay:ok:" + f.order.reference), configuration);
  const ask = f.sent.filter((s) => s.body.chat_id === "555" && s.method === "sendMessage").at(-1);
  assert.match(ask.body.text, /Did the money arrive/);
  assert.equal(ask.body.reply_markup.inline_keyboard[0][0].callback_data, "pay:yes:" + f.order.reference);
  await handleUpdate(f.env, press("555", "pay:yes:" + f.order.reference), configuration);
  assert.match(f.texts("555").at(-1), /approved by owner/);
  assert.equal(f.db.prepare("SELECT status FROM sub_accounts WHERE user_id=?").get(f.customer.user.id).status, "active");
  assert.ok(f.texts("4242").some((t) => /was confirmed/.test(t)), "the customer who sent proof hears back");
});

test("admin commands: /orders, /reject with a typed reason, /grant; customers get /plans", async () => {
  const f = await setup();
  await handleUpdate(f.env, dm("4242", { text: f.order.reference + " txn 12345678" }), configuration);
  await handleUpdate(f.env, dm("555", { text: "/orders" }), configuration);
  assert.match(f.texts("555").at(-1), new RegExp("waiting to be checked[\\s\\S]*" + f.order.reference));
  await handleUpdate(f.env, press("555", "pay:no:" + f.order.reference), configuration);
  assert.match(f.texts("555").at(-1), /Type the reason/);
  await handleUpdate(f.env, dm("555", { text: "Nothing arrived in Revolut" }), configuration);
  assert.match(f.texts("555").at(-1), /rejected/);
  assert.equal(f.db.prepare("SELECT decision_note FROM sub_orders").get().decision_note, "Nothing arrived in Revolut");
  assert.ok(f.texts("4242").some((t) => /could not be confirmed/.test(t)));

  await handleUpdate(f.env, dm("555", { text: "/grant buyer 1" }), configuration);
  assert.match(f.texts("555").at(-1), /buyer now has Just Friends/);
  await handleUpdate(f.env, dm("4242", { text: "/grant buyer 5" }), configuration);
  assert.equal(f.db.prepare("SELECT plan_id FROM sub_accounts WHERE user_id=?").get(f.customer.user.id).plan_id, "tier1", "customers cannot grant");
  await handleUpdate(f.env, dm("4242", { text: "/plans" }), configuration);
  assert.match(f.texts("4242").at(-1), /Pay for a plan/);
});

test("with paid plans off Mr. Charm behaves as before", async () => {
  const f = await setup({ SUBSCRIPTIONS: "off" });
  await handleUpdate(f.env, dm("4242", { photo: [{ file_id: "BIG-1" }], caption: "x" }), configuration);
  assert.match(f.texts("4242").at(-1), /what I can help you with/);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM sub_order_proofs").get().n, 0);
});

test("My Account in Mr. Charm shows the plan and its end date when paid plans are on", async () => {
  const f = await setup();
  f.db.prepare("UPDATE bot_members SET account_id=? WHERE telegram_id='4242'").run(f.customer.user.id);
  f.db.prepare("INSERT OR IGNORE INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('4242','B','b','member',?,?,1)").run(NOW(), f.customer.user.id);
  f.db.prepare("UPDATE sub_accounts SET status='active',plan_id='tier3',paid_until=? WHERE user_id=?").run(NOW() + 30 * 86400, f.customer.user.id);
  await handleUpdate(f.env, dm("4242", { text: "/account" }), configuration);
  const text = f.texts("4242").at(-1);
  assert.match(text, /Plan: Fourplay/); assert.match(text, /Plan ends: .*\(30 days left\)/); assert.match(text, /use \/pay/);
  assert.doesNotMatch(text, /Unlimited/);
});

test("admins linked only through the panel's Telegram contact get alerts and can approve", async () => {
  const f = await setup();
  f.db.prepare("DELETE FROM bot_members WHERE telegram_id='555'").run();
  f.db.prepare("INSERT INTO account_telegram_contacts(user_id,username,telegram_id,updated_at) VALUES(?,?,?,?)").run(OWNER, "ownerhandle", "9001", NOW());
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,dm_started) VALUES('9001','Owner','ownerhandle','member',?,1)").run(NOW());
  await handleUpdate(f.env, dm("4242", { text: f.order.reference + " txn 55AA66BB" }), configuration);
  assert.ok(f.texts("9001").some((t) => /needs verifying/.test(t) && /\$24\.00/.test(t)), "the owner gets the alert with the amount");
  await handleUpdate(f.env, press("9001", "pay:yes:" + f.order.reference), configuration);
  assert.match(f.texts("9001").at(-1), /approved by owner/);
});
