import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, OWNER, PASSWORD, NOW, DAY } from "./fixture.mjs";
import { handleUpdate } from "../bot-telegram.js";
import { publishCommands, privateCommandName } from "../bot-payments.js";
import { sendRenewalReminders } from "../reminders.js";
import { q } from "../bot-store.js";

const configuration = { enabled: true, group_id: "-100123456789", bot_username: "MrCharmBot", auto_tokens: false, token_days: 90, connections: 2, invite_days: 7, accounts_enabled: true, downloads_enabled: true, reminder_enabled: false, reminder_hours: 6 };
let n = 1;
const dm = (from, extra) => ({ update_id: n++, message: { message_id: n, chat: { id: Number(from), type: "private" }, from: { id: Number(from), first_name: "T" + from }, ...extra } });
const group = (from, text) => ({ update_id: n++, message: { message_id: n, chat: { id: -100123456789, type: "supergroup" }, from: { id: Number(from), first_name: "T" + from }, text } });
const press = (from, data, chat = { id: Number(from), type: "private" }) => ({ update_id: n++, callback_query: { id: "cb" + n, data, from: { id: Number(from), first_name: "T" + from }, message: { message_id: 9, chat } } });

async function setup() {
  const f = fixture(), sent = [];
  Object.assign(f.env, { SUBSCRIPTIONS: "on", LINE_SECRET_KEY: randomBytes(32).toString("base64"), TELEGRAM_BOT_TOKEN: "fake", ACCOUNT_API_URL: "https://api.example.test" });
  f.env.TELEGRAM_FETCH = async (url, opt) => {
    const method = url.split("/").pop(), body = JSON.parse(opt.body);
    sent.push({ method, body });
    let result = { message_id: sent.length };
    if (method === "getChatMember") result = { status: "member", user: { id: body.user_id, first_name: "T" } };
    if (method === "getChatAdministrators") result = [];
    return Response.json({ ok: true, result });
  };
  await q(f.env, "UPDATE bot_settings SET json=?1", JSON.stringify(configuration)).run();
  // The owner reaches Mr. Charm through the Telegram contact saved in the panel.
  f.db.prepare("INSERT INTO account_telegram_contacts(user_id,username,telegram_id,updated_at) VALUES(?,?,?,?)").run(OWNER, "CharmOwner", "555", NOW());
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,dm_started) VALUES('555','Owner','CharmOwner','member',?,1)").run(NOW());
  const m = (await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "Cash App", kind: "wallet", details: "$CharmingMedia", instructions: "Put your reference in the For note." } })).body.id;
  const code = (await f.invite(f.ownerToken, { account_duration_days: 30 })).body.invite.invite_code;
  const reg = await f.request("/auth/register", { method: "POST", body: { invite_code: code, username: "buyer", email: "buyer@example.test", password: PASSWORD } });
  const texts = (chat) => sent.filter((s) => String(s.body.chat_id) === String(chat) && ["sendMessage", "sendPhoto"].includes(s.method)).map((s) => s.body.text || s.body.caption);
  const last = (chat) => sent.filter((s) => String(s.body.chat_id) === String(chat) && s.method === "sendMessage").at(-1);
  const buttons = (msg) => (msg?.body.reply_markup?.inline_keyboard || []).flat();
  return { ...f, sent, method: m, customer: reg.body, texts, last, buttons };
}
async function link(f, telegramId) {
  const r = await f.request("/me/telegram-link", { method: "POST", token: f.customer.token });
  assert.equal(r.status, 200);
  const code = r.body.link.url.match(/start=link_([A-Z0-9]+)$/)[1];
  await handleUpdate(f.env, dm(telegramId, { text: "/start link_" + code }), configuration);
  return code;
}

test("the app links an account to Mr. Charm with a one-time link", async () => {
  const f = await setup();
  assert.equal((await f.request("/me/telegram-link", { token: f.customer.token })).body.link.linked, false);
  const r = await f.request("/me/telegram-link", { method: "POST", token: f.customer.token });
  assert.match(r.body.link.url, /^https:\/\/t\.me\/MrCharmBot\?start=link_[A-Z0-9]{12}$/);
  const code = r.body.link.url.split("link_")[1];
  await handleUpdate(f.env, dm("777", { text: "/start link_" + code }), configuration);
  assert.match(f.texts("777").at(-1), /Linked\. Your Telegram is now connected to the Charming MediaLab account buyer/);
  const status = (await f.request("/me/telegram-link", { token: f.customer.token })).body.link;
  assert.equal(status.linked, true);
  await handleUpdate(f.env, dm("888", { text: "/start link_" + code }), configuration);
  assert.match(f.texts("888").at(-1), /expired or was already used/, "a link works once");
  f.db.prepare("INSERT INTO bot_link_codes(code_hash,user_id,expires_at) VALUES('x',?,?)").run(f.customer.user.id, NOW() - 1);
  await handleUpdate(f.env, dm("888", { text: "/start link_AAAAAAAAAAAA" }), configuration);
  assert.match(f.texts("888").at(-1), /expired or was already used/);
});

