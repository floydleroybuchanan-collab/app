// Renewal reminders (only while SUBSCRIPTIONS=on).
//
// Mr. Charm messages a customer 7 days and 2 days before their plan ends, and
// once more on the last day. A 7-day free trial is reminded on its day 3 (4 days
// left) and on its last day. The app shows the same reminders when it opens.
// The owner can add a short message and a discount code to offer in them. Each reminder is sent at
// most once per plan end date, so a renewal (which moves the end date) starts
// fresh and nothing is ever sent twice. The owner can also send one by hand
// from the admin panel (at most once an hour per customer).
//
// Customers who are not linked to Mr. Charm still see the reminder in the app.

import { telegram } from "./bot-telegram.js";
import { contactLinks } from "./app-controls.js";
import { subscriptionsEnabled } from "./subscriptions.js";
import { botEnabled } from "./bot-store.js";

const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
const stmt = (env, sql, values = []) => (values.length ? env.DB.prepare(sql).bind(...values) : env.DB.prepare(sql));
const first = (env, sql, values = []) => stmt(env, sql, values).first();
const rows = async (env, sql, values = []) => ((await stmt(env, sql, values).all()).results || []);
const run = (env, sql, values = []) => stmt(env, sql, values).run();
const dayText = (at) => new Date(at * 1000).toISOString().slice(0, 10);

/**
 * The owner's extra words and discount offer for reminders (Plans & Lines → Messages).
 * The discount is only offered while the code is on and not ended.
 */
export async function reminderOffer(env) {
  let saved = {};
  try { saved = JSON.parse((await first(env, "SELECT value FROM sub_settings WHERE key='reminder_offer'"))?.value || "{}") || {}; } catch { saved = {}; }
  let discount = null;
  if (saved.discount_code) {
    const d = await first(env, "SELECT * FROM sub_discounts WHERE code=?1", [saved.discount_code]).catch(() => null);
    if (d && Number(d.active) && Number(d.ends_at) > now() && !(Number(d.max_uses) && Number(d.uses) >= Number(d.max_uses))) {
      let ids = []; try { ids = JSON.parse(d.plan_ids || "[]"); } catch {}
      const names = ids.length ? (await rows(env, `SELECT name FROM sub_plans WHERE id IN (${ids.map((_, i) => "?" + (i + 1)).join(",")}) ORDER BY tier`, ids)).map((p) => p.name) : [];
      discount = { code: d.code, percent: Number(d.percent), plans: names, ends_at: Number(d.ends_at) };
    }
  }
  return { plan_note: String(saved.plan_note || ""), trial_note: String(saved.trial_note || ""), discount };
}
export function offerLine(offer) {
  const d = offer?.discount;
  return d ? `Special offer: use code ${d.code} for ${d.percent}% off ${d.plans.length ? d.plans.join(", ") : "any plan"} until ${dayText(d.ends_at)}.` : "";
}

export function reminderText(account, supportLinks = {}, offer = null) {
  const left = Math.max(1, Math.ceil((Number(account.paid_until) - now()) / DAY));
  const when = `in ${left} day${left === 1 ? "" : "s"} (${dayText(Number(account.paid_until))})`;
  const lastDay = Number(account.paid_until) - now() <= DAY;
  const intro = lastDay ? `Last day: your ${account.status === "trial" ? "free trial" : account.status === "legacy" ? "membership" : (account.plan_name || "Charming MediaLab") + " plan"} ends within 24 hours (${new Date(Number(account.paid_until) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC).`
    : account.status === "trial" ? `Your free trial ends ${when}.`
    : account.status === "legacy" ? `Your Charming MediaLab membership ends ${when}.`
    : `Your ${account.plan_name || "Charming MediaLab"} plan ends ${when}.`;
  const trial = account.status === "trial";
  const how = trial && lastDay
    ? "What you can do next:\n1. Keep everything: choose a plan (tap below, or in the app: Settings, Plans & Upgrade, Pay for a plan).\n2. Do nothing: you move to the free plan (a selection of Live TV channels, no Video OnDemand) and can upgrade any time."
    : trial ? "Enjoying it? Keep everything after the trial by choosing a plan: tap below, or in the app: Settings, Plans & Upgrade, Pay for a plan."
    : "Renew in the app so there is no break: Settings, then Plans & Upgrade, then Pay for a plan. New time is added on top of what you have left.";
  const note = trial ? offer?.trial_note : offer?.plan_note;
  const help = [supportLinks.whatsapp_url ? "WhatsApp: " + supportLinks.whatsapp_url : "", supportLinks.telegram_url ? "Telegram: " + supportLinks.telegram_url : ""].filter(Boolean);
  return `Hi ${account.username || "there"}!\n\n${intro}\n\n${how}${note ? "\n\n" + note : ""}${offerLine(offer) ? "\n\n" + offerLine(offer) : ""}${help.length ? "\n\nQuestions? " + help.join(" · ") : ""}`;
}

async function support(env) {
  try { return await contactLinks(env); } catch { return {}; }
}

