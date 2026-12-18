// Mr. Charm v2: accounts, plans and payments in Telegram.
//
// Everything here works only in a PRIVATE chat with Mr. Charm (account details
// and money are never shown in the group), except the Approve/Reject buttons in
// the optional payment alert group. Who may do what:
//
// Anyone (private):            /plans  /contact  /link  /help
// Linked customers (private):  /plan  /pay  /renew  /myinvoices  /cancelinvoice REF
//                              /redeem CODE  /friends  /friendcode
//                              a payment screenshot, or "CM-XXXX-XXXXXX TXN123"
//                              /start link_CODE (from the app), /start CM-REF (invoice QR)
// Admins who check payments:   /orders /approve REF /reject REF reason /reopen REF
//                              /lookup USER /expiring /stats /grant USER PLAN [MONTHS] /adminhelp
// Owner only:                  /reverse REF reason /setplan USER PLAN YYYY-MM-DD /endplan USER
//                              /unlimited USER /remind USER /money /methods /giftcode PLAN [MONTHS] [COUNT]
// Approving always asks "did the money arrive?" first: screenshots can be faked.
// Only the owner ever sees money amounts.

import { telegram } from "./bot-telegram.js";
import {
  activeMethods, addProof, approveOrder, approverForTelegram, cancelOrder, changeOrderMethod, createOrder, findReference,
  apiBase, listOwnOrders, money, rejectOrder, reopenOrder, reverseOrder,
} from "./orders.js";
import {
  applyTime, createGiftCodes, endPlan, entitlements, getPlan, makeUnlimited, publicPlans, redeemCode, setPlanUntil, subscriptionsEnabled,
} from "./subscriptions.js";
import { remindNow } from "./reminders.js";
import { createPlanReferral, invitePackagesFor, planReferralSummary } from "./plan-referrals.js";
import { contactLinks } from "./app-controls.js";
import { redeemLinkCode } from "./bot-link.js";
import { blind, normalEmail, PII_FIELDS, unseal, unsealRows } from "./pii.js";
import { dailySummaryText, historyText, setOptOut } from "./growth.js";
import { now, q, rows, settings } from "./bot-store.js";

const DAY = 86400;

// Commands, by who may use them (also used for Telegram's command menu and the group privacy reply).
export const CUSTOMER_COMMANDS = [
  ["plan", "My plan, what it includes and when it ends"], ["pay", "Pay for a plan (get an invoice)"], ["renew", "Renew my current plan"],
  ["myinvoices", "My invoices and receipts"], ["discount", "Use a discount code: /discount CODE"], ["friends", "My Family & Friend invites"], ["friendcode", "Make a code for a friend"], ["buyinvite", "Buy an extra Family & Friend invite"],
  ["redeem", "Use a gift code"], ["plans", "Plans and prices"], ["contact", "Message the owner directly"], ["link", "Link my app account"],
  ["stopoffers", "Stop offers and announcements"], ["startoffers", "Get offers and announcements again"],
];
export const ADMIN_COMMANDS = [
  ["orders", "Payments waiting to be checked"], ["approve", "Approve a payment: /approve REF"], ["reject", "Reject a payment: /reject REF reason"],
  ["reopen", "Reopen a rejected payment"], ["lookup", "Look up an account: /lookup USER"], ["expiring", "Plans ending this week"],
  ["stats", "Accounts and payments at a glance"], ["history", "Everything on an account: /history USER"], ["grant", "Give a plan: /grant USER PLAN [MONTHS]"], ["adminhelp", "All admin commands"],
];
export const OWNER_COMMANDS = [
  ["reverse", "Reverse an approved payment"], ["setplan", "Set plan and end date: /setplan USER PLAN YYYY-MM-DD"], ["endplan", "End a plan now"],
  ["unlimited", "Make an account unlimited"], ["remind", "Send a renewal reminder now"], ["money", "Money this month and last"],
  ["methods", "Ways to pay and whether they are on"], ["giftcode", "Make gift codes: /giftcode PLAN [MONTHS] [COUNT]"], ["summary", "Today's summary now"],
];
const PRIVATE = new Set([...CUSTOMER_COMMANDS, ...ADMIN_COMMANDS, ...OWNER_COMMANDS].map(([c]) => c).concat(["myplan", "cancelinvoice"]).filter((c) => c !== "plans" && c !== "contact"));
/** A command that must not be used in the group (account or money details). */
export function privateCommandName(text) {
  const m = String(text || "").trim().match(/^\/([a-z]+)(?:@\w+)?(?:\s|$)/i);
  return m && PRIVATE.has(m[1].toLowerCase()) ? m[1].toLowerCase() : null;
}

/** Buttons: [label, "callback"] or [label, "url:https://..."]. */
const markup = (buttons) => ({ inline_keyboard: buttons.map((row) => row.map(([text, data]) => (data.startsWith("url:") ? { text, url: data.slice(4) } : { text, callback_data: data }))) });
const say = (env, chat, text, buttons) => telegram(env, "sendMessage", { chat_id: chat, text, ...(buttons?.length ? { reply_markup: markup(buttons) } : {}) });
const date = (at) => new Date(at * 1000).toISOString().slice(0, 10);
const daysLeft = (at) => Math.max(0, Math.ceil((Number(at) - now()) / DAY));

async function state(env, id) {
  const c = await q(env, "SELECT * FROM bot_conversations WHERE telegram_id=?1", id).first();
  if (!c || !["pay_proof", "pay_reject", "pay_discount"].includes(c.state) || now() - c.updated_at > 3600) return null;
  try { return { state: c.state, ...JSON.parse(c.json) }; } catch { return null; }
}
async function remember(env, id, name, data) {
  await q(env, "INSERT INTO bot_conversations VALUES(?1,?2,?3,?4) ON CONFLICT(telegram_id) DO UPDATE SET state=excluded.state,json=excluded.json,updated_at=excluded.updated_at",
    id, name, JSON.stringify(data), now()).run();
}
const forget = (env, id) => q(env, "DELETE FROM bot_conversations WHERE telegram_id=?1", id).run();