test("a linked customer pays entirely in Mr. Charm: plan, way to pay, invoice, proof", async () => {
  const f = await setup(); await link(f, "777");
  await handleUpdate(f.env, dm("777", { text: "/plan" }), configuration);
  assert.match(f.texts("777").at(-1), /Your plan: Free plan \(Breadcrumbs\)/);
  await handleUpdate(f.env, press("777", "buy:start"), configuration);
  assert.ok(f.buttons(f.last("777")).some((b) => b.callback_data === "buy:p:tier3"));
  await handleUpdate(f.env, press("777", "buy:p:tier3"), configuration);
  assert.equal(f.buttons(f.last("777"))[0].callback_data, "buy:m:tier3:" + f.method);
  await handleUpdate(f.env, press("777", "buy:m:tier3:" + f.method), configuration);
  const inv = f.last("777");
  const ref = inv.body.text.match(/CM-[A-Z0-9]{4}-[A-Z0-9]{6}/)[0];
  assert.match(inv.body.text, /Amount: \$65\.00/); assert.match(inv.body.text, /Pay to: \$CharmingMedia/); assert.match(inv.body.text, /Put your reference in the For note/);
  const links = f.buttons(inv).map((b) => b.url || b.callback_data);
  assert.ok(links.some((l) => /^https:\/\/api\.example\.test\/invoice\/CM-.*\/[0-9a-f]{32}$/.test(l)), "download link");
  assert.ok(links.includes("https://wa.me/message/STCRVBTJ5BA6E1") && links.includes("https://t.me/CharmOwner"), "direct contact links");
  await handleUpdate(f.env, press("777", "inv:proof:" + ref), configuration);
  await handleUpdate(f.env, dm("777", { photo: [{ file_id: "SHOT" }] }), configuration);
  assert.match(f.texts("777").at(-1), /Got it/);
  assert.ok(f.sent.some((s) => s.method === "sendPhoto" && String(s.body.chat_id) === "555"), "the owner is alerted");
  await handleUpdate(f.env, dm("777", { text: "/myinvoices" }), configuration);
  assert.match(f.texts("777").at(-1), new RegExp(ref + ".*being checked"));

  // Approved: the customer gets a receipt button.
  await handleUpdate(f.env, press("555", "pay:yes:" + ref), configuration);
  const done = f.last("777");
  assert.match(done.body.text, /was confirmed/);
  assert.ok(f.buttons(done).some((b) => /Download receipt/.test(b.text) && /\/invoice\//.test(b.url)));
});

test("unlinked people are told how to link; customers cannot use admin commands; the group never shows account details", async () => {
  const f = await setup();
  await handleUpdate(f.env, dm("999", { text: "/pay" }), configuration);
  assert.match(f.texts("999").at(-1), /Link Mr\. Charm/);
  await handleUpdate(f.env, dm("999", { text: "/plans" }), configuration);
  assert.match(f.texts("999").at(-1), /Fourplay: \$65\.00 for 9 months/); assert.match(f.texts("999").at(-1), /Netflix & Chill.*\+1 Family & Friend invite/);
  await link(f, "777");
  await handleUpdate(f.env, dm("777", { text: "/money" }), configuration);
  assert.match(f.texts("777").at(-1), /for Charming MediaLab admins/);
  f.sent.length = 0;
  await handleUpdate(f.env, group("777", "/pay"), configuration);
  const reply = f.sent.find((s) => s.method === "sendMessage");
  assert.match(reply.body.text, /private chat/); assert.equal(reply.body.ephemeral_message_parameters?.receiver_user_id, 777, "only that person sees it");
  assert.equal(f.db.prepare("SELECT COUNT(*) AS c FROM sub_orders").get().c, 0, "nothing was made in the group");
  assert.equal(privateCommandName("/plans"), null); assert.equal(privateCommandName("/plan"), "plan"); assert.equal(privateCommandName("/approve@MrCharmBot CM-1"), "approve");
  await handleUpdate(f.env, group("777", "Mr. Charm help"), configuration);
  assert.ok(f.sent.some((s) => (s.body.reply_markup?.inline_keyboard || []).flat().some((b) => b.callback_data === "plan:me")), "help menu has My plan");
});

test("gift codes and Family & Friend invites in Mr. Charm", async () => {
  const f = await setup(); await link(f, "777");
  await handleUpdate(f.env, dm("555", { text: "/giftcode tier4" }), configuration);
  const gift = f.texts("555").at(-1).match(/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/)[0];
  await handleUpdate(f.env, dm("777", { text: "/redeem " + gift }), configuration);
  assert.match(f.texts("777").at(-1), /Code accepted\. You're on Netflix & Chill/);
  await handleUpdate(f.env, dm("777", { text: "/friends" }), configuration);
  assert.match(f.texts("777").at(-1), /Free invites ready: 1/); assert.match(f.texts("777").at(-1), /Extra invites you can buy this billing cycle: 1 of 1/); assert.match(f.texts("777").at(-1), /7 months of Netflix & Chill/);
  await handleUpdate(f.env, press("777", "ref:new"), configuration);
  assert.match(f.texts("777").at(-1), /FRIEND-[A-Z0-9]{5}-[A-Z0-9]{5}/);
});

test("admin and owner commands, and only the owner sees money", async () => {
  const f = await setup(); await link(f, "777");
  const staff = await f.staff("checker", { can_approve_payments: 1 });
  f.db.prepare("INSERT INTO account_telegram_contacts(user_id,username,telegram_id,updated_at) VALUES(?,?,?,?)").run(staff.id, "Checker", "666", NOW());
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,dm_started) VALUES('666','Checker','Checker','member',?,1)").run(NOW());
  await handleUpdate(f.env, dm("666", { text: "/adminhelp" }), configuration);
  assert.match(f.texts("666").at(-1), /\/lookup/); assert.doesNotMatch(f.texts("666").at(-1), /\/money/);
  await handleUpdate(f.env, dm("555", { text: "/adminhelp" }), configuration);
  assert.match(f.texts("555").at(-1), /Owner only[\s\S]*\/money/);
  await handleUpdate(f.env, dm("666", { text: "/money" }), configuration);
  assert.match(f.texts("666").at(-1), /Only the owner/);
  await handleUpdate(f.env, dm("666", { text: "/lookup buyer" }), configuration);
  assert.match(f.texts("666").at(-1), /buyer \(buyer@example\.test\)[\s\S]*Plan: free[\s\S]*Mr\. Charm: linked/);
  await handleUpdate(f.env, dm("555", { text: "/setplan buyer tier2 2027-06-30" }), configuration);
  assert.match(f.texts("555").at(-1), /buyer is on We're Talking Now until 2027-06-30/);
  f.db.prepare("UPDATE sub_accounts SET paid_until=? WHERE user_id=?").run(NOW() + 3 * DAY, f.customer.user.id);
  await handleUpdate(f.env, dm("666", { text: "/expiring" }), configuration);
  assert.match(f.texts("666").at(-1), /buyer · We're Talking Now/);
  await handleUpdate(f.env, dm("666", { text: "/stats" }), configuration);
  assert.match(f.texts("666").at(-1), /Paid: 1/);
  await handleUpdate(f.env, dm("555", { text: "/remind buyer" }), configuration);
  assert.match(f.texts("555").at(-1), /Reminder sent to buyer on Telegram/);
  const reminder = f.sent.filter((s) => String(s.body.chat_id) === "777" && /ends in/.test(s.body.text || "")).at(-1);
  assert.ok((reminder.body.reply_markup.inline_keyboard.flat()).some((b) => b.callback_data === "buy:renew"), "Renew button on reminders");
  await handleUpdate(f.env, dm("555", { text: "/methods" }), configuration);
  assert.match(f.texts("555").at(-1), /ON  · Cash App/); assert.match(f.texts("555").at(-1), /off · Bitcoin \(BTC\) \(no details yet\)/);
  await handleUpdate(f.env, dm("555", { text: "/unlimited buyer" }), configuration);
  assert.equal((await f.request("/me/entitlements", { token: f.customer.token })).body.entitlements.status, "legacy");
  await handleUpdate(f.env, dm("555", { text: "/endplan buyer" }), configuration);
  assert.equal((await f.request("/me/entitlements", { token: f.customer.token })).body.entitlements.status, "free");
  await handleUpdate(f.env, dm("555", { text: "/money" }), configuration);
  assert.match(f.texts("555").at(-1), /Money \(owner only\)/);
});

test("the owner can publish the command menus to Telegram", async () => {
  const f = await setup();
  const r = await f.request("/admin/subscription-bot-commands", { method: "POST", token: f.ownerToken });
  assert.equal(r.status, 200); assert.equal(r.body.staff, 1);
  const calls = f.sent.filter((s) => s.method === "setMyCommands");
  assert.ok(calls.some((c) => c.body.scope.type === "all_private_chats" && c.body.commands.some((x) => x.command === "pay")));
  assert.ok(calls.some((c) => c.body.scope.type === "all_group_chats" && c.body.commands.length === 1));
  const owner = calls.find((c) => c.body.scope.type === "chat");
  assert.equal(owner.body.scope.chat_id, 555); assert.ok(owner.body.commands.some((x) => x.command === "money"));
  const staff = await f.staff("nosy");
  assert.equal((await f.request("/admin/subscription-bot-commands", { method: "POST", token: staff.token })).status, 403);
  await sendRenewalReminders(f.env); // nothing due, no crash
  assert.ok(typeof publishCommands === "function");
});
