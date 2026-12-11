// Things that bring customers back and keep the owner informed (paid plans on):
//
// - Invoice nudges: one reminder, 6 hours before an unpaid invoice expires.
// - The owner's daily summary in Mr. Charm (and /summary any time).
// - /history USER for admins (money only for the owner).
// - Messages to groups of customers through Mr. Charm, sent a few at a time,
//   with /stopoffers to opt out (plan reminders and payment updates still come).

import { telegram } from "./bot-telegram.js";
import { money } from "./orders.js";
import { subscriptionsEnabled } from "./subscriptions.js";
import { botEnabled } from "./bot-store.js";
import { unseal } from "./pii.js";

const DAY = 86400, HOUR = 3600;
const now = () => Math.floor(Date.now() / 1000);
const stmt = (env, sql, values = []) => (values.length ? env.DB.prepare(sql).bind(...values) : env.DB.prepare(sql));
const first = (env, sql, values = []) => stmt(env, sql, values).first();
const rows = async (env, sql, values = []) => ((await stmt(env, sql, values).all()).results || []);
const run = (env, sql, values = []) => stmt(env, sql, values).run();
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const day = (t) => new Date(t * 1000).toISOString().slice(0, 10);

async function linkedChats(env, userId) {
  return (await rows(env, "SELECT telegram_id FROM bot_members WHERE account_id=?1 AND blocked=0 AND dm_started=1", [userId])).map((r) => r.telegram_id);
}

/* ---------------- Invoice nudges ---------------- */

/** One reminder per unpaid invoice, in its last 6 hours (and at least an hour after it was made). */
export async function sendInvoiceNudges(env, limit = 25) {
  if (!subscriptionsEnabled(env) || !await botEnabled(env)) return 0;
  const at = now();
  const due = await rows(env, `SELECT * FROM sub_orders WHERE status='open' AND nudged_at IS NULL AND expires_at>?1 AND expires_at<=?2 AND created_at<=?3 LIMIT ?4`,
    [at, at + 6 * HOUR, at - HOUR, limit]);
  let sent = 0;
  for (const o of due) {
    const claimed = await run(env, "UPDATE sub_orders SET nudged_at=?2 WHERE id=?1 AND nudged_at IS NULL", [o.id, at]);
    if (!Number(claimed?.meta?.changes || 0)) continue;
    const hours = Math.max(1, Math.round((Number(o.expires_at) - at) / HOUR));
    const text = `Your invoice ${o.reference} (${o.plan_name}, ${money(o.amount_cents, o.currency)}) expires in about ${hours} hour${hours === 1 ? "" : "s"}.\n\nAlready paid? Send the screenshot or the transaction ID here. Not yet? You can still pay, or pick another way to pay.`;
    for (const chat of await linkedChats(env, o.user_id)) {
      try {
        await telegram(env, "sendMessage", { chat_id: chat, text, reply_markup: { inline_keyboard: [[{ text: "📷 I've paid: send proof", callback_data: "inv:proof:" + o.reference }],
          [{ text: "🧾 Show invoice", callback_data: "inv:show:" + o.reference }, { text: "🔁 Pay another way", callback_data: "inv:chg:" + o.reference }]] } });
        sent++;
      } catch { /* not reachable on Telegram; the app shows it too */ }
    }
  }
  return sent;
}

/* ---------------- Owner's daily summary ---------------- */