/** The app account linked to this Telegram user, if any. */
async function linkedUser(env, telegramId) {
  return q(env, `SELECT u.* FROM bot_members m JOIN users u ON u.id=m.account_id WHERE m.telegram_id=?1 AND m.blocked=0 AND u.status='active'`, String(telegramId)).first();
}
const NOT_LINKED = "Your Telegram isn't linked to an app account yet. In the app open Settings, then Account, then \"Link Mr. Charm\", and scan or tap the link. It takes a few seconds.";
async function findCustomer(env, name) {
  const u = await q(env, "SELECT * FROM users WHERE (lower(username)=lower(?1) OR lower(email)=lower(?1) OR (?2 IS NOT NULL AND email_hash=?2)) AND role='user'",
    String(name || ""), await blind(env, normalEmail(name))).first();
  if (u) u.email = await unseal(env, u.email);
  return u;
}

/** A transaction ID written next to the reference ("txn 7F3K29QX", "ID: 123456", or just the other word). */
export function txnFrom(text, reference) {
  let rest = String(text || "");
  if (reference) rest = rest.replace(new RegExp(reference.replace(/-/g, "[\\s_-]*"), "i"), " ");
  const labelled = rest.match(/(?:txn|transaction|trans|ref(?:erence)?|id)\s*(?:id)?\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9-]{3,99})/i);
  if (labelled) return labelled[1];
  const words = rest.trim().split(/\s+/).filter((w) => /^[A-Za-z0-9-]{4,100}$/.test(w) && /\d/.test(w));
  return words.length === 1 ? words[0] : null;
}

async function decide(env, chat, action, done, extra) {
  try { const r = await action(); return say(env, chat, done + (extra ? extra(r) : "")); }
  catch (e) { if (e.status && e.status < 500) return say(env, chat, e.message); throw e; }
}

/* ---------------- Customer: plan, paying, invoices ---------------- */

const FEATURE_TEXT = { supplied_channels: "All Live TV channels", free_channels: "Free-tier channels", vod: "Video OnDemand", multiview: "Multiview",
  priority_support: "Priority support", early_access: "Early access" };

async function showPlan(env, chat, user) {
  const e = await entitlements(env, user);
  if (!e.enabled) return say(env, chat, "Your account has full access.");
  const what = e.status === "free" ? "Free plan (Breadcrumbs)" : e.status === "trial" ? `Free trial (${e.plan.name})` : e.status === "legacy" ? "Unlimited (full access)" : e.plan.name;
  const ends = e.paid_until ? `Ends: ${date(e.paid_until)} (${daysLeft(e.paid_until)} days left)` : e.status === "free" ? "No end date" : "No end date";
  const text = `Your plan: ${what}\n${ends}\nDevices at once: ${e.connections}` +
    (e.via_invite ? "\n\nThis plan comes from a Family & Friend invite. It lasts while the person who invited you keeps their plan. Get a plan of your own any time to keep watching no matter what." : "") +
    `\n\nIncludes:\n${(e.features || []).map((f) => "• " + (FEATURE_TEXT[f] || f)).join("\n") || "• Your own playlists"}` +
    (e.latest_payment ? `\n\nLast payment: ${e.latest_payment.reference} · ${e.latest_payment.status === "approved" ? "confirmed" : e.latest_payment.status}` : "");
  const buttons = [];
  if (e.status !== "legacy") buttons.push([[e.status === "active" ? "💳 Renew or upgrade" : "💳 Get a plan", "buy:start"]]);
  buttons.push([["🧾 My invoices", "inv:list"]]);
  return say(env, chat, text, buttons);
}

async function showPlans(env, chat, linked) {
  const plans = (await publicPlans(env)).filter((p) => p.id !== "free" && p.months > 0);
  const lines = plans.map((p) => `${p.name}: ${money(p.price_cents, p.currency)} for ${p.months} months` + (p.referral_invites ? ` (+${p.referral_invites} Family & Friend invite${p.referral_invites === 1 ? "" : "s"})` : ""));
  return say(env, chat, "Charming MediaLab plans\n\n" + lines.join("\n") + "\n\nTo pay: in the app open Settings, then Plans & Upgrade, then Pay for a plan" + (linked ? ", or tap below to pay right here." : ". You'll get an invoice with your own reference."),
    linked ? [[["💳 Pay with Mr. Charm", "buy:start"]]] : undefined);
}

async function choosePlan(env, chat) {
  const plans = (await publicPlans(env)).filter((p) => p.id !== "free" && p.months > 0);
  if (!(await activeMethods(env)).length) return say(env, chat, "Paying isn't set up yet. Please message the owner: /contact");
  return say(env, chat, "Which plan would you like?", plans.map((p) => [[`${p.name} · ${money(p.price_cents, p.currency)} · ${p.months} months`, "buy:p:" + p.id]]));
}

async function chooseMethod(env, chat, planId, changeRef = null) {
  const methods = await activeMethods(env);
  if (!methods.length) return say(env, chat, "Paying isn't set up yet. Please message the owner: /contact");
  const plan = changeRef ? null : await getPlan(env, planId);
  return say(env, chat, changeRef ? `How would you like to pay ${changeRef} instead?` : `How will you pay for ${plan?.name || "this plan"}?`,
    methods.map((m) => [[m.name, changeRef ? `chg:${changeRef}:${m.id}` : `buy:m:${planId}:${m.id}`]]));
}

