// Mr. Charm and paid plans (only while SUBSCRIPTIONS=on).
//
// Customers (private chat):
//   /start CM-XXXX-XXXXXX   opened from the QR code / link on the app's invoice
//   a screenshot            proof of payment (reference in the caption, or after /start)
//   CM-XXXX-XXXXXX TXN123   a transaction ID as text
//   /plans, /myinvoices
// Owner and admins allowed to approve payments (private chat, or the optional
// payment alert group):
//   Approve / Reject buttons on every alert
//   /orders, /approve REF, /reject REF reason, /grant USERNAME PLAN [MONTHS]
// Approving always asks "did the money arrive?" first: screenshots can be faked.

import { telegram } from "./bot-telegram.js";
import { addProof, approveOrder, approverForTelegram, findReference, money, rejectOrder } from "./orders.js";
import { applyTime, getPlan, publicPlans, subscriptionsEnabled } from "./subscriptions.js";
import { now, q, rows } from "./bot-store.js";

const say = (env, chat, text, buttons) => telegram(env, "sendMessage", { chat_id: chat, text,
  ...(buttons ? { reply_markup: { inline_keyboard: buttons.map((row) => row.map(([t, data]) => ({ text: t, callback_data: data }))) } } : {}) });
const date = (at) => new Date(at * 1000).toISOString().slice(0, 10);

async function state(env, id) {
  const c = await q(env, "SELECT * FROM bot_conversations WHERE telegram_id=?1", id).first();
  if (!c || !["pay_proof", "pay_reject"].includes(c.state) || now() - c.updated_at > 3600) return null;
  try { return { state: c.state, ...JSON.parse(c.json) }; } catch { return null; }
}
async function remember(env, id, name, data) {
  await q(env, "INSERT INTO bot_conversations VALUES(?1,?2,?3,?4) ON CONFLICT(telegram_id) DO UPDATE SET state=excluded.state,json=excluded.json,updated_at=excluded.updated_at",
    id, name, JSON.stringify(data), now()).run();
}
const forget = (env, id) => q(env, "DELETE FROM bot_conversations WHERE telegram_id=?1", id).run();

/** A transaction ID written next to the reference ("txn 7F3K29QX", "ID: 123456", or just the other word). */
export function txnFrom(text, reference) {
  let rest = String(text || "");
  if (reference) rest = rest.replace(new RegExp(reference.replace(/-/g, "[\\s_-]*"), "i"), " ");
  const labelled = rest.match(/(?:txn|transaction|trans|ref(?:erence)?|id)\s*(?:id)?\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9-]{3,99})/i);
  if (labelled) return labelled[1];
  const words = rest.trim().split(/\s+/).filter((w) => /^[A-Za-z0-9-]{4,100}$/.test(w) && /\d/.test(w));
  return words.length === 1 ? words[0] : null;
}

async function askApprove(env, chat, reference, approver) {
  const o = await q(env, "SELECT o.*,u.username FROM sub_orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.reference=?1", reference).first();
  if (!o) return say(env, chat, "Invoice " + reference + " was not found.");
  if (!["open", "submitted", "expired"].includes(o.status)) return say(env, chat, `${reference} is already ${o.status}.`);
  // Only the owner sees amounts; admins approve once the owner confirmed the money arrived.
  const check = approver?.is_owner
    ? `Open your ${o.method_name} account and check that ${money(o.amount_cents, o.currency)} really arrived${o.txn_id ? " (transaction " + o.txn_id + ")" : ""} for ${o.username || "this customer"}. Screenshots can be edited, so only trust the money in your account.\n\nDid the money arrive?`
    : `${o.plan_name} for ${o.months} months, paid with ${o.method_name}${o.txn_id ? " (transaction " + o.txn_id + ")" : ""} by ${o.username || "this customer"}. Only approve once the owner has confirmed the money arrived: screenshots can be edited.\n\nHas the owner confirmed it?`;
  return say(env, chat, `Before approving ${reference}:\n\n${check}`,
  [[["Yes, money received: activate", "pay:yes:" + reference]], [["Not yet", "pay:wait:" + reference]]]);
}

