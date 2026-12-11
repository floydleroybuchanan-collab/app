// Personal data is encrypted in the database and readable only through the service.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, OWNER, PASSWORD, NOW } from "./fixture.mjs";
import { encryptExisting, seal, unseal, blind } from "../pii.js";
import { handleUpdate } from "../bot-telegram.js";

function setup() {
  const f = fixture(), sent = [];
  Object.assign(f.env, { SUBSCRIPTIONS: "on", LINE_SECRET_KEY: randomBytes(32).toString("base64"), PII_KEY: randomBytes(32).toString("base64"), TELEGRAM_BOT_TOKEN: "fake" });
  f.env.TELEGRAM_FETCH = async (url, opt) => { sent.push({ method: url.split("/").pop(), body: JSON.parse(opt.body) }); return Response.json({ ok: true, result: { message_id: sent.length } }); };
  f.db.prepare("UPDATE bot_settings SET json=json_set(json,'$.enabled',json('true'),'$.bot_username','MrCharmBot') WHERE id=1").run();
  return { ...f, sent };
}
const stored = (f, sql, ...a) => f.db.prepare(sql).get(...a);

test("emails are encrypted at rest, yet sign-in, uniqueness, search and display all work", async () => {
  const f = setup();
  const code = (await f.invite(f.ownerToken, { account_duration_days: 30 })).body.invite.invite_code;
  const reg = await f.request("/auth/register", { method: "POST", body: { invite_code: code, username: "privy", email: "Privy@Example.test", password: PASSWORD } });
  assert.equal(reg.status, 201); assert.equal(reg.body.user.email, "privy@example.test", "the customer sees their own email");
  const row = stored(f, "SELECT email,email_hash FROM users WHERE username='privy'");
  assert.match(row.email, /^enc1:/); assert.doesNotMatch(row.email, /privy/); assert.match(row.email_hash, /^[0-9a-f]{64}$/);
  // Sign in by email.
  const login = await f.request("/auth/login", { method: "POST", body: { login: "PRIVY@example.test", password: PASSWORD } });
  assert.equal(login.status, 200); assert.equal(login.body.user.email, "privy@example.test");
  // The same email can't be used twice.
  const code2 = (await f.invite(f.ownerToken, { account_duration_days: 30 })).body.invite.invite_code;
  const dup = await f.request("/auth/register", { method: "POST", body: { invite_code: code2, username: "copycat", email: "privy@example.test", password: PASSWORD } });
  assert.equal(dup.status, 409);
  // The panel shows it readable and finds it by the full address.
  const list = (await f.request("/admin/users?search=privy@example.test", { token: f.ownerToken })).body.users;
  assert.equal(list.length, 1); assert.equal(list[0].email, "privy@example.test");
  const one = (await f.request("/admin/users/" + list[0].id, { token: f.ownerToken })).body.user;
  assert.equal(one.email, "privy@example.test");
  assert.equal((await f.request("/me", { token: login.body.token })).body.user.email, "privy@example.test");
  const recent = (await f.request("/admin/subscription-recent?days=60", { token: f.ownerToken })).body.accounts;
  assert.equal(recent.find((a) => a.username === "privy").email, "privy@example.test");
});