function invoiceText(o, method) {
  return `Your invoice ${o.reference}\n\nPlan: ${o.plan_name}, ${o.months} months\nAmount: ${money(o.amount_cents, o.currency)}${o.discount_code ? ` (discount ${o.discount_code}, was ${money(o.original_cents, o.currency)})` : ""}\nPay with: ${o.method_name}` +
    (method?.details ? `\nPay to: ${method.details}` : "") + (method?.instructions ? `\n\n${method.instructions}` : "") +
    `\n\nPut ${o.reference} in the payment note. Pay within 48 hours (until ${date(o.expires_at)}).\n\nAfter paying, send the screenshot here as a photo, or type the transaction ID. An admin checks the money arrived, then your plan starts.`;
}
async function sendInvoice(env, chat, o) {
  const method = (await activeMethods(env)).find((m) => m.id === o.method_id) || null;
  const buttons = [];
  if (o.status === "open") buttons.push([["📷 I've paid: send proof", "inv:proof:" + o.reference]], [["🔁 Pay another way", "inv:chg:" + o.reference], ["✖ Cancel", "inv:cancel:" + o.reference]]);
  if (o.download_url) buttons.push([[o.status === "approved" ? "📄 Download receipt (PDF and more)" : "📄 Download invoice (PDF and more)", "url:" + o.download_url]]);
  const contact = await contactLinks(env);
  const direct = [contact.whatsapp_url ? ["WhatsApp", "url:" + contact.whatsapp_url] : null, contact.telegram_url ? ["Telegram", "url:" + contact.telegram_url] : null].filter(Boolean);
  if (direct.length) buttons.push(direct);
  return say(env, chat, invoiceText(o, method) + (direct.length ? "\n\nQuestions? Message us directly below." : ""), buttons);
}
const withUrl = (env, o) => ({ ...o, download_url: o.download_path ? apiBase(env) + o.download_path : null });

async function listInvoices(env, chat, user) {
  const list = (await listOwnOrders(env, user)).slice(0, 6);
  if (!list.length) return say(env, chat, "You have no invoices yet.", [[["💳 Get a plan", "buy:start"]]]);
  const word = { open: "waiting for your payment", submitted: "being checked", approved: "paid", rejected: "not confirmed", expired: "expired", canceled: "canceled", reversed: "reversed" };
  return say(env, chat, "Your invoices\n\n" + list.map((o) => `${o.reference} · ${o.plan_name} · ${money(o.amount_cents, o.currency)} · ${word[o.status] || o.status}`).join("\n"),
    list.filter((o) => ["open", "submitted", "approved"].includes(o.status)).slice(0, 4).map((o) => [[(o.status === "approved" ? "Receipt " : "Show ") + o.reference, "inv:show:" + o.reference]]));
}

async function showFriends(env, chat, user) {
  const s = await planReferralSummary(env, user);
  const x = s.extra_invites || { packages: [], remaining: 0, per_cycle: 0 };
  const text = `Family & Friend invites\n\nFree invites ready: ${s.available_free || 0}\nBought invites ready: ${s.available_bought || 0}` +
    (s.reward_months ? `\nA free invite gives a friend ${s.reward_months} months of ${s.friend_plan || "your plan"}` : "") +
    (s.renews_at ? `\nUse them by ${date(s.renews_at)}` : "") + `\nFriends using one now: ${s.active_accounts}` +
    (s.devices_shared ? `\nFriends on free invites use ${s.devices_shared} of your devices` : "") +
    (x.per_cycle ? `\n\nExtra invites you can buy this billing cycle: ${x.remaining} of ${x.per_cycle} (they don't use your devices)` : "") +
    `\n\nInvited friends keep their plan while you keep yours at the same tier or higher.` +
    (s.generation_disabled_reason && !x.packages.length ? `\n\n${s.generation_disabled_reason}` : "");
  const buttons = [];
  if (s.available_free) buttons.push([["🎁 Use a free invite", "ref:new:free"]]);
  if (s.available_bought) buttons.push([["🎁 Use a bought invite", "ref:new:bought"]]);
  for (const p of x.packages) buttons.push([[`🛒 Buy an invite: ${p.months} months for ${money(p.price_cents, p.currency)}`, "buy:x:" + p.id]]);
  return say(env, chat, text, buttons.length ? buttons : undefined);
}
/** Ways to pay for an extra invite package. */
async function chooseInviteMethod(env, chat, user, packageId) {
  const offer = await invitePackagesFor(env, user);
  const pkg = offer.packages.find((p) => p.id === packageId);
  if (!pkg) return say(env, chat, offer.reason || "That invite package isn't available.");
  const methods = await activeMethods(env);
  if (!methods.length) return say(env, chat, "Paying isn't set up yet. Please message the owner: /contact");
  return say(env, chat, `How will you pay for an extra invite (${pkg.months} months, ${money(pkg.price_cents, pkg.currency)})?`, methods.map((m) => [[m.name, `buy:y:${pkg.id}:${m.id}`]]));
}
async function makeFriendCode(env, chat, user, kind = null) {
  try {
    const inv = await createPlanReferral(env, user, { kind });
    return say(env, chat, `Your friend code:\n${inv.invite_code}\n\nGive it to one friend. They type it in the app's "Invitation code" box when creating their account and get ${inv.months} months of your plan. The code works until ${date(inv.expires_at)}; if nobody uses it, the invite comes back to you.`);
  } catch (e) { if (e.status && e.status < 500) return say(env, chat, e.message); throw e; }
}

async function sendContact(env, chat) {
  const c = await contactLinks(env);
  const buttons = [c.whatsapp_url ? [["💬 WhatsApp", "url:" + c.whatsapp_url]] : null, c.telegram_url ? [["✈️ Telegram", "url:" + c.telegram_url]] : null].filter(Boolean);
  return say(env, chat, buttons.length ? "Message us directly:" : "Contact an Admin in the Charming MediaLab group.", buttons);
}

/* ---------------- Admins and owner ---------------- */