export async function dailySummaryText(env) {
  const at = now();
  const today = Math.floor(at / DAY) * DAY, yesterday = today - DAY;
  const n = async (sql, values) => Number((await first(env, sql, values))?.n || 0);
  const newAccounts = await n("SELECT COUNT(*) AS n FROM users WHERE role='user' AND created_at>=?1 AND created_at<?2", [yesterday, today]);
  const trials = await n("SELECT COUNT(*) AS n FROM sub_events WHERE action='trial_started' AND created_at>=?1 AND created_at<?2", [yesterday, today]);
  const approved = await rows(env, "SELECT currency,COUNT(*) AS n,SUM(amount_cents) AS c FROM sub_orders WHERE status='approved' AND decided_at>=?1 AND decided_at<?2 GROUP BY currency", [yesterday, today]);
  const rejected = await n("SELECT COUNT(*) AS n FROM sub_orders WHERE status='rejected' AND decided_at>=?1 AND decided_at<?2", [yesterday, today]);
  const ended = await n("SELECT COUNT(*) AS n FROM sub_events WHERE action='plan_ended' AND created_at>=?1 AND created_at<?2", [yesterday, today]);
  const waiting = await n("SELECT COUNT(*) AS n FROM sub_orders WHERE status='submitted'", []);
  const unpaid = await n("SELECT COUNT(*) AS n FROM sub_orders WHERE status='open' AND expires_at>?1", [at]);
  const ending = await n("SELECT COUNT(*) AS n FROM sub_accounts WHERE status IN('trial','active') AND paid_until>?1 AND paid_until<=?2", [at, at + 7 * DAY]);
  const counts = Object.fromEntries((await rows(env, "SELECT status,COUNT(*) AS n FROM sub_accounts GROUP BY status")).map((r) => [r.status, Number(r.n)]));
  const paidIn = approved.length ? approved.map((r) => `${money(r.c, r.currency)} from ${r.n} payment${Number(r.n) === 1 ? "" : "s"}`).join(", ") : "none";
  return `Good morning! Your Charming MediaLab summary for ${day(yesterday)}\n\n` +
    `Money in: ${paidIn}\nRejected payments: ${rejected}\nNew accounts: ${newAccounts}\nFree trials started: ${trials}\nPlans that ended: ${ended}\n\n` +
    `Right now\nPayments waiting to be checked: ${waiting}${waiting ? " (/orders)" : ""}\nUnpaid invoices: ${unpaid}\nPlans ending this week: ${ending}${ending ? " (/expiring)" : ""}\n` +
    `Paid: ${counts.active || 0} · Trials: ${counts.trial || 0} · Free: ${counts.free || 0} · Unlimited and admins: ${counts.legacy || 0}`;
}

async function ownerChats(env) {
  return (await rows(env, `SELECT DISTINCT t.telegram_id FROM (SELECT account_id AS user_id,telegram_id FROM bot_members WHERE account_id IS NOT NULL AND blocked=0
      UNION SELECT user_id,telegram_id FROM account_telegram_contacts WHERE telegram_id IS NOT NULL) t JOIN admin_owner o ON o.user_id=t.user_id`)).map((r) => r.telegram_id);
}

/** Once a day at DAILY_SUMMARY_HOUR_UTC (default 13:00 UTC, about 8-9am in US Eastern time). */
export async function sendDailySummary(env, force = false) {
  if (!subscriptionsEnabled(env) || !await botEnabled(env)) return false;
  const hour = Math.min(23, Math.max(0, Math.floor(Number(env.DAILY_SUMMARY_HOUR_UTC ?? 13))));
  const at = now();
  if (!force && new Date(at * 1000).getUTCHours() !== hour) return false;
  const today = day(at);
  if (!force) {
    const claimed = await run(env, "INSERT INTO sub_settings(key,value) VALUES('daily_summary_day',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value", [today]);
    if (!Number(claimed?.meta?.changes || 0)) return false;
  }
  const text = await dailySummaryText(env);
  let sent = false;
  for (const chat of await ownerChats(env)) {
    try { await telegram(env, "sendMessage", { chat_id: chat, text }); sent = true; } catch { /* owner never opened a chat with Mr. Charm */ }
  }
  return sent;
}

/* ---------------- /history USER ---------------- */