async function staffCommand(env, chat, approver, text) {
  const [word, ...args] = text.trim().split(/\s+/);
  const command = word.toLowerCase().replace(/@\w+$/, "");
  if (command === "/orders") {
    const withMoney = Number(approver.is_owner) === 1;
    const list = await rows(env, `SELECT o.*,u.username,(SELECT COUNT(*) FROM sub_order_proofs p WHERE p.order_id=o.id) AS proofs FROM sub_orders o
      LEFT JOIN users u ON u.id=o.user_id WHERE o.status='submitted' ORDER BY o.submitted_at LIMIT 10`);
    if (!list.length) return say(env, chat, "No payments are waiting to be checked.");
    return say(env, chat, "Payments waiting to be checked\n\n" + list.map((o) => `${o.reference} · ${o.username || "?"} · ${o.plan_name}, ${o.months} months · ${withMoney ? money(o.amount_cents, o.currency) + " " : ""}by ${o.method_name}\nTransaction: ${o.txn_id || "none"} · Screenshots: ${o.proofs}`).join("\n\n"),
      list.map((o) => [["Approve " + o.reference, "pay:ok:" + o.reference], ["Reject", "pay:no:" + o.reference]]));
  }
  if (command === "/approve") {
    const ref = findReference(args.join(" "));
    return ref ? askApprove(env, chat, ref, approver) : say(env, chat, "Use /approve CM-XXXX-XXXXXX");
  }
  if (command === "/reject") {
    const ref = findReference(args.slice(0, 3).join(" "));
    if (!ref) return say(env, chat, "Use /reject CM-XXXX-XXXXXX reason the customer will see");
    const reason = args.join(" ").replace(new RegExp(ref.replace(/-/g, "[\\s_-]*"), "i"), "").trim();
    if (!reason) { await remember(env, chat, "pay_reject", { ref }); return say(env, chat, `Type the reason for rejecting ${ref}. The customer will see it.`); }
    return decide(env, chat, () => rejectOrder(env, ref, approver.id, { reason }), `${ref} rejected. The customer was told.`);
  }
  if (command === "/grant") {
    const [username, planArg, monthsArg] = args;
    if (!username || !planArg) return say(env, chat, "Use /grant USERNAME PLAN [MONTHS], for example /grant jasmine77 tier3 or /grant jasmine77 3 9");
    const user = await q(env, "SELECT id,username FROM users WHERE lower(username)=lower(?1) AND role='user'", username).first();
    if (!user) return say(env, chat, "No customer named " + username + ".");
    const plan = (await getPlan(env, planArg.toLowerCase())) || (/^\d$/.test(planArg) ? await getPlan(env, "tier" + planArg) : null);
    if (!plan || plan.id === "free") return say(env, chat, "Unknown plan. Use tier1 to tier5 (or 1 to 5).");
    const months = monthsArg ? Number(monthsArg) : plan.months;
    return decide(env, chat, async () => applyTime(env, user.id, plan.id, months, approver.id, "Granted in Telegram by " + approver.username),
      `${user.username} now has ${plan.name} for ${months} more month(s).`, (r) => ` Paid until ${date(r.paid_until)}.`);
  }
  return null;
}

async function decide(env, chat, action, done, extra) {
  try { const r = await action(); return say(env, chat, done + (extra ? extra(r) : "")); }
  catch (e) { if (e.status && e.status < 500) return say(env, chat, e.message); throw e; }
}

async function proofReply(env, chat, result, reference) {
  if (result.error === "not_found") return say(env, chat, `I could not find invoice ${reference}. Check the reference on the Pay for a plan screen in the app.`);
  if (result.error === "closed") return say(env, chat, `Invoice ${reference} is ${result.order.status}. Make a new invoice in the app if you still want to pay.`);
  if (result.error === "too_many") return say(env, chat, `Invoice ${reference} already has the most screenshots allowed. An Admin will check it soon.`);
  const o = result.order;
  return say(env, chat, `Got it. Your proof for ${o.reference} (${o.plan_name}, ${money(o.amount_cents, o.currency)}) was sent to the Admins.\n\nThey will check that the payment arrived, then turn your plan on. I'll message you here when it's done.`);
}

/**
 * Handles anything about paid plans. Returns true when the update was used.
 * `chat` is where replies go (the private chat, or the payment alert group).
 */
export async function paymentUpdate(env, id, update, message, text, callback, privateChat, chat = id) {
  if (!subscriptionsEnabled(env)) return false;
  const data = callback?.data || "";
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
  if (!privateChat) return false;
  const msg = update.message;
  if (!msg) return false;
  const photo = msg.photo?.length ? msg.photo[msg.photo.length - 1].file_id : msg.document && /^image\//.test(msg.document.mime_type || "") ? msg.document.file_id : null;
  const current = await state(env, id);

  if (photo) {
    const caption = String(msg.caption || "");
    const ref = findReference(caption) || (current?.state === "pay_proof" ? current.ref : null);
    if (!ref) { await say(env, id, "Which invoice is this screenshot for? Send it again with your reference in the caption, like CM-ABCD-2F3G4H. Your reference is on the Pay for a plan screen in the app."); return true; }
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
    const command = text.split(/\s+/)[0].toLowerCase().replace(/@\w+$/, "");
    if (command === "/plans") {
      const plans = (await publicPlans(env)).filter((p) => p.id !== "free" && p.months > 0);
      await say(env, id, "Charming MediaLab plans\n\n" + plans.map((p) => `${p.name}: ${money(p.price_cents, p.currency)} for ${p.months} months`).join("\n") +
        "\n\nTo pay: in the app open Settings, then Plans & Upgrade, then Pay for a plan. You'll get an invoice with your own reference.");
      return true;
    }
    if (command === "/myinvoices") {
      const member = await q(env, "SELECT account_id FROM bot_members WHERE telegram_id=?1", id).first();
      if (!member?.account_id) { await say(env, id, "Your Telegram is not linked to an app account. Check your invoices on the Pay for a plan screen in the app."); return true; }
      const list = await rows(env, "SELECT * FROM sub_orders WHERE user_id=?1 ORDER BY created_at DESC LIMIT 5", member.account_id);
      await say(env, id, list.length ? "Your invoices\n\n" + list.map((o) => `${o.reference} · ${o.plan_name} · ${money(o.amount_cents, o.currency)} · ${o.status === "submitted" ? "being checked" : o.status}`).join("\n") : "You have no invoices yet.");
      return true;
    }
    return false;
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