async function askApprove(env, chat, reference, approver) {
  const o = await q(env, "SELECT o.*,u.username FROM sub_orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.reference=?1", reference).first();
  if (o) await unsealRows(env, [o], PII_FIELDS);
  if (!o) return say(env, chat, "Invoice " + reference + " was not found.");
  if (!["open", "submitted", "expired"].includes(o.status)) return say(env, chat, `${reference} is already ${o.status}.`);
  // Only the owner sees amounts; admins approve once the owner confirmed the money arrived.
  const check = approver?.is_owner
    ? `Open your ${o.method_name} account and check that ${money(o.amount_cents, o.currency)} really arrived${o.txn_id ? " (transaction " + o.txn_id + ")" : ""} for ${o.username || "this customer"}. Screenshots can be edited, so only trust the money in your account.\n\nDid the money arrive?`
    : `${o.plan_name} for ${o.months} months, paid with ${o.method_name}${o.txn_id ? " (transaction " + o.txn_id + ")" : ""} by ${o.username || "this customer"}. Only approve once the owner has confirmed the money arrived: screenshots can be edited.\n\nHas the owner confirmed it?`;
  return say(env, chat, `Before approving ${reference}:\n\n${check}`, [[["Yes, money received: activate", "pay:yes:" + reference]], [["Not yet", "pay:wait:" + reference]]]);
}

function adminHelp(isOwner) {
  const line = ([c, d]) => `/${c} — ${d}`;
  return "Admin commands (private chat only)\n\n" + ADMIN_COMMANDS.map(line).join("\n") + (isOwner ? "\n\nOwner only\n\n" + OWNER_COMMANDS.map(line).join("\n") : "") +
    "\n\nCustomers' money amounts are shown to the owner only.";
}

async function lookup(env, chat, approver, name) {
  const u = await findCustomer(env, name);
  if (!u) return say(env, chat, "No customer named " + name + ".");
  const e = await entitlements(env, u);
  const m = await q(env, "SELECT username FROM bot_members WHERE account_id=?1", u.id).first();
  const orders = await rows(env, "SELECT reference,plan_name,amount_cents,currency,status FROM sub_orders WHERE user_id=?1 ORDER BY created_at DESC LIMIT 3", u.id);
  const owner = Number(approver.is_owner) === 1;
  return say(env, chat, `${u.username} (${u.email})\nAccount: ${u.status}\nPlan: ${e.status === "active" ? e.plan.name : e.status}${e.paid_until ? `, ends ${date(e.paid_until)} (${daysLeft(e.paid_until)} days)` : ""}\nDevices: ${u.max_sessions}\nMr. Charm: ${m ? "linked" + (m.username ? " @" + m.username : "") : "not linked"}\nCreated: ${date(u.created_at)}` +
    (orders.length ? "\n\nRecent invoices\n" + orders.map((o) => `${o.reference} · ${o.plan_name}${owner ? " · " + money(o.amount_cents, o.currency) : ""} · ${o.status}`).join("\n") : ""));
}

async function expiring(env, chat, approver) {
  const list = await rows(env, `SELECT u.id,u.username,s.status,s.paid_until,p.name,EXISTS(SELECT 1 FROM bot_members m WHERE m.account_id=u.id) AS tg FROM sub_accounts s
    JOIN users u ON u.id=s.user_id LEFT JOIN sub_plans p ON p.id=s.plan_id WHERE s.status IN('trial','active','legacy') AND s.paid_until>?1 AND s.paid_until<=?2 ORDER BY s.paid_until LIMIT 20`, now(), now() + 7 * DAY);
  if (!list.length) return say(env, chat, "No plans end in the next 7 days.");
  return say(env, chat, "Plans ending in the next 7 days\n\n" + list.map((r) => `${r.username} · ${r.status === "trial" ? "trial" : r.name} · ${date(r.paid_until)} · ${Number(r.tg) ? "on Telegram" : "app only"}`).join("\n"),
    Number(approver.is_owner) === 1 ? list.slice(0, 8).map((r) => [["🔔 Remind " + r.username, "adm:remind:" + r.id]]) : undefined);
}

async function stats(env, chat) {
  const counts = Object.fromEntries((await rows(env, "SELECT status,COUNT(*) AS n FROM sub_accounts GROUP BY status")).map((r) => [r.status, Number(r.n)]));
  const waiting = Number((await q(env, "SELECT COUNT(*) AS n FROM sub_orders WHERE status='submitted'").first())?.n || 0);
  const open = Number((await q(env, "SELECT COUNT(*) AS n FROM sub_orders WHERE status='open' AND expires_at>?1", now()).first())?.n || 0);
  const ending = Number((await q(env, "SELECT COUNT(*) AS n FROM sub_accounts WHERE status IN('trial','active') AND paid_until>?1 AND paid_until<=?2", now(), now() + 7 * DAY).first())?.n || 0);
  return say(env, chat, `At a glance\n\nPaid: ${counts.active || 0}\nOn a trial: ${counts.trial || 0}\nUnlimited and admins: ${counts.legacy || 0}\nFree: ${counts.free || 0}\n\nPayments waiting to be checked: ${waiting}\nUnpaid invoices: ${open}\nPlans ending this week: ${ending}`);
}

async function moneyReport(env, chat) {
  const first = new Date(); first.setUTCDate(1); first.setUTCHours(0, 0, 0, 0);
  const thisMonth = Math.floor(first.getTime() / 1000); first.setUTCMonth(first.getUTCMonth() - 1); const lastMonth = Math.floor(first.getTime() / 1000);
  const names = Object.fromEntries((await rows(env, "SELECT id,name FROM sub_payment_methods")).map((m) => [m.id, m.name]));
  const part = async (from, to) => {
    const list = await rows(env, "SELECT provider,currency,status,COUNT(*) AS n,SUM(amount_cents) AS c FROM sub_payments WHERE amount_cents>0 AND created_at>=?1 AND created_at<?2 GROUP BY provider,currency,status", from, to);
    if (!list.length) return "  nothing yet";
    return list.map((r) => `  ${r.provider.startsWith("manual:") ? names[r.provider.slice(7)] || "Manual" : r.provider}: ${money(r.c, r.currency)} (${r.n})${r.status === "paid" ? "" : " " + r.status}`).join("\n");
  };
  return say(env, chat, `Money (owner only)\n\nThis month:\n${await part(thisMonth, now() + 1)}\n\nLast month:\n${await part(lastMonth, thisMonth)}\n\nFull reports and PDFs: admin panel → Plans & Lines → Money.`);
}

