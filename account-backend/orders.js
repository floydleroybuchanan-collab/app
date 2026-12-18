// Pay with a reference (manual payments checked by a person).
//
// 1. The customer picks a plan and a way to pay. They get an invoice whose
//    reference is unique to them: CM-<account code>-<invoice code>. The account
//    code is the same on every invoice of that customer; the invoice code is new.
// 2. They pay outside the app, putting the reference in the payment note, then
//    send proof: the transaction ID (app or Mr. Charm) and/or a screenshot
//    (Mr. Charm). The order becomes "submitted".
// 3. The owner and every admin allowed to approve payments get a Telegram alert
//    (with the screenshot), and the owner can also get an email. The alert says
//    to check that the money really arrived: screenshots can be faked.
// 4. After checking, an owner/admin approves (the plan's time is added) or
//    rejects with a reason, in the admin panel or with Mr. Charm.
//
// The same invoices also sell extra Family & Friend invites (kind "invite",
// package_id): approving one gives the customer an invite instead of plan time.
//
// Nothing here runs unless SUBSCRIPTIONS=on.

import { applyTime, entitlements, getPlan, publicPlans, recordPayment, removeTime, subscriptionsEnabled } from "./subscriptions.js";
import { telegram } from "./bot-telegram.js";
import { botEnabled, settings } from "./bot-store.js";
import { contactLinks } from "./app-controls.js";
import { blind, PII_FIELDS, seal, unsealRows } from "./pii.js";
import { checkDiscount, checkDiscountAtApproval, discounted, useDiscount } from "./discounts.js";
import { FORMATS, invoiceModel, renderInvoice } from "./invoice-docs.js";
import { checkInvitePurchase, grantBoughtInvite, grantReferralInvites, invitePackagesFor, revokeReferralInvites } from "./plan-referrals.js";

const HOUR = 3600, DAY = 86400;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I mix-ups
const MAX_ACTIVE_ORDERS = 3, MAX_ORDERS_PER_DAY = 10, MAX_PROOFS = 5, PROOF_KEEP_DAYS = 30;
export const METHOD_KINDS = ["manual", "crypto", "card", "bank", "wallet"];

const fail = (message, status = 400, code) => { throw Object.assign(new Error(message), { status, code }); };
const now = () => Math.floor(Date.now() / 1000);
const stmt = (env, sql, values = []) => (values.length ? env.DB.prepare(sql).bind(...values) : env.DB.prepare(sql));
// Personal fields are decrypted here, as they are read (see pii.js).
const first = async (env, sql, values = []) => { const r = await stmt(env, sql, values).first(); if (r) await unsealRows(env, [r], PII_FIELDS); return r; };
const rows = async (env, sql, values = []) => unsealRows(env, (await stmt(env, sql, values).all()).results || [], PII_FIELDS);
const run = (env, sql, values = []) => stmt(env, sql, values).run();
const changed = (result) => Number(result?.meta?.changes || 0);

function orderHours(env) {
  const hours = Math.floor(Number(env.ORDER_HOURS || 48));
  return Number.isFinite(hours) ? Math.min(14 * 24, Math.max(1, hours)) : 48;
}

async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value))));
}
/** The customer's own 4-letter code: the same on every invoice they get. */
export async function accountCode(userId) {
  return Array.from((await digest("account-code:" + userId)).slice(0, 4), (b) => ALPHABET[b % 32]).join("");
}
function invoiceCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHABET[b % 32]).join("");
}
/** Finds a reference in any text ("cm jk7q 4f2xab", "CM-JK7Q-4F2XAB") and returns it in the standard form. */
export function findReference(text) {
  const m = String(text || "").toUpperCase().match(/\bCM[\s_-]*([A-Z0-9]{4})[\s_-]*([A-Z0-9]{6})\b/);
  return m ? `CM-${m[1]}-${m[2]}` : null;
}
const txnKey = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
/** Duplicate-payment fingerprint: keyed when encryption is on, so the ID itself is never stored readable. */
const txnFingerprint = async (env, txn) => (await blind(env, txnKey(txn))) || txnKey(txn);
export const money = (cents, currency = "USD") => (currency === "USD" ? "$" : currency + " ") + (Number(cents) / 100).toFixed(2);

async function event(env, userId, actor, action, details) {
  // Reasons and notes in the history are personal too.
  const safe = details ? { ...details, ...(details.reason ? { reason: await seal(env, details.reason) } : {}), ...(details.note ? { note: await seal(env, details.note) } : {}) } : null;
  await run(env, "INSERT INTO sub_events(user_id,actor,action,details,created_at) VALUES(?1,?2,?3,?4,?5)",
    [userId, actor, action, safe ? JSON.stringify(safe) : null, now()]);
}

/* ---------------- Payment methods ---------------- */

const publicMethod = (m) => ({ id: m.id, name: m.name, kind: m.kind, details: m.details, instructions: m.instructions });
export async function activeMethods(env) {
  return (await rows(env, "SELECT * FROM sub_payment_methods WHERE active=1 ORDER BY sort,name")).map(publicMethod);
}

function methodInput(body, existing) {
  const out = { ...(existing || { kind: "manual", details: "", instructions: "", active: 1, sort: 0 }) };
  const text = (key, max, required) => {
    if (body[key] === undefined) { if (required && !existing) fail(`Enter the ${key}.`, 400); return; }
    const value = String(body[key] ?? "").trim();
    if (required && !value) fail(`Enter the ${key}.`, 400);
    if (value.length > max) fail(`The ${key} is too long (most ${max} characters).`, 400);
    out[key] = value;
  };
  text("name", 60, true); text("details", 500); text("instructions", 1000);
  if (body.kind !== undefined) { if (!METHOD_KINDS.includes(body.kind)) fail("Unknown kind of payment method.", 400); out.kind = body.kind; }
  if (body.active !== undefined) out.active = body.active ? 1 : 0;
  if (body.sort !== undefined) { const sort = Math.floor(Number(body.sort)); if (!Number.isInteger(sort) || sort < 0 || sort > 999) fail("Order must be 0 to 999.", 400); out.sort = sort; }
  // Never show customers a way to pay without the details they pay to.
  if (out.active && !String(out.details || "").trim()) fail("Add the details customers pay to (address, recipient or $Cashtag) before switching this on.", 400);
  return out;
}