test("transaction IDs, notes, captions and reasons are encrypted; owner, admins, bot and invoices see them readable", async () => {
  const f = setup();
  const m = (await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Cash App", details: "$x" } })).body.id;
  f.db.prepare("INSERT INTO account_telegram_contacts(user_id,username,telegram_id,updated_at) VALUES(?,?,?,?)").run(OWNER, "CharmOwner", "555", NOW());
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,dm_started) VALUES('555','O','CharmOwner','member',?,1)").run(NOW());
  const code = (await f.invite(f.ownerToken, { account_duration_days: 30 })).body.invite.invite_code;
  const c = (await f.request("/auth/register", { method: "POST", body: { invite_code: code, username: "payer", email: "payer@example.test", password: PASSWORD } })).body;
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: m } })).body.order;
  const paid = await f.request(`/orders/${o.reference}/paid`, { method: "POST", token: c.token, body: { txn_id: "CASH-998877", note: "sent from my mom's account" } });
  assert.equal(paid.body.order.txn_id, "CASH-998877", "the customer sees it");
  const row = stored(f, "SELECT txn_id,txn_key,customer_note FROM sub_orders WHERE reference=?", o.reference);
  assert.match(row.txn_id, /^enc1:/); assert.match(row.customer_note, /^enc1:/); assert.doesNotMatch(row.txn_key, /cash/, "the fingerprint is keyed");
  // Admins (and the owner) see it readable in the panel and can search by it.
  const staff = await f.staff("checker", { can_approve_payments: 1 });
  const seen = (await f.request("/admin/orders?status=all&q=cash-998877", { token: staff.token })).body.orders;
  assert.equal(seen.length, 1); assert.equal(seen[0].txn_id, "CASH-998877"); assert.equal(seen[0].customer_note, "sent from my mom's account");
  assert.equal(seen[0].amount_cents, undefined, "money stays owner-only");
  assert.equal((await f.request(`/admin/orders/${o.reference}`, { token: f.ownerToken })).body.order.amount_cents, 1000);
  // Mr. Charm's alert to the owner is readable.
  assert.ok(f.sent.some((s) => /CASH-998877/.test(s.body.text || s.body.caption || "")), "alerts are readable");
  // Rejection reason: encrypted at rest, readable to the customer and in history.
  await f.request(`/admin/orders/${o.reference}/reject`, { method: "POST", token: f.ownerToken, body: { reason: "Nothing arrived yet" } });
  assert.match(stored(f, "SELECT decision_note FROM sub_orders WHERE reference=?", o.reference).decision_note, /^enc1:/);
  assert.doesNotMatch(stored(f, "SELECT details FROM sub_events WHERE action='order_rejected'").details, /Nothing arrived/);
  assert.equal((await f.request("/me/entitlements", { token: c.token })).body.entitlements.latest_payment.note, "Nothing arrived yet");
  const txt = await (await (await import("../worker.js")).default.fetch(new Request("https://t.example" + o.download_path + ".txt"), f.env)).text();
  assert.match(txt, /CASH-998877/); assert.match(txt, /Nothing arrived yet/);
  // A screenshot caption is encrypted too.
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('777','P','p','member',?,?,1)").run(NOW(), c.user.id);
  const o2 = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier2", method_id: m } })).body.order;
  await handleUpdate(f.env, { update_id: 5, message: { message_id: 5, chat: { id: 777, type: "private" }, from: { id: 777, first_name: "P" }, photo: [{ file_id: "F" }], caption: o2.reference + " paid via cashapp" } },
    { enabled: true, group_id: "-100", bot_username: "MrCharmBot", accounts_enabled: true });
  assert.match(stored(f, "SELECT caption FROM sub_order_proofs ORDER BY id DESC LIMIT 1").caption, /^enc1:/);
  assert.equal((await f.request(`/admin/orders/${o2.reference}`, { token: f.ownerToken })).body.proofs.at(-1).caption, o2.reference + " paid via cashapp");
});

test("data written before encryption is converted in the background, and nothing breaks without the key", async () => {
  const f = setup();
  const key = f.env.PII_KEY; delete f.env.PII_KEY;
  f.user("oldie");
  assert.equal(stored(f, "SELECT email FROM users WHERE username='oldie'").email, "oldie@example.test", "no key: stored as before");
  f.env.PII_KEY = key;
  assert.ok(await encryptExisting(f.env) > 0);
  const row = stored(f, "SELECT email,email_hash FROM users WHERE username='oldie'");
  assert.match(row.email, /^enc1:/); assert.equal(row.email_hash, await blind(f.env, "oldie@example.test"));
  assert.equal(await encryptExisting(f.env), 0, "nothing left to convert");
  assert.equal((await f.request("/auth/login", { method: "POST", body: { login: "oldie@example.test", password: PASSWORD } })).status, 200);
  assert.equal(await unseal(f.env, await seal(f.env, "round trip")), "round trip");
  assert.notEqual(await seal(f.env, "same"), await seal(f.env, "same"), "a new random IV each time");
  delete f.env.PII_KEY;
  assert.equal(await unseal(f.env, row.email), "[encrypted]", "without the key nothing is revealed");
});