async function staffCommand(env, chat, approver, text) {
  const [word, ...args] = text.trim().split(/\s+/);
  const command = word.toLowerCase().replace(/@\w+$/, "").slice(1);
  const owner = Number(approver.is_owner) === 1;
  const ownerOnly = () => say(env, chat, "Only the owner can do that.");
  switch (command) {
    case "adminhelp": return say(env, chat, adminHelp(owner));
    case "orders": {
      const list = await rows(env, `SELECT o.*,u.username,(SELECT COUNT(*) FROM sub_order_proofs p WHERE p.order_id=o.id) AS proofs FROM sub_orders o
        LEFT JOIN users u ON u.id=o.user_id WHERE o.status='submitted' ORDER BY o.submitted_at LIMIT 10`);
      await unsealRows(env, list, PII_FIELDS);
      if (!list.length) return say(env, chat, "No payments are waiting to be checked.");
      return say(env, chat, "Payments waiting to be checked\n\n" + list.map((o) => `${o.reference} · ${o.username || "?"} · ${o.plan_name}, ${o.months} months · ${owner ? money(o.amount_cents, o.currency) + " " : ""}by ${o.method_name}\nTransaction: ${o.txn_id || "none"} · Screenshots: ${o.proofs}`).join("\n\n"),
        list.map((o) => [["Approve " + o.reference, "pay:ok:" + o.reference], ["Reject", "pay:no:" + o.reference]]));
    }
    case "approve": { const ref = findReference(args.join(" ")); return ref ? askApprove(env, chat, ref, approver) : say(env, chat, "Use /approve CM-XXXX-XXXXXX"); }
    case "reject": {
      const ref = findReference(args.slice(0, 3).join(" "));
      if (!ref) return say(env, chat, "Use /reject CM-XXXX-XXXXXX reason the customer will see");
      const reason = args.join(" ").replace(new RegExp(ref.replace(/-/g, "[\\s_-]*"), "i"), "").trim();
      if (!reason) { await remember(env, chat, "pay_reject", { ref }); return say(env, chat, `Type the reason for rejecting ${ref}. The customer will see it.`); }
      return decide(env, chat, () => rejectOrder(env, ref, approver.id, { reason }), `${ref} rejected. The customer was told.`);
    }
    case "reopen": { const ref = findReference(args.join(" ")); return ref ? decide(env, chat, () => reopenOrder(env, ref, approver.id), `${ref} is back in Needs checking.`) : say(env, chat, "Use /reopen CM-XXXX-XXXXXX"); }
    case "lookup": return args[0] ? lookup(env, chat, approver, args[0]) : say(env, chat, "Use /lookup USERNAME (or email)");
    case "expiring": return expiring(env, chat, approver);
    case "stats": return stats(env, chat);
    case "history": {
      const u = args[0] ? await findCustomer(env, args[0]) : null;
      return u ? say(env, chat, await historyText(env, u, owner)) : say(env, chat, "Use /history USERNAME (or email)");
    }
    case "summary": return owner ? say(env, chat, await dailySummaryText(env)) : ownerOnly();
    case "grant": {
      const [username, planArg, monthsArg] = args;
      if (!username || !planArg) return say(env, chat, "Use /grant USERNAME PLAN [MONTHS], for example /grant jasmine77 tier3 or /grant jasmine77 3 9");
      const user = await findCustomer(env, username);
      if (!user) return say(env, chat, "No customer named " + username + ".");
      const plan = (await getPlan(env, planArg.toLowerCase())) || (/^\d$/.test(planArg) ? await getPlan(env, "tier" + planArg) : null);
      if (!plan || plan.id === "free" || plan.id === "legacy") return say(env, chat, "Unknown plan. Use tier1 to tier5 (or 1 to 5).");
      const months = monthsArg ? Number(monthsArg) : plan.months;
      return decide(env, chat, async () => applyTime(env, user.id, plan.id, months, approver.id, "Granted in Telegram by " + approver.username),
        `${user.username} now has ${plan.name} for ${months} more month(s).`, (r) => ` Paid until ${date(r.paid_until)}.`);
    }
    // Owner only from here.
    case "reverse": {
      if (!owner) return ownerOnly();
      const ref = findReference(args.slice(0, 3).join(" "));
      const reason = ref ? args.join(" ").replace(new RegExp(ref.replace(/-/g, "[\\s_-]*"), "i"), "").trim() : "";
      if (!ref || !reason) return say(env, chat, "Use /reverse CM-XXXX-XXXXXX reason (for a chargeback, refund or mistake). The plan time it added is taken back.");
      return decide(env, chat, () => reverseOrder(env, ref, approver.id, { reason }), `${ref} reversed. The time it added was removed.`);
    }
    case "setplan": {
      if (!owner) return ownerOnly();
      const [username, planArg, day] = args;
      const user = username ? await findCustomer(env, username) : null;
      const plan = planArg ? (await getPlan(env, planArg.toLowerCase())) || (/^\d$/.test(planArg) ? await getPlan(env, "tier" + planArg) : null) : null;
      const until = /^\d{4}-\d{2}-\d{2}$/.test(day || "") ? Math.floor(Date.parse(day + "T23:59:00Z") / 1000) : NaN;
      if (!user || !plan || !Number.isFinite(until)) return say(env, chat, "Use /setplan USERNAME PLAN YYYY-MM-DD, for example /setplan jasmine77 tier4 2027-06-30");
      return decide(env, chat, () => setPlanUntil(env, user.id, plan.id, until, approver.id, "Set in Telegram"), `${user.username} is on ${plan.name} until ${day}.`);
    }
    case "endplan": {
      if (!owner) return ownerOnly();
      const user = args[0] ? await findCustomer(env, args[0]) : null;
      if (!user) return say(env, chat, "Use /endplan USERNAME");
      await entitlements(env, user);
      await endPlan(env, user.id, "ended_by_owner", approver.id);
      return say(env, chat, `${user.username} is back on the free plan.`);
    }
    case "unlimited": {
      if (!owner) return ownerOnly();
      const user = args[0] ? await findCustomer(env, args[0]) : null;
      if (!user) return say(env, chat, "Use /unlimited USERNAME");
      await q(env, "UPDATE users SET expires_at=NULL WHERE id=?1", user.id).run();
      await makeUnlimited(env, user.id, approver.id);
      return say(env, chat, `${user.username} now has unlimited full access with no end date.`);
    }
    case "remind": {
      if (!owner) return ownerOnly();
      const user = args[0] ? await findCustomer(env, args[0]) : null;
      if (!user) return say(env, chat, "Use /remind USERNAME");
      return decide(env, chat, () => remindNow(env, user.id, approver.id), `Reminder sent to ${user.username}`, (r) => (r.delivered ? " on Telegram. They also see it in the app." : ". They are not on Mr. Charm, so they will see it in the app."));
    }
    case "money": return owner ? moneyReport(env, chat) : ownerOnly();
    case "methods": {
      if (!owner) return ownerOnly();
      const list = await rows(env, "SELECT * FROM sub_payment_methods ORDER BY sort,name");
      return say(env, chat, "Ways to pay\n\n" + list.map((m) => `${Number(m.active) ? "ON " : "off"} · ${m.name}${m.details ? "" : " (no details yet)"}`).join("\n") + "\n\nChange them in the admin panel: Payment proofs → Ways to pay.");
    }
    case "giftcode": {
      if (!owner) return ownerOnly();
      const [planArg, monthsArg, countArg] = args;
      const plan = planArg ? (await getPlan(env, planArg.toLowerCase())) || (/^\d$/.test(planArg) ? await getPlan(env, "tier" + planArg) : null) : null;
      if (!plan) return say(env, chat, "Use /giftcode PLAN [MONTHS] [COUNT], for example /giftcode tier2 or /giftcode 4 12 3 (at most 10 here; more in the panel).");
      return decide(env, chat, async () => createGiftCodes(env, { plan_id: plan.id, months: monthsArg ? Number(monthsArg) : undefined, count: Math.min(10, countArg ? Number(countArg) : 1), note: "Made in Telegram" }, approver.id),
        "Gift codes (shown once, keep them private)", (r) => `\n${r.plan_name}, ${r.months} months each:\n\n${r.codes.join("\n")}`);
    }
    default: return null;
  }
}