/* ---------------- Orders (invoices) ---------------- */

export function publicOrder(o) {
  return {
    reference: o.reference, kind: o.kind || "plan", package_id: o.package_id || null, plan_id: o.plan_id, plan_name: o.plan_name, months: Number(o.months),
    amount_cents: Number(o.amount_cents), currency: o.currency, method_id: o.method_id, method_name: o.method_name,
    status: o.status, txn_id: o.txn_id || null, created_at: Number(o.created_at), expires_at: Number(o.expires_at),
    submitted_at: o.submitted_at === null ? null : Number(o.submitted_at), decided_at: o.decided_at === null ? null : Number(o.decided_at),
    decision_note: ["rejected", "reversed"].includes(o.status) ? o.decision_note : "",
    discount_code: o.discount_code || null, original_cents: o.original_cents === null || o.original_cents === undefined ? null : Number(o.original_cents),
    // Private link to download a copy (PDF, PNG, SVG, web page, text); add ".pdf" etc. for one file.
    download_path: o.download_key ? `/invoice/${o.reference}/${o.download_key}` : null,
  };
}

async function orderByRef(env, reference) {
  const ref = findReference(reference);
  return ref ? first(env, "SELECT * FROM sub_orders WHERE reference=?1", [ref]) : null;
}
async function ownOrder(env, user, reference) {
  const order = await orderByRef(env, reference);
  if (!order || order.user_id !== user.id) fail("Invoice not found.", 404, "no_order");
  return order;
}
/** Open invoices past their time become expired (the customer can make a new one). */
async function expireIfDue(env, order) {
  if (order.status === "open" && Number(order.expires_at) <= now()) {
    await run(env, "UPDATE sub_orders SET status='expired' WHERE id=?1 AND status='open'", [order.id]);
    return { ...order, status: "expired" };
  }
  return order;
}

export async function listOwnOrders(env, user) {
  const list = await rows(env, "SELECT * FROM sub_orders WHERE user_id=?1 ORDER BY created_at DESC LIMIT 20", [user.id]);
  const out = [];
  for (const o of list) out.push(publicOrder(await expireIfDue(env, o)));
  return out;
}

export async function createOrder(env, user, body) {
  if (!subscriptionsEnabled(env)) fail("Route not found.", 404);
  if (body?.package_id) return createInviteOrder(env, user, body);
  const at = now();
  const plan = await getPlan(env, String(body?.plan_id || ""));
  if (!plan || !plan.active || !plan.public || plan.id === "free" || plan.months < 1) fail("Choose a plan to pay for.", 400, "bad_plan");
  if (plan.price_cents < 1) fail("This plan has no price yet. Contact support.", 400, "bad_plan");
  const method = await first(env, "SELECT * FROM sub_payment_methods WHERE id=?1 AND active=1", [String(body?.method_id || "")]);
  if (!method) fail("Choose a way to pay.", 400, "bad_method");
  if (user.role === "admin") fail("Admin accounts already have full access.", 409, "admin_account");
  const ent = await entitlements(env, user);
  if (ent.status === "legacy" && ent.paid_until === null) fail("Your account already has unlimited access.", 409, "unlimited");
  // A discount code (optional): checked now, counted when the invoice is approved.
  const discount = body?.discount_code ? await checkDiscount(env, body.discount_code, plan.id, user.id) : null;
  const price = discount ? discounted(plan.price_cents, discount.percent) : plan.price_cents;
  await run(env, "UPDATE sub_orders SET status='expired' WHERE user_id=?1 AND status='open' AND expires_at<=?2", [user.id, at]);
  // Asking twice for the same plan and method gives the same invoice back.
  const same = await first(env, "SELECT * FROM sub_orders WHERE user_id=?1 AND status='open' AND kind='plan' AND plan_id=?2 AND method_id=?3 AND COALESCE(discount_code,'')=?4", [user.id, plan.id, method.id, discount?.code || ""]);
  if (same) return publicOrder(same);
  const active = await first(env, "SELECT COUNT(*) AS count FROM sub_orders WHERE user_id=?1 AND status IN('open','submitted')", [user.id]);
  if (Number(active?.count || 0) >= MAX_ACTIVE_ORDERS) fail("You already have invoices waiting. Pay or cancel one first.", 429, "too_many_orders");
  const today = await first(env, "SELECT COUNT(*) AS count FROM sub_orders WHERE user_id=?1 AND created_at>?2", [user.id, at - DAY]);
  if (Number(today?.count || 0) >= MAX_ORDERS_PER_DAY) fail("Too many invoices today. Try again tomorrow.", 429, "too_many_orders");
  const code = await accountCode(user.id);
  for (let attempt = 0; attempt < 5; attempt++) {
    const reference = `CM-${code}-${invoiceCode()}`;
    const id = crypto.randomUUID();
    const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    const result = await run(env, `INSERT OR IGNORE INTO sub_orders(id,reference,user_id,plan_id,plan_name,months,amount_cents,currency,method_id,method_name,method_details,method_instructions,download_key,status,created_at,expires_at,discount_code,original_cents)
      VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'open',?14,?15,?16,?17)`,
    [id, reference, user.id, plan.id, plan.name, plan.months, price, plan.currency || "USD", method.id, method.name, method.details || "", method.instructions || "", key, at, at + orderHours(env) * HOUR,
      discount?.code || null, discount ? plan.price_cents : null]);
    if (changed(result)) {
      await event(env, user.id, user.id, "order_created", { reference, plan: plan.id, amount_cents: price, method: method.id, discount: discount?.code || null });
      return publicOrder(await first(env, "SELECT * FROM sub_orders WHERE id=?1", [id]));
    }
  }
  fail("Could not make an invoice right now. Try again.", 503, "order_busy");
}