const WORDS = {
  joined_free: "Joined (free plan)", trial_started: "Free trial started", time_added: "Plan time added", plan_changed: "Plan or end date changed", plan_ended: "Plan ended",
  made_unlimited: "Made unlimited", time_removed: "Time taken back", order_created: "Invoice made", order_submitted: "Said they paid", order_proof: "Sent proof",
  order_approved: "Payment approved", order_rejected: "Payment rejected", order_reversed: "Payment reversed", order_reopened: "Payment reopened",
  order_canceled: "Invoice canceled", order_method_changed: "Changed way to pay", renewal_reminder_sent: "Reminder sent", code_rejected: "Wrong gift code tried",
  subscription_granted: "Plan given by owner",
};
export async function historyText(env, user, withMoney) {
  const list = await rows(env, "SELECT actor,action,details,created_at FROM sub_events WHERE user_id=?1 ORDER BY id DESC LIMIT 20", [user.id]);
  const lines = [];
  for (const e of list) {
    let d = {}; try { d = JSON.parse(e.details || "{}") || {}; } catch {}
    if (d.reason) d.reason = await unseal(env, d.reason);
    if (d.note) d.note = await unseal(env, d.note);
    const bits = [d.reference, d.plan, d.until ? "until " + day(d.until) : null, d.reason, withMoney && d.amount_cents ? money(d.amount_cents, "USD") : null, d.discount ? "code " + d.discount : null].filter(Boolean);
    lines.push(`${day(e.created_at)} · ${WORDS[e.action] || e.action.replace(/_/g, " ")}${bits.length ? " · " + bits.join(" · ") : ""}`);
  }
  return `History of ${user.username} (newest first)\n\n` + (lines.length ? lines.join("\n") : "Nothing yet.");
}

/* ---------------- Messages to groups of customers ---------------- */

export const SEGMENTS = {
  free: "Free plan", trial: "On a free trial", paid: "Paid plans", ending7: "Plan or trial ending within 7 days",
  lapsed: "Paid before, now free (win them back)", unlimited: "Unlimited accounts", everyone: "Everyone linked to Mr. Charm",
};
export const BUTTONS = { none: "No button", plans: "💳 See plans and pay", renew: "💳 Renew now", plan: "📅 My plan" };
const BUTTON_DATA = { plans: "buy:start", renew: "buy:renew", plan: "plan:me" };

function segmentSql(segment) {
  const base = `FROM bot_members m JOIN users u ON u.id=m.account_id LEFT JOIN sub_accounts s ON s.user_id=u.id
    WHERE ?1>0 AND m.blocked=0 AND m.dm_started=1 AND u.role='user' AND u.status='active' AND NOT EXISTS(SELECT 1 FROM sub_optout o WHERE o.telegram_id=m.telegram_id)`;
  const where = {
    free: " AND COALESCE(s.status,'free')='free'", trial: " AND s.status='trial'", paid: " AND s.status='active'",
    ending7: " AND s.status IN('trial','active') AND s.paid_until>?1 AND s.paid_until<=?1+604800",
    lapsed: " AND COALESCE(s.status,'free')='free' AND EXISTS(SELECT 1 FROM sub_payments p WHERE p.user_id=u.id AND p.status='paid' AND p.amount_cents>0)",
    unlimited: " AND s.status='legacy'", everyone: "",
  }[segment];
  if (where === undefined) fail("Choose who gets the message.");
  return base + where;
}
async function segmentIds(env, segment) {
  return (await rows(env, "SELECT DISTINCT m.telegram_id " + segmentSql(segment), [now()])).map((r) => r.telegram_id);
}