/** Sends to every private chat linked to the account. Returns how many got it. */
async function deliver(env, userId, text, trial = false, offer = null) {
  if (!await botEnabled(env)) return 0;
  let sent = 0;
  // Renew right from the reminder (Mr. Charm makes the invoice), with the owner's discount if there is one.
  const reply_markup = { inline_keyboard: [
    ...(offer?.discount ? [[{ text: `💳 ${trial ? "Choose a plan" : "Renew"} with ${offer.discount.percent}% off`, callback_data: "dsc:" + offer.discount.code }]] : []),
    [{ text: trial ? "💳 Choose a plan" : "💳 Renew now", callback_data: trial ? "buy:start" : "buy:renew" }], [{ text: "📅 My plan", callback_data: "plan:me" }]] };
  for (const m of await rows(env, "SELECT telegram_id FROM bot_members WHERE account_id=?1 AND blocked=0 AND dm_started=1", [userId])) {
    try { await telegram(env, "sendMessage", { chat_id: m.telegram_id, text, reply_markup }); sent++; } catch { /* counted as not delivered */ }
  }
  return sent;
}

const candidates = (env, at, limit) => rows(env, `SELECT s.user_id,s.status,s.paid_until,u.username,p.name AS plan_name FROM sub_accounts s
  JOIN users u ON u.id=s.user_id LEFT JOIN sub_plans p ON p.id=s.plan_id
  WHERE s.status IN('trial','active') AND s.paid_until IS NOT NULL AND s.paid_until>?1 AND s.paid_until<=?2 AND u.status='active' AND u.role='user'
  ORDER BY s.paid_until LIMIT ?3`, [at, at + 7 * DAY, limit]);

/** The scheduled job: due 7-day and 2-day reminders, a few at a time. */
export async function sendRenewalReminders(env, limit = 25) {
  if (!subscriptionsEnabled(env) || !await botEnabled(env)) return 0;
  const at = now();
  let count = 0;
  const links = await support(env);
  const offer = await reminderOffer(env);
  for (const account of await candidates(env, at, limit * 4)) {
    if (count >= limit) break;
    const left = Number(account.paid_until) - at;
    // Plans: 7 days, 2 days, last day. Trials: day 3 (4 days left) and last day.
    const trial = account.status === "trial";
    const kind = left <= DAY ? "1d" : trial ? (left <= 4 * DAY ? "t3" : null) : left <= 2 * DAY ? "2d" : "7d";
    if (!kind) continue;
    // Claim first: two runs at once can never both send it.
    const claimed = await run(env, "INSERT OR IGNORE INTO sub_reminders(user_id,until_at,kind,sent_at,delivered) VALUES(?1,?2,?3,?4,0)",
      [account.user_id, account.paid_until, kind, at]);
    if (!Number(claimed?.meta?.changes || 0)) continue;
    // A later reminder replaces earlier ones that never went out.
    for (const earlier of kind === "1d" ? ["2d", "7d", "t3"] : kind === "2d" ? ["7d"] : [])
      await run(env, "INSERT OR IGNORE INTO sub_reminders(user_id,until_at,kind,sent_at,delivered) VALUES(?1,?2,?3,?4,0)", [account.user_id, account.paid_until, earlier, at]);
    const delivered = await deliver(env, account.user_id, reminderText(account, links, offer), account.status === "trial", offer);
    await run(env, "UPDATE sub_reminders SET delivered=?4 WHERE user_id=?1 AND until_at=?2 AND kind=?3", [account.user_id, account.paid_until, kind, delivered]);
    count++;
  }
  return count;
}

/** "Remind now" from the admin panel. */
export async function remindNow(env, userId, actor) {
  const at = now();
  const account = await first(env, `SELECT s.user_id,s.status,s.paid_until,u.username,p.name AS plan_name FROM sub_accounts s JOIN users u ON u.id=s.user_id
    LEFT JOIN sub_plans p ON p.id=s.plan_id WHERE s.user_id=?1`, [userId]);
  if (!account || account.paid_until === null || Number(account.paid_until) <= at || !["trial", "active", "legacy"].includes(account.status))
    throw Object.assign(new Error("This account has no plan end date coming up."), { status: 409 });
  const recent = await first(env, "SELECT sent_at FROM sub_reminders WHERE user_id=?1 AND kind LIKE 'manual%' AND sent_at>?2", [userId, at - 3600]);
  if (recent) throw Object.assign(new Error("A reminder was sent to this customer less than an hour ago."), { status: 429 });
  const offer = await reminderOffer(env);
  const delivered = await deliver(env, userId, reminderText(account, await support(env), offer), account.status === "trial", offer);
  await run(env, "INSERT INTO sub_reminders(user_id,until_at,kind,sent_at,delivered) VALUES(?1,?2,?3,?4,?5)", [userId, account.paid_until, "manual:" + actor + ":" + at, at, delivered]);
  return { delivered: delivered > 0 };
}

/** When each customer was last reminded (for the panel's lists). */
export async function lastReminders(env, userIds) {
  if (!userIds.length) return {};
  const list = await rows(env, `SELECT user_id,MAX(sent_at) AS sent_at,MAX(delivered) AS delivered FROM sub_reminders WHERE user_id IN (${userIds.map((_, i) => "?" + (i + 1)).join(",")}) GROUP BY user_id`, userIds);
  return Object.fromEntries(list.map((r) => [r.user_id, { sent_at: Number(r.sent_at), delivered: Number(r.delivered) > 0 }]));
}