/** An invoice for an extra Family & Friend invite (a package of the customer's plan; no discount codes). */
async function createInviteOrder(env, user, body) {
  const at = now();
  if (user.role === "admin") fail("Admin accounts already have full access.", 409, "admin_account");
  const method = await first(env, "SELECT * FROM sub_payment_methods WHERE id=?1 AND active=1", [String(body?.method_id || "")]);
  if (!method) fail("Choose a way to pay.", 400, "bad_method");
  await run(env, "UPDATE sub_orders SET status='expired' WHERE user_id=?1 AND status='open' AND expires_at<=?2", [user.id, at]);
  const same = await first(env, "SELECT * FROM sub_orders WHERE user_id=?1 AND status='open' AND kind='invite' AND package_id=?2 AND method_id=?3", [user.id, String(body.package_id), method.id]);
  if (same) return publicOrder(same);
  const pkg = await checkInvitePurchase(env, user, body.package_id);
  const active = await first(env, "SELECT COUNT(*) AS count FROM sub_orders WHERE user_id=?1 AND status IN('open','submitted')", [user.id]);
  if (Number(active?.count || 0) >= MAX_ACTIVE_ORDERS) fail("You already have invoices waiting. Pay or cancel one first.", 429, "too_many_orders");
  const today = await first(env, "SELECT COUNT(*) AS count FROM sub_orders WHERE user_id=?1 AND created_at>?2", [user.id, at - DAY]);
  if (Number(today?.count || 0) >= MAX_ORDERS_PER_DAY) fail("Too many invoices today. Try again tomorrow.", 429, "too_many_orders");
  const account = await first(env, "SELECT plan_id FROM sub_accounts WHERE user_id=?1", [user.id]);
  const name = `Extra Family & Friend invite (${pkg.plan_name}, ${pkg.months} months)`;
  const code = await accountCode(user.id);
  for (let attempt = 0; attempt < 5; attempt++) {
    const reference = `CM-${code}-${invoiceCode()}`;
    const id = crypto.randomUUID();
    const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    const result = await run(env, `INSERT OR IGNORE INTO sub_orders(id,reference,user_id,plan_id,plan_name,months,amount_cents,currency,method_id,method_name,method_details,method_instructions,download_key,status,created_at,expires_at,kind,package_id)
      VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'open',?14,?15,'invite',?16)`,
    [id, reference, user.id, account.plan_id, name, pkg.months, pkg.price_cents, pkg.currency || "USD", method.id, method.name, method.details || "", method.instructions || "", key, at, at + orderHours(env) * HOUR, pkg.id]);
    if (changed(result)) {
      await event(env, user.id, user.id, "order_created", { reference, kind: "invite", package: pkg.id, amount_cents: pkg.price_cents, method: method.id });
      return publicOrder(await first(env, "SELECT * FROM sub_orders WHERE id=?1", [id]));
    }
  }
  fail("Could not make an invoice right now. Try again.", 503, "order_busy");
}

/** The customer says they paid, with the transaction ID from their payment. */
export async function submitOrder(env, user, reference, body) {
  const order = await expireIfDue(env, await ownOrder(env, user, reference));
  if (!["open", "submitted"].includes(order.status)) fail(order.status === "expired" ? "This invoice expired. Make a new one." : "This invoice is already closed.", 409, "order_closed");
  const txn = String(body?.txn_id || "").trim().replace(/\s+/g, " ");
  if (txn.length < 4 || txn.length > 100 || txnKey(txn).length < 4) fail("Enter the transaction ID from your payment.", 400, "bad_txn");
  const note = String(body?.note || "").trim().slice(0, 300);
  const first_time = order.status === "open";
  await run(env, `UPDATE sub_orders SET txn_id=?2,txn_key=?3,customer_note=?4,status='submitted',submitted_at=COALESCE(submitted_at,?5)
    WHERE id=?1 AND status IN('open','submitted')`, [order.id, await seal(env, txn), await txnFingerprint(env, txn), await seal(env, note), now()]);
  await event(env, user.id, user.id, "order_submitted", { reference: order.reference });
  const fresh = await first(env, "SELECT * FROM sub_orders WHERE id=?1", [order.id]);
  await alertStaff(env, fresh, first_time ? "submitted" : "updated");
  return publicOrder(fresh);
}

/** Pay another way: an unpaid invoice keeps its reference and gets the new method's details. */
export async function changeOrderMethod(env, user, reference, body) {
  const order = await expireIfDue(env, await ownOrder(env, user, reference));
  if (order.status !== "open") fail(order.status === "submitted" ? "You already said you paid this invoice. Contact support to change it." : "This invoice is closed. Make a new one.", 409, "order_closed");
  const method = await first(env, "SELECT * FROM sub_payment_methods WHERE id=?1 AND active=1", [String(body?.method_id || "")]);
  if (!method) fail("Choose a way to pay.", 400, "bad_method");
  await run(env, "UPDATE sub_orders SET method_id=?2,method_name=?3,method_details=?4,method_instructions=?5 WHERE id=?1 AND status='open'",
    [order.id, method.id, method.name, method.details || "", method.instructions || ""]);
  await event(env, user.id, user.id, "order_method_changed", { reference: order.reference, method: method.id });
  return publicOrder(await first(env, "SELECT * FROM sub_orders WHERE id=?1", [order.id]));
}

export async function cancelOrder(env, user, reference) {
  const order = await ownOrder(env, user, reference);
  if (order.status !== "open") fail(order.status === "submitted" ? "This invoice is being checked. Contact support to cancel it." : "This invoice is already closed.", 409, "order_closed");
  await run(env, "UPDATE sub_orders SET status='canceled',decided_at=?2 WHERE id=?1 AND status='open'", [order.id, now()]);
  await event(env, user.id, user.id, "order_canceled", { reference: order.reference });
  return publicOrder(await first(env, "SELECT * FROM sub_orders WHERE id=?1", [order.id]));
}