/* ---------------- Proof replies ---------------- */

async function proofReply(env, chat, result, reference) {
  if (result.error === "not_found") return say(env, chat, `I could not find invoice ${reference}. Check the reference on your invoice (in the app, or /myinvoices).`);
  if (result.error === "closed") return say(env, chat, `Invoice ${reference} is ${result.order.status}. Make a new invoice with /pay if you still want to pay.`);
  if (result.error === "too_many") return say(env, chat, `Invoice ${reference} already has the most screenshots allowed. An Admin will check it soon.`);
  const o = result.order;
  return say(env, chat, `Got it. Your proof for ${o.reference} (${o.plan_name}, ${money(o.amount_cents, o.currency)}) was sent to the Admins.\n\nThey will check that the payment arrived, then turn your plan on. I'll message you here when it's done.`);
}

/* ---------------- Entry point ---------------- */

/**
 * Handles everything about accounts, plans and payments. Returns true when the
 * update was used. `chat` is where replies go (the private chat, or the payment
 * alert group for the Approve/Reject buttons).
 */
export async function paymentUpdate(env, id, update, message, text, callback, privateChat, chat = id) {
  const data = callback?.data || "";
  // Linking from the app works whether or not paid plans are on.
  if (privateChat && text) {
    const link = text.match(/^\/start\s+link_([A-Za-z0-9]+)/);
    if (link) { await say(env, id, await redeemLinkCode(env, id, link[1].toUpperCase())); return true; }
  }
  if (!subscriptionsEnabled(env)) return false;

  // Approve / Reject (private chat or the payment alert group).
  if (data.startsWith("pay:")) {
    const [, action, ref] = data.split(":");
    const approver = await approverForTelegram(env, id);
    if (!approver) { await say(env, chat, "Only the owner and Admins allowed to check payments can do this. Link your admin account to Mr. Charm first."); return true; }
    if (action === "ok") await askApprove(env, chat, ref, approver);
    else if (action === "yes") await decide(env, chat, () => approveOrder(env, ref, approver.id, { confirmed: true, note: "Approved in Telegram by " + approver.username }),
      `${ref} approved by ${approver.username}. The plan is on and the customer was told.`, (r) => ` Paid until ${date(r.paid_until)}.`);
    else if (action === "wait") await say(env, chat, `Nothing changed for ${ref}. Approve it once you see the money in your account.`);
    else if (action === "no") { await remember(env, id, "pay_reject", { ref, chat }); await say(env, chat, `Type the reason for rejecting ${ref}. The customer will see it. Send /cancel to stop.`); }
    return true;
  }
  // Account buttons pressed in the group: answered privately, never in the group.
  if (!privateChat && /^(buy|inv|chg|ref|plan|adm|dsc):/.test(data)) {
    let bot = null; try { bot = (await settings(env)).bot_username; } catch {}
    await say(env, chat, "For your privacy I only show account and payment details in a private chat with me. Tap below, press Start, and ask again.",
      bot ? [[["Open a private chat", "url:https://t.me/" + String(bot).replace(/^@/, "") + "?start=help"]]] : undefined);
    return true;
  }
  if (!privateChat) return false;

  // Owner buttons (from /expiring).
  if (data.startsWith("adm:")) {
    const approver = await approverForTelegram(env, id);
    const [, action, userId] = data.split(":");
    if (!approver || Number(approver.is_owner) !== 1) { await say(env, id, "Only the owner can do that."); return true; }
    if (action === "remind") {
      const u = await q(env, "SELECT username FROM users WHERE id=?1", userId).first();
      await decide(env, id, () => remindNow(env, userId, approver.id), `Reminder sent to ${u?.username || "the customer"}.`);
    }
    return true;
  }

  // Customer buttons.
  if (/^(buy|inv|chg|ref|plan|dsc):/.test(data)) {
    const user = await linkedUser(env, id);
    if (data === "plan:contact") { await sendContact(env, id); return true; }
    if (!user) { await say(env, id, NOT_LINKED); return true; }
    const parts = data.split(":");
    try {
      if (parts[0] === "dsc") {
        // "Renew with 20% off" from a reminder: remember the code for the next invoice.
        const code = parts[1].toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24);
        await remember(env, id, "pay_discount", { code });
        await say(env, id, `Code ${code} will be used on your invoice.`);
        const e = await entitlements(env, user);
        if (e.status === "active" && e.plan?.id) await chooseMethod(env, id, e.plan.id); else await choosePlan(env, id);
      } else if (data === "plan:me") await showPlan(env, id, user);
      else if (data === "buy:start") await choosePlan(env, id);
      else if (data === "buy:renew") {
        const e = await entitlements(env, user);
        if (e.status === "active" && e.plan?.id) await chooseMethod(env, id, e.plan.id); else await choosePlan(env, id);
      } else if (parts[0] === "buy" && parts[1] === "p") await chooseMethod(env, id, parts[2]);
      else if (parts[0] === "buy" && parts[1] === "m") {
        // A discount code sent with /pay CODE (or /discount CODE) applies to this invoice.
        const st = await state(env, id);
        const order = await createOrder(env, user, { plan_id: parts[2], method_id: parts.slice(3).join(":"), ...(st?.state === "pay_discount" ? { discount_code: st.code } : {}) });
        if (st?.state === "pay_discount") await forget(env, id);
        await sendInvoice(env, id, withUrl(env, order));
      }
      else if (data === "inv:list") await listInvoices(env, id, user);
      else if (parts[0] === "inv") {
        const ref = parts[2];
        if (parts[1] === "proof") { await remember(env, id, "pay_proof", { ref }); await say(env, id, `Send the screenshot of your payment for ${ref} here as a photo, or type the transaction ID.`); }
        else if (parts[1] === "chg") await chooseMethod(env, id, null, ref);
        else if (parts[1] === "cancel") { await cancelOrder(env, user, ref); await say(env, id, `Invoice ${ref} canceled.`, [[["💳 Get a plan", "buy:start"]]]); }
        else if (parts[1] === "show") {
          const o = (await listOwnOrders(env, user)).find((x) => x.reference === ref);
          if (o) await sendInvoice(env, id, withUrl(env, o)); else await say(env, id, "Invoice not found.");
        }
      } else if (parts[0] === "chg") await sendInvoice(env, id, withUrl(env, await changeOrderMethod(env, user, parts[1], { method_id: parts.slice(2).join(":") })));
      else if (data === "ref:show") await showFriends(env, id, user);
      else if (data === "ref:new" || data === "ref:new:free" || data === "ref:new:bought") await makeFriendCode(env, id, user, parts[2] || null);
      else if (parts[0] === "buy" && parts[1] === "x") await chooseInviteMethod(env, id, user, parts[2]);
      else if (parts[0] === "buy" && parts[1] === "y") await sendInvoice(env, id, withUrl(env, await createOrder(env, user, { package_id: parts[2], method_id: parts.slice(3).join(":") })));
    } catch (e) { if (e.status && e.status < 500) await say(env, id, e.message); else throw e; }
    return true;
  }

  const msg = update.message;
  if (!msg) return false;
  const photo = msg.photo?.length ? msg.photo[msg.photo.length - 1].file_id : msg.document && /^image\//.test(msg.document.mime_type || "") ? msg.document.file_id : null;
  const current = await state(env, id);

  if (photo) {
    const caption = String(msg.caption || "");
    const ref = findReference(caption) || (current?.state === "pay_proof" ? current.ref : null);
    if (!ref) { await say(env, id, "Which invoice is this screenshot for? Send it again with your reference in the caption, like CM-ABCD-2F3G4H. Your references are in /myinvoices."); return true; }
    const result = await addProof(env, ref, { telegram_id: id, file_id: photo, caption, txn_id: txnFrom(caption, ref) });
    if (!result.error) await forget(env, id);
    await proofReply(env, id, result, ref);
    return true;
  }
  if (!text) return false;

  const start = text.match(/^\/start\s+(\S+)/i);
  if (start && findReference(start[1].replace(/_/g, "-"))) {
    const ref = findReference(start[1].replace(/_/g, "-"));
    await remember(env, id, "pay_proof", { ref });
    await say(env, id, `Invoice ${ref}\n\nAfter you pay, send the screenshot of your payment here as a photo. You can also type the transaction ID.`);
    return true;
  }
  if (/^\/cancel\b/i.test(text) && current) { await forget(env, id); await say(env, id, "Okay, stopped."); return true; }

  if (current?.state === "pay_reject" && !text.startsWith("/")) {
    const approver = await approverForTelegram(env, id);
    await forget(env, id);
    if (!approver) return false;
    await decide(env, current.chat || id, () => rejectOrder(env, current.ref, approver.id, { reason: text }), `${current.ref} rejected. The customer was told.`);
    return true;
  }

  if (text.startsWith("/")) {
    const approver = await approverForTelegram(env, id);
    if (approver && await staffCommand(env, id, approver, text) !== null) return true;
    const [word, ...args] = text.trim().split(/\s+/);
    const command = word.toLowerCase().replace(/@\w+$/, "").slice(1);
    if (command === "stopoffers" || command === "startoffers") {
      await setOptOut(env, id, command === "stopoffers");
      await say(env, id, command === "stopoffers" ? "Done. You won't get offers or announcements from Mr. Charm. Plan reminders and payment updates still come. Send /startoffers to get them again." : "Done. You'll get offers and announcements again.");
      return true;
    }
    if (["orders", "approve", "reject", "reopen", "lookup", "expiring", "stats", "history", "grant", "adminhelp", ...OWNER_COMMANDS.map(([c]) => c)].includes(command)) {
      await say(env, id, "That command is for Charming MediaLab admins."); return true;
    }
    if (command === "plans") { await showPlans(env, id, !!(await linkedUser(env, id))); return true; }
    if (command === "contact") { await sendContact(env, id); return true; }
    if (command === "link") { await say(env, id, "To link your app account: in the app open Settings, then Account, then \"Link Mr. Charm\", and scan the code (TV) or tap the button (phone)."); return true; }
    if (!["plan", "myplan", "pay", "renew", "myinvoices", "cancelinvoice", "redeem", "friends", "friendcode", "buyinvite", "discount"].includes(command)) return false;
    const user = await linkedUser(env, id);
    if (!user) { await say(env, id, NOT_LINKED); return true; }
    try {
      if (command === "plan" || command === "myplan") await showPlan(env, id, user);
      else if (command === "pay" || command === "discount") {
        if (args.length) {
          const code = args.join("").toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24);
          await remember(env, id, "pay_discount", { code });
          await say(env, id, `Discount code ${code} will be used on your next invoice (if it's valid for the plan you pick).`);
        }
        await choosePlan(env, id);
      }
      else if (command === "renew") {
        const e = await entitlements(env, user);
        if (e.status === "active" && e.plan?.id) await chooseMethod(env, id, e.plan.id); else await choosePlan(env, id);
      } else if (command === "myinvoices") await listInvoices(env, id, user);
      else if (command === "cancelinvoice") {
        const ref = findReference(args.join(" "));
        if (!ref) await say(env, id, "Use /cancelinvoice CM-XXXX-XXXXXX");
        else { await cancelOrder(env, user, ref); await say(env, id, `Invoice ${ref} canceled.`); }
      } else if (command === "redeem") {
        if (!args.length) await say(env, id, "Use /redeem YOUR-GIFT-CODE");
        else { const e = await redeemCode(env, user, { code: args.join("") }); await say(env, id, `Code accepted. You're on ${e.plan.name}${e.paid_until ? " until " + date(e.paid_until) : ""}. Enjoy!`); }
      } else if (command === "friends" || command === "buyinvite") await showFriends(env, id, user);
      else if (command === "friendcode") await makeFriendCode(env, id, user);
    } catch (e) { if (e.status && e.status < 500) await say(env, id, e.message); else throw e; }
    return true;
  }

  // A transaction ID typed as text, with the reference or after opening the invoice link.
  const ref = findReference(text) || (current?.state === "pay_proof" ? current.ref : null);
  const txn = ref ? txnFrom(text, findReference(text)) : null;
  if (ref && txn) {
    const result = await addProof(env, ref, { telegram_id: id, file_id: null, caption: text, txn_id: txn });
    if (!result.error) await forget(env, id);
    await proofReply(env, id, result, ref);
    return true;
  }
  if (findReference(text)) { await say(env, id, "Send the screenshot of your payment as a photo with the reference in the caption, or type the reference and the transaction ID together."); return true; }
  return false;
}