export async function broadcastsAdmin(env, path, method, body, actorId) {
  if (path === "/admin/subscription-broadcasts" && method === "GET") {
    const counts = {};
    for (const s of Object.keys(SEGMENTS)) counts[s] = Number((await first(env, "SELECT COUNT(DISTINCT m.telegram_id) AS n " + segmentSql(s), [now()]))?.n || 0);
    const optedOut = Number((await first(env, "SELECT COUNT(*) AS n FROM sub_optout"))?.n || 0);
    return { segments: SEGMENTS, buttons: BUTTONS, counts, opted_out: optedOut,
      broadcasts: await rows(env, "SELECT id,segment,text,button,created_at,total,sent,failed,status FROM sub_broadcasts ORDER BY created_at DESC LIMIT 30") };
  }
  if (path === "/admin/subscription-broadcasts" && method === "POST") {
    const text = String(body.text || "").trim();
    if (text.length < 5 || text.length > 1500) fail("Write a message of 5 to 1500 characters.");
    const button = Object.hasOwn(BUTTONS, body.button) ? body.button : "none";
    const ids = await segmentIds(env, String(body.segment || ""));
    if (!ids.length) fail("Nobody in that group is linked to Mr. Charm yet.");
    const recent = await first(env, "SELECT COUNT(*) AS n FROM sub_broadcasts WHERE created_at>?1", [now() - HOUR]);
    if (Number(recent?.n || 0) >= 3) fail("You sent 3 messages in the last hour. Wait a little so customers aren't flooded.", 429);
    const id = crypto.randomUUID();
    await run(env, "INSERT INTO sub_broadcasts(id,segment,text,button,created_by,created_at,total) VALUES(?1,?2,?3,?4,?5,?6,?7)", [id, body.segment, text, button, actorId, now(), ids.length]);
    for (const tid of ids) await run(env, "INSERT OR IGNORE INTO sub_broadcast_queue(broadcast_id,telegram_id) VALUES(?1,?2)", [id, tid]);
    return { id, total: ids.length };
  }
  const m = path.match(/^\/admin\/subscription-broadcasts\/([0-9a-f-]{36})\/cancel$/);
  if (m && method === "POST") {
    await run(env, "UPDATE sub_broadcasts SET status='canceled' WHERE id=?1 AND status='sending'", [m[1]]);
    await run(env, "DELETE FROM sub_broadcast_queue WHERE broadcast_id=?1 AND status='queued'", [m[1]]);
    return { id: m[1] };
  }
  return null;
}

/** The scheduled job: a few messages per run, so Telegram's limits are never hit. */
export async function processBroadcasts(env, limit = 40) {
  if (!subscriptionsEnabled(env) || !await botEnabled(env)) return 0;
  const queue = await rows(env, `SELECT q.broadcast_id,q.telegram_id,b.text,b.button FROM sub_broadcast_queue q JOIN sub_broadcasts b ON b.id=q.broadcast_id
    WHERE q.status='queued' AND b.status='sending' ORDER BY b.created_at LIMIT ?1`, [limit]);
  for (const item of queue) {
    const optedOut = await first(env, "SELECT 1 AS x FROM sub_optout WHERE telegram_id=?1", [item.telegram_id]);
    let ok = false;
    if (!optedOut) {
      try {
        await telegram(env, "sendMessage", { chat_id: item.telegram_id, text: item.text + "\n\n(Send /stopoffers to stop messages like this. Plan reminders still come.)",
          ...(BUTTON_DATA[item.button] ? { reply_markup: { inline_keyboard: [[{ text: BUTTONS[item.button], callback_data: BUTTON_DATA[item.button] }]] } } : {}) });
        ok = true;
      } catch { ok = false; }
    }
    await run(env, "UPDATE sub_broadcast_queue SET status=?3 WHERE broadcast_id=?1 AND telegram_id=?2", [item.broadcast_id, item.telegram_id, ok ? "sent" : "failed"]);
    await run(env, `UPDATE sub_broadcasts SET ${ok ? "sent=sent+1" : "failed=failed+1"} WHERE id=?1`, [item.broadcast_id]);
  }
  await run(env, "UPDATE sub_broadcasts SET status='done' WHERE status='sending' AND NOT EXISTS(SELECT 1 FROM sub_broadcast_queue q WHERE q.broadcast_id=sub_broadcasts.id AND q.status='queued')");
  return queue.length;
}

/** /stopoffers and /startoffers. */
export async function setOptOut(env, telegramId, out) {
  if (out) await run(env, "INSERT OR IGNORE INTO sub_optout(telegram_id,created_at) VALUES(?1,?2)", [String(telegramId), now()]);
  else await run(env, "DELETE FROM sub_optout WHERE telegram_id=?1", [String(telegramId)]);
}