/** A screenshot sent to Mr. Charm. Returns the order, or null when no open invoice matches. */
export async function addProof(env, reference, proof) {
  let order = await orderByRef(env, reference);
  if (!order) return { error: "not_found" };
  order = await expireIfDue(env, order);
  if (!["open", "submitted"].includes(order.status)) return { error: "closed", order };
  const count = await first(env, "SELECT COUNT(*) AS count FROM sub_order_proofs WHERE order_id=?1", [order.id]);
  if (Number(count?.count || 0) >= MAX_PROOFS) return { error: "too_many", order };
  const at = now();
  await run(env, "INSERT INTO sub_order_proofs(order_id,source,telegram_id,file_id,caption,created_at) VALUES(?1,?2,?3,?4,?5,?6)",
    [order.id, proof.source || "telegram", proof.telegram_id || null, proof.file_id || null, await seal(env, String(proof.caption || "").slice(0, 500)), at]);
  // A transaction ID typed in the caption counts too.
  const txn = !order.txn_id && proof.txn_id ? String(proof.txn_id).slice(0, 100) : null;
  await run(env, `UPDATE sub_orders SET status='submitted',submitted_at=COALESCE(submitted_at,?2),txn_id=COALESCE(txn_id,?3),txn_key=COALESCE(txn_key,?4)
    WHERE id=?1 AND status IN('open','submitted')`, [order.id, at, await seal(env, txn), txn ? await txnFingerprint(env, txn) : null]);
  await event(env, order.user_id, "telegram:" + (proof.telegram_id || ""), "order_proof", { reference: order.reference });
  const fresh = await first(env, "SELECT * FROM sub_orders WHERE id=?1", [order.id]);
  await alertStaff(env, fresh, "proof", proof.file_id);
  return { order: fresh };
}

/* ---------------- Checks shown to the person approving ---------------- */

export async function orderWarnings(env, order) {
  const warnings = [];
  if (order.txn_key) {
    const dupes = await rows(env, "SELECT reference,status FROM sub_orders WHERE txn_key=?1 AND id<>?2 LIMIT 5", [order.txn_key, order.id]);
    if (dupes.length) warnings.push({ code: "duplicate_txn", text: "This transaction ID was also used on " + dupes.map((d) => d.reference + " (" + d.status + ")").join(", ") + "." });
  }
  const proofs = await first(env, "SELECT COUNT(*) AS count FROM sub_order_proofs WHERE order_id=?1", [order.id]);
  if (!order.txn_id && !Number(proofs?.count || 0)) warnings.push({ code: "no_proof", text: "No transaction ID or screenshot yet." });
  const rejected = await first(env, "SELECT COUNT(*) AS count FROM sub_orders WHERE user_id=?1 AND status='rejected'", [order.user_id]);
  if (Number(rejected?.count || 0) >= 1) warnings.push({ code: "rejected_before", text: `This customer had ${rejected.count} rejected payment(s) before.` });
  const user = await first(env, "SELECT created_at FROM users WHERE id=?1", [order.user_id]);
  if (user && Number(user.created_at) > now() - DAY) warnings.push({ code: "new_account", text: "The account is less than a day old." });
  if (order.status === "expired") warnings.push({ code: "expired", text: "The invoice expired before it was paid." });
  return warnings;
}

/* ---------------- Approve / reject ---------------- */

export async function approveOrder(env, reference, actor, body = {}) {
  if (body.confirmed !== true) fail("Confirm that you checked the money arrived in your account.", 400, "confirm_funds");
  const order = await orderByRef(env, reference);
  if (!order) fail("Invoice not found.", 404, "no_order");
  const at = now(), note = String(body.note || "").trim().slice(0, 300);
  // A discount code is paid out once per account and never past its limit.
  await checkDiscountAtApproval(env, order);
  // Claim it first so two people approving at once add the time only once.
  const claimed = await run(env, "UPDATE sub_orders SET status='approved',decided_at=?2,decided_by=?3,decision_note=?4 WHERE id=?1 AND status IN('open','submitted','expired')",
    [order.id, at, actor, await seal(env, note)]);
  if (!changed(claimed)) fail("This invoice was already " + order.status + ".", 409, "order_closed");
  let result;
  try {
    if ((order.kind || "plan") === "invite") {
      // Still allowed: the customer is on the same plan and within this billing cycle's extra invites.
      const user = await first(env, "SELECT * FROM users WHERE id=?1", [order.user_id]);
      if (!user) fail("Account not found.", 404);
      await checkInvitePurchase(env, user, order.package_id, { excludeOrderId: order.id });
      result = await grantBoughtInvite(env, order);
    } else result = await applyTime(env, order.user_id, order.plan_id, order.months, actor, "Invoice " + order.reference);
  } catch (e) {
    await run(env, "UPDATE sub_orders SET status=?2,decided_at=NULL,decided_by=NULL,decision_note='' WHERE id=?1", [order.id, order.status]);
    throw e;
  }
  await recordPayment(env, { provider: "manual:" + order.method_id, provider_ref: order.reference, user_id: order.user_id, plan_id: order.plan_id,
    amount_cents: order.amount_cents, currency: order.currency, status: "paid" });
  await useDiscount(env, order.discount_code);
  // 12-month and 2-year plans earn Family & Friend invites (a bought invite is one itself).
  if ((order.kind || "plan") === "plan") await grantReferralInvites(env, order.user_id, order.plan_id, order.months, order.reference, result.paid_until);
  await event(env, order.user_id, actor, "order_approved", { reference: order.reference, note });
  const fresh = await first(env, "SELECT * FROM sub_orders WHERE id=?1", [order.id]);
  await tellCustomer(env, fresh, (fresh.kind || "plan") === "invite"
    ? `Your payment for ${fresh.plan_name} (${fresh.reference}) was confirmed. Your extra invite is ready: open Family & Friend invites in the app, or send /friendcode, to make a code for your friend.`
    : `Your payment for ${fresh.plan_name} (${fresh.reference}) was confirmed. Your plan is active until ${new Date(result.paid_until * 1000).toISOString().slice(0, 10)}. Enjoy!`,
    [...(fresh.download_key ? [[{ text: "📄 Download receipt", url: `${apiBase(env)}/invoice/${fresh.reference}/${fresh.download_key}` }]] : []), [{ text: "📅 My plan", callback_data: "plan:me" }]]);
  await alertStaff(env, fresh, "decided");
  return { order: publicOrder(fresh), paid_until: result.paid_until };
}