/** Puts the command menus in Telegram: customers everywhere private, admins and owner in their own chats, /help in the group. */
export async function publishCommands(env) {
  const list = (items) => items.map(([command, description]) => ({ command, description: description.slice(0, 256) }));
  await telegram(env, "setMyCommands", { commands: list([["help", "What Mr. Charm can do"], ...CUSTOMER_COMMANDS]), scope: { type: "all_private_chats" } });
  await telegram(env, "setMyCommands", { commands: list([["help", "What Mr. Charm can do"]]), scope: { type: "all_group_chats" } });
  const staff = await rows(env, `SELECT DISTINCT t.telegram_id,CASE WHEN o.user_id IS NULL THEN 0 ELSE 1 END AS is_owner FROM (
      SELECT account_id AS user_id,telegram_id FROM bot_members WHERE account_id IS NOT NULL UNION SELECT user_id,telegram_id FROM account_telegram_contacts WHERE telegram_id IS NOT NULL) t
    JOIN users u ON u.id=t.user_id JOIN admin_profiles p ON p.user_id=u.id LEFT JOIN admin_owner o ON o.user_id=u.id
    WHERE u.role='admin' AND p.enabled=1 AND (o.user_id IS NOT NULL OR p.can_approve_payments=1)`);
  let done = 0;
  for (const s of staff) {
    try {
      await telegram(env, "setMyCommands", { commands: list([["help", "What Mr. Charm can do"], ...CUSTOMER_COMMANDS, ...ADMIN_COMMANDS, ...(Number(s.is_owner) ? OWNER_COMMANDS : [])]).slice(0, 100),
        scope: { type: "chat", chat_id: Number(s.telegram_id) } });
      done++;
    } catch { /* that person never opened a chat with Mr. Charm */ }
  }
  return { customers: true, staff: done };
}