export async function rejectOrder(env, reference, actor, body = {}) {
  const reason = String(body.reason || "").trim();
  if (reason.length < 3 || reason.length > 300) fail("Write a short reason for the customer (3 to 300 characters).", 400, "bad_reason");
  const order = await orderByRef(env, reference);
  if (!order) fail("Invoice not found.", 404, "no_order");
  const claimed = await run(env, "UPDATE sub_orders SET status='rejected',decided_at=?2,decided_by=?3,decision_note=?4 WHERE id=?1 AND status IN('open','submitted','expired')",
    [order.id, now(), actor, await seal(env, reason)]);
  if (!changed(claimed)) fail("This invoice was already " + order.status + ".", 409, "order_closed");
  await event(env, order.user_id, actor, "order_rejected", { reference: order.reference, reason });
  const fresh = await first(env, "SELECT * FROM sub_orders WHERE id=?1", [order.id]);
  await tellCustomer(env, fresh, `Your payment for ${fresh.plan_name} (${fresh.reference}) could not be confirmed.\nReason: ${reason}\nIf you think this is a mistake, message us: /contact`,
    [[{ text: "💳 Pay again", callback_data: "buy:start" }], [{ text: "💬 Message us", callback_data: "plan:contact" }]]);
  await alertStaff(env, fresh, "decided");
  return { order: publicOrder(fresh) };
}

/**
 * Undo an approval (the money was reversed, refunded or approved by mistake):
 * the plan's time is taken back and the payment is marked refunded. Owner only.
 */
export async function reverseOrder(env, reference, actor, body = {}) {
  const reason = String(body.reason || "").trim();
  if (reason.length < 3 || reason.length > 300) fail("Write why this payment is being reversed (3 to 300 characters).", 400, "bad_reason");
  const order = await orderByRef(env, reference);
  if (!order) fail("Invoice not found.", 404, "no_order");
  const claimed = await run(env, "UPDATE sub_orders SET status='reversed',decision_note=?3,decided_by=?2 WHERE id=?1 AND status='approved'", [order.id, actor, await seal(env, reason)]);
  if (!changed(claimed)) fail("Only an approved payment can be reversed.", 409, "order_closed");
  const isInvite = (order.kind || "plan") === "invite";
  // A reversed extra invite is taken back (a friend already using it goes to the free plan); a plan loses its time.
  const result = isInvite ? { ended: false, paid_until: null } : await removeTime(env, order.user_id, order.months, actor, "Payment " + order.reference + " reversed");
  await revokeReferralInvites(env, order.reference, { endFriends: isInvite });
  await run(env, "UPDATE sub_payments SET status='refunded' WHERE provider_ref=?1", [order.reference]);
  await event(env, order.user_id, actor, "order_reversed", { reference: order.reference, reason, ...result });
  return { order: publicOrder(await first(env, "SELECT * FROM sub_orders WHERE id=?1", [order.id])), ...result };
}

/** A payment rejected by mistake goes back to "needs checking". */
export async function reopenOrder(env, reference, actor) {
  const order = await orderByRef(env, reference);
  if (!order) fail("Invoice not found.", 404, "no_order");
  const claimed = await run(env, "UPDATE sub_orders SET status='submitted',submitted_at=COALESCE(submitted_at,?2),decided_at=NULL,decided_by=NULL,decision_note='' WHERE id=?1 AND status='rejected'", [order.id, now()]);
  if (!changed(claimed)) fail("Only a rejected payment can be reopened.", 409, "order_closed");
  await event(env, order.user_id, actor, "order_reopened", { reference: order.reference });
  return { order: publicOrder(await first(env, "SELECT * FROM sub_orders WHERE id=?1", [order.id])) };
}

/** Expires unpaid invoices and forgets screenshots 30 days after a decision. */
export async function sweepOrders(env) {
  if (!subscriptionsEnabled(env)) return 0;
  const at = now();
  const expired = await run(env, "UPDATE sub_orders SET status='expired' WHERE status='open' AND expires_at<=?1", [at]);
  await run(env, `UPDATE sub_order_proofs SET file_id=NULL,caption='',deleted_at=?1 WHERE deleted_at IS NULL AND order_id IN
    (SELECT id FROM sub_orders WHERE status IN('approved','rejected','canceled','expired','reversed') AND COALESCE(decided_at,expires_at)<?2)`, [at, at - PROOF_KEEP_DAYS * DAY]);
  return changed(expired);
}

/* ---------------- Who may approve, and alerts ---------------- */

/**
 * Money amounts are for the owner only. Admins who check payments see the
 * customer, tier, length, status and proof, but never what was paid.
 */
export function hideMoney(o) {
  const { amount_cents, currency, download_path, original_cents, ...rest } = o; // eslint-disable-line no-unused-vars
  return { ...rest, amount_hidden: true };
}

/** Accounts (owner + enabled admins with can_approve_payments). */
async function approverIds(env) {
  return (await rows(env, `SELECT p.user_id FROM admin_profiles p JOIN users u ON u.id=p.user_id LEFT JOIN admin_owner o ON o.user_id=p.user_id
    WHERE u.role='admin' AND p.enabled=1 AND (o.user_id IS NOT NULL OR p.can_approve_payments=1)`)).map((r) => r.user_id);
}
/**
 * Owner and admin accounts are linked to Telegram in two ways: a Mr. Charm
 * member record (bot_members.account_id), or the Telegram contact saved in the
 * admin panel (Admins → Telegram). Either one counts.
 */
const STAFF_TELEGRAM = `SELECT account_id AS user_id,telegram_id FROM bot_members WHERE account_id IS NOT NULL AND blocked=0
  UNION SELECT user_id,telegram_id FROM account_telegram_contacts WHERE telegram_id IS NOT NULL`;

/** The account linked to a Telegram user, if that account may approve payments. */
export async function approverForTelegram(env, telegramId) {
  const row = await first(env, `SELECT u.id,u.username,CASE WHEN o.user_id IS NULL THEN 0 ELSE 1 END AS is_owner FROM (${STAFF_TELEGRAM}) t JOIN users u ON u.id=t.user_id
    JOIN admin_profiles p ON p.user_id=u.id LEFT JOIN admin_owner o ON o.user_id=u.id
    WHERE t.telegram_id=?1 AND u.role='admin' AND p.enabled=1 AND (o.user_id IS NOT NULL OR p.can_approve_payments=1)
      AND NOT EXISTS(SELECT 1 FROM bot_members b WHERE b.telegram_id=t.telegram_id AND b.blocked=1)`, [String(telegramId)]);
  return row || null;
}

function orderSummary(o, username, withMoney = true) {
  return `Reference: ${o.reference}\nCustomer: ${username || o.user_id}\nPlan: ${o.plan_name} (${o.months} months)\n${withMoney ? `Amount: ${money(o.amount_cents, o.currency)} by ${o.method_name}` : `Paid with: ${o.method_name}`}\nTransaction ID: ${o.txn_id || "not given"}`;
}

/**
 * Tells the owner and approving admins (Telegram, in their private chat with
 * Mr. Charm) and emails the owner. Failures never stop the payment flow.
 */
export async function alertStaff(env, order, kind, fileId) {
  try {
    const user = await first(env, "SELECT username FROM users WHERE id=?1", [order.user_id]);
    const panel = env.ADMIN_PANEL_URL ? String(env.ADMIN_PANEL_URL).replace(/\/$/, "") + "/#payments" : "";
    const headline = kind === "decided"
      ? `Payment ${order.status === "approved" ? "APPROVED" : "REJECTED"} by an admin`
      : kind === "proof" ? "Payment proof posted: needs verifying" : kind === "updated" ? "Payment details updated: needs verifying" : "Customer says they paid: needs verifying";
    const warning = kind === "decided" ? "" : "\n\nCheck that the money really arrived in your account before approving. Screenshots and transaction IDs can be faked.";
    const staffWarning = kind === "decided" ? "" : "\n\nOnly approve once the owner has confirmed the money arrived. Screenshots and transaction IDs can be faked.";
    const tail = (withMoney) => `${order.decision_note && kind === "decided" ? "\nNote: " + order.decision_note : ""}${withMoney ? warning : staffWarning}${panel ? "\n\nAdmin panel: " + panel : ""}`;
    // The owner's copy has the amount; admins' copies (and the alert group) do not.
    const text = `${headline}\n\n${orderSummary(order, user?.username, true)}${tail(true)}`;
    const staffText = `${headline}\n\n${orderSummary(order, user?.username, false)}${tail(false)}`;
    const markup = kind === "decided" ? undefined : { inline_keyboard: [[{ text: "Approve", callback_data: "pay:ok:" + order.reference }, { text: "Reject", callback_data: "pay:no:" + order.reference }]] };
    if (await botEnabled(env)) {
      const ids = await approverIds(env);
      // Every Telegram identity of the owner and approving admins (member link or panel contact).
      // Mr. Charm can only message people who opened a chat with it; others fail quietly.
      const chats = ids.length ? await rows(env, `SELECT DISTINCT t.telegram_id,CASE WHEN o.user_id IS NULL THEN 0 ELSE 1 END AS is_owner FROM (${STAFF_TELEGRAM}) t
        LEFT JOIN admin_owner o ON o.user_id=t.user_id WHERE t.user_id IN (${ids.map((_, i) => "?" + (i + 1)).join(",")})
          AND NOT EXISTS(SELECT 1 FROM bot_members b WHERE b.telegram_id=t.telegram_id AND (b.blocked=1 OR b.dm_started=0))`, ids) : [];
      const targets = new Map(chats.map((c) => [c.telegram_id, Number(c.is_owner) === 1]));
      if (env.PAYMENT_ALERT_CHAT_ID && !targets.has(String(env.PAYMENT_ALERT_CHAT_ID))) targets.set(String(env.PAYMENT_ALERT_CHAT_ID), false);
      for (const [chat, owner] of targets) {
        const body = owner ? text : staffText;
        try {
          if (fileId) await telegram(env, "sendPhoto", { chat_id: chat, photo: fileId, caption: body.slice(0, 1000), ...(markup ? { reply_markup: markup } : {}) });
          else await telegram(env, "sendMessage", { chat_id: chat, text: body, ...(markup ? { reply_markup: markup } : {}) });
        } catch (e) { await event(env, order.user_id, "system", "order_alert_failed", { chat, error: e.message }); }
      }
    }
    if (kind !== "decided") await emailOwner(env, `[Charming MediaLab] ${headline}: ${order.reference}`, text);
  } catch (e) {
    await event(env, order.user_id, "system", "order_alert_failed", { error: e.message }).catch(() => {});
  }
}

/**
 * Email through Cloudflare Email Routing (send_email binding PROOF_MAILER).
 * The address is a setting (PROOF_EMAIL_TO); it must be a verified destination
 * address in Email Routing. The email holds the details and a panel link, not
 * the screenshot.
 */
async function emailOwner(env, subject, text) {
  const to = String(env.PROOF_EMAIL_TO || "").trim(), from = String(env.PROOF_EMAIL_FROM || "").trim();
  if (!to || !from || !(env.PROOF_MAILER || env.PROOF_MAIL_SEND)) return false;
  const clean = (v) => String(v).replace(/[\r\n]+/g, " ");
  const raw = [`From: Charming MediaLab <${clean(from)}>`, `To: <${clean(to)}>`, `Subject: ${clean(subject)}`, `Message-ID: <${crypto.randomUUID()}@${clean(from.split("@")[1] || "charming.local")}>`,
    `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: 8bit", "", text, ""].join("\r\n");
  try {
    if (env.PROOF_MAIL_SEND) await env.PROOF_MAIL_SEND({ from, to, raw });
    else {
      const { EmailMessage } = await import("cloudflare:email");
      await env.PROOF_MAILER.send(new EmailMessage(from, to, raw));
    }
    return true;
  } catch (e) {
    await event(env, null, "system", "order_email_failed", { error: e.message });
    return false;
  }
}

/** Messages the customer on Telegram: their linked account, and whoever sent proof for this invoice. */
/** The account service's public address (for links in Telegram messages). */
export const apiBase = (env) => String(env.ACCOUNT_API_URL || "https://charmiptv-account-api.agentleakage.workers.dev").replace(/\/$/, "");

async function tellCustomer(env, order, text, buttons) {
  if (!await botEnabled(env)) return;
  const chats = new Set((await rows(env, "SELECT telegram_id FROM bot_members WHERE account_id=?1 AND blocked=0 AND dm_started=1", [order.user_id])).map((r) => r.telegram_id));
  for (const p of await rows(env, "SELECT DISTINCT telegram_id FROM sub_order_proofs WHERE order_id=?1 AND telegram_id IS NOT NULL", [order.id])) chats.add(p.telegram_id);
  for (const chat of chats) {
    try { await telegram(env, "sendMessage", { chat_id: chat, text, ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}) }); }
    catch (e) { await event(env, order.user_id, "system", "order_notice_failed", { error: e.message }); }
  }
}

/* ---------------- Routes ---------------- */

async function botUsername(env) {
  try { const s = await settings(env); return s.enabled && s.bot_username ? String(s.bot_username).replace(/^@/, "") : null; } catch { return null; }
}

/* ---------------- Downloadable copies ---------------- */

const LINK_DAYS = 180;
const sameText = (a, b) => a.length === b.length && Array.from(a).reduce((x, c, i) => x | (c.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;

/**
 * GET /invoice/:ref/:key        page with the invoice and a button per format
 * GET /invoice/:ref/:key.pdf    (or .png .svg .html .txt) one file to download
 * No login: the long random key in the link is the permission, so the customer
 * can open it on their phone. Links stop working 180 days after the last change.
 */
export async function invoiceDownload(request, env) {
  const match = new URL(request.url).pathname.match(/^\/invoice\/(CM-[A-Z0-9]{4}-[A-Z0-9]{6})\/([0-9a-f]{32})(?:\.(pdf|png|svg|html|txt))?$/);
  const headers = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "private, max-age=60" };
  const notFound = (text, status = 404) => new Response(text, { status, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
  if (!match) return notFound("Invoice not found.");
  const order = await first(env, "SELECT * FROM sub_orders WHERE reference=?1", [match[1]]);
  if (!order || !order.download_key || !sameText(order.download_key, match[2])) return notFound("Invoice not found.");
  if (Math.max(Number(order.created_at), Number(order.decided_at || 0)) + LINK_DAYS * DAY < now()) return notFound("This download link has expired. Open the invoice in the app.", 410);
  const current = await expireIfDue(env, order);
  const user = await first(env, "SELECT username FROM users WHERE id=?1", [order.user_id]);
  const model = invoiceModel(current, { username: user?.username, accountCode: await accountCode(order.user_id), botUsername: await botUsername(env), contact: await contactLinks(env) });
  const base = `/invoice/${order.reference}/${order.download_key}`;
  const format = match[3] || null;
  const page = format ? null : { links: Object.entries(FORMATS).map(([ext, f]) => ({ href: base + "." + ext, label: f.label, note: f.note })) };
  const body = await renderInvoice(format || "html", model, page);
  const name = `Charming-MediaLab-${model.kind === "RECEIPT" ? "Receipt" : "Invoice"}-${order.reference}.${format || "html"}`;
  return new Response(body, { headers: { ...headers, "Content-Type": FORMATS[format || "html"].type,
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    ...(format ? { "Content-Disposition": `attachment; filename="${name}"` } : {}) } });
}

/** Customer routes: GET /orders, POST /orders, POST /orders/:ref/paid, POST /orders/:ref/cancel */
export async function ordersRoute(request, env, user, helpers) {
  const { json, safeJson } = helpers;
  if (!subscriptionsEnabled(env)) fail("Route not found.", 404);
  const path = new URL(request.url).pathname, method = request.method;
  if (path === "/orders" && method === "GET") {
    return json({ success: true, orders: await listOwnOrders(env, user), methods: await activeMethods(env), plans: (await publicPlans(env)).filter((p) => p.id !== "free" && p.months > 0),
      invite_packages: await invitePackagesFor(env, user),
      account_code: await accountCode(user.id), bot_username: await botUsername(env), contact: await contactLinks(env) });
  }
  if (path === "/orders" && method === "POST") return json({ success: true, order: await createOrder(env, user, await safeJson(request)) }, 201);
  const match = path.match(/^\/orders\/([A-Za-z0-9-]{10,20})\/(paid|cancel|method)$/);
  if (match && method === "POST") {
    const order = match[2] === "paid" ? await submitOrder(env, user, match[1], await safeJson(request))
      : match[2] === "method" ? await changeOrderMethod(env, user, match[1], await safeJson(request)) : await cancelOrder(env, user, match[1]);
    return json({ success: true, order });
  }
  fail("Route not found.", 404);
}

/** Admin routes: /admin/orders..., /admin/payment-methods... */
export async function ordersAdmin(request, env, auth, helpers) {
  const { json, safeJson, audit } = helpers;
  const url = new URL(request.url), path = url.pathname, method = request.method;
  const canApprove = auth.isOwner || Number(auth.profile?.can_approve_payments) === 1;
  if (!canApprove) fail("Your owner has not allowed you to check payments.", 403);
  const actor = auth.user.id;

  if (path === "/admin/payment-methods" && method === "GET")
    return json({ success: true, kinds: METHOD_KINDS, methods: (await rows(env, "SELECT * FROM sub_payment_methods ORDER BY sort,name")).map((m) => ({ ...publicMethod(m), active: Number(m.active) === 1, sort: Number(m.sort) })) });
  if (path.startsWith("/admin/payment-methods")) {
    if (!auth.isOwner) fail("Only the owner can change payment methods.", 403);
    if (path === "/admin/payment-methods" && method === "POST") {
      const m = methodInput(await safeJson(request)), id = crypto.randomUUID();
      await run(env, "INSERT INTO sub_payment_methods(id,name,kind,details,instructions,active,sort,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        [id, m.name, m.kind, m.details, m.instructions, m.active, m.sort, now()]);
      await audit(env, null, actor, "payment_method_added", m.name);
      return json({ success: true, id }, 201);
    }
    const match = path.match(/^\/admin\/payment-methods\/([0-9a-f-]{36})$/);
    if (match && method === "PUT") {
      const existing = await first(env, "SELECT * FROM sub_payment_methods WHERE id=?1", [match[1]]);
      if (!existing) fail("Payment method not found.", 404);
      const m = methodInput(await safeJson(request), existing);
      await run(env, "UPDATE sub_payment_methods SET name=?2,kind=?3,details=?4,instructions=?5,active=?6,sort=?7,updated_at=?8 WHERE id=?1",
        [existing.id, m.name, m.kind, m.details, m.instructions, m.active, m.sort, now()]);
      await audit(env, null, actor, "payment_method_changed", m.name);
      return json({ success: true });
    }
    fail("Route not found.", 404);
  }

  if (path === "/admin/orders" && method === "GET") {
    await sweepOrders(env);
    const status = String(url.searchParams.get("status") || "submitted");
    const where = [], values = [];
    if (status !== "all") {
      if (!["open", "submitted", "approved", "rejected", "expired", "canceled", "reversed"].includes(status)) fail("Unknown status.", 400);
      values.push(status); where.push(`o.status=?${values.length}`);
    }
    const q = String(url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 60);
    if (q.length >= 2) {
      values.push("%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%");
      // A transaction ID is found by its fingerprint (it is stored encrypted).
      values.push(await txnFingerprint(env, q));
      where.push(`(lower(o.reference) LIKE ?${values.length - 1} ESCAPE '\\' OR lower(u.username) LIKE ?${values.length - 1} ESCAPE '\\' OR lower(COALESCE(o.txn_id,'')) LIKE ?${values.length - 1} ESCAPE '\\' OR o.txn_key=?${values.length})`);
    }
    const list = await rows(env, `SELECT o.*,u.username,(SELECT COUNT(*) FROM sub_order_proofs p WHERE p.order_id=o.id) AS proofs,
      (SELECT group_concat(p.id) FROM sub_order_proofs p WHERE p.order_id=o.id AND p.file_id IS NOT NULL) AS proof_ids,
      (SELECT COUNT(*) FROM sub_orders d WHERE d.txn_key=o.txn_key AND d.id<>o.id) AS duplicates
      FROM sub_orders o LEFT JOIN users u ON u.id=o.user_id ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY COALESCE(o.submitted_at,o.created_at) DESC LIMIT 100`, values);
    const counts = Object.fromEntries((await rows(env, "SELECT status,COUNT(*) AS count FROM sub_orders GROUP BY status")).map((r) => [r.status, Number(r.count)]));
    const shown = (o) => (auth.isOwner ? o : hideMoney(o));
    return json({ success: true, counts, can_edit_methods: auth.isOwner, can_see_money: auth.isOwner,
      alerts: { email: !!(env.PROOF_EMAIL_TO && env.PROOF_EMAIL_FROM && (env.PROOF_MAILER || env.PROOF_MAIL_SEND)), telegram: !!env.TELEGRAM_BOT_TOKEN },
      orders: list.map((o) => shown({ ...publicOrder(o), decision_note: o.decision_note, username: o.username || "(deleted account)", user_id: o.user_id,
        proofs: Number(o.proofs), proof_ids: String(o.proof_ids || "").split(",").filter(Boolean).map(Number), duplicate_txn: Number(o.duplicates) > 0 && !!o.txn_key, customer_note: o.customer_note })) });
  }
  let match = path.match(/^\/admin\/orders\/(CM-[A-Z0-9]{4}-[A-Z0-9]{6})$/);
  if (match && method === "GET") {
    const order = await orderByRef(env, match[1]);
    if (!order) fail("Invoice not found.", 404);
    const user = await first(env, "SELECT id,username,email,created_at FROM users WHERE id=?1", [order.user_id]);
    const proofs = await rows(env, "SELECT id,source,telegram_id,caption,created_at,deleted_at,file_id IS NOT NULL AS has_image FROM sub_order_proofs WHERE order_id=?1 ORDER BY id", [order.id]);
    const history = await rows(env, "SELECT reference,plan_name,amount_cents,currency,status,created_at FROM sub_orders WHERE user_id=?1 AND id<>?2 ORDER BY created_at DESC LIMIT 10", [order.user_id, order.id]);
    const decider = order.decided_by ? await first(env, "SELECT username FROM users WHERE id=?1", [order.decided_by]) : null;
    const full = { ...publicOrder(order), decision_note: order.decision_note, customer_note: order.customer_note, decided_by: decider?.username || (order.decided_by ? "telegram" : null) };
    return json({ success: true, can_see_money: auth.isOwner, order: auth.isOwner ? full : hideMoney(full),
      user, warnings: await orderWarnings(env, order), history: auth.isOwner ? history : history.map(hideMoney),
      proofs: proofs.map((p) => ({ id: Number(p.id), source: p.source, telegram_id: p.telegram_id, caption: p.caption, created_at: Number(p.created_at), has_image: Number(p.has_image) === 1, deleted: p.deleted_at !== null })) });
  }
  match = path.match(/^\/admin\/orders\/(CM-[A-Z0-9]{4}-[A-Z0-9]{6})\/proofs\/(\d{1,12})\/image$/);
  if (match && method === "GET") {
    const proof = await first(env, "SELECT p.* FROM sub_order_proofs p JOIN sub_orders o ON o.id=p.order_id WHERE o.reference=?1 AND p.id=?2", [match[1], Number(match[2])]);
    if (!proof || !proof.file_id) fail("This screenshot is no longer kept.", 404);
    const file = await telegram(env, "getFile", { file_id: proof.file_id });
    if (!file?.file_path || Number(file.file_size || 0) > 10 * 1024 * 1024) fail("Telegram could not supply this screenshot.", 502);
    const response = await (env.TELEGRAM_FETCH || fetch)("https://api.telegram.org/file/bot" + env.TELEGRAM_BOT_TOKEN + "/" + file.file_path, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) fail("Telegram could not supply this screenshot.", 502);
    const ext = String(file.file_path).split(".").pop().toLowerCase();
    const type = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" }[ext] || "image/jpeg";
    return new Response(await response.arrayBuffer(), { headers: { "Content-Type": type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'", "Access-Control-Allow-Origin": "*" } });
  }
  match = path.match(/^\/admin\/orders\/(CM-[A-Z0-9]{4}-[A-Z0-9]{6})\/(approve|reject|reverse|reopen)$/);
  if (match && method === "POST") {
    const body = match[2] === "reopen" ? {} : await safeJson(request);
    if (match[2] === "reverse" && !auth.isOwner) fail("Only the owner can reverse an approved payment.", 403);
    const result = match[2] === "approve" ? await approveOrder(env, match[1], actor, body) : match[2] === "reject" ? await rejectOrder(env, match[1], actor, body)
      : match[2] === "reverse" ? await reverseOrder(env, match[1], actor, body) : await reopenOrder(env, match[1], actor);
    await audit(env, (await orderByRef(env, match[1]))?.user_id || null, actor, "order_" + match[2] + "d", match[1]);
    return json({ success: true, ...result });
  }
  fail("Route not found.", 404);
}
