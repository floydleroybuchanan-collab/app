// Paid plans for Charming MediaLab: free tier, trial, paid tiers, gift codes,
// per-customer reseller lines and payments from any provider.
//
// Nothing here runs unless the SUBSCRIPTIONS setting is "on". With it off,
// /me/entitlements answers { enabled: false } (the app then unlocks everything,
// exactly like 2.7.1) and every other customer route answers 404.
//
// When the switch is turned on, every customer account (existing ones too)
// starts on the free plan. Admin accounts are "legacy" members with every
// feature until their own account end date.

import { lastReminders, remindNow, reminderOffer } from "./reminders.js";
import { blind, emailFields, emailTaken, normalEmail, PII_FIELDS, unsealRows } from "./pii.js";
import { grantReferralInvites } from "./plan-referrals.js";
import { pdfResponse, renderTablePdf } from "./report-pdf.js";
import { publishCommands } from "./bot-payments.js";
import { discountsAdmin } from "./discounts.js";
import { broadcastsAdmin } from "./growth.js";

const DAY = 86400;
// supplied_channels: the paid channels (own line or shared sources).
// free_channels: the free-tier line(s) the owner set up, with only the channels they chose.
export const FEATURES = ["supplied_channels", "free_channels", "vod", "multiview", "priority_support", "early_access"];

const fail = (message, status = 400, code) => { throw Object.assign(new Error(message), { status, code }); };
const now = () => Math.floor(Date.now() / 1000);
// Personal fields are decrypted here, as they are read (see pii.js).
const first = async (env, sql, values = []) => { const r = await (values.length ? env.DB.prepare(sql).bind(...values) : env.DB.prepare(sql)).first(); if (r) await unsealRows(env, [r], PII_FIELDS); return r; };
const rows = async (env, sql, values = []) => unsealRows(env, (await (values.length ? env.DB.prepare(sql).bind(...values) : env.DB.prepare(sql)).all()).results || [], PII_FIELDS);
const run = (env, sql, values = []) => (values.length ? env.DB.prepare(sql).bind(...values) : env.DB.prepare(sql)).run();
const stmt = (env, sql, values = []) => (values.length ? env.DB.prepare(sql).bind(...values) : env.DB.prepare(sql));

export function subscriptionsEnabled(env) {
  return String(env.SUBSCRIPTIONS || "").trim().toLowerCase() === "on";
}
function trialDays(env) {
  const days = Math.floor(Number(env.TRIAL_DAYS || 7));
  return Number.isFinite(days) ? Math.min(30, Math.max(1, days)) : 7;
}
function trialPlanId(env) { return String(env.TRIAL_PLAN || "tier1"); }

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Adds calendar months (the 31st becomes the last day of a shorter month). */
export function addMonths(at, months) {
  const date = new Date(at * 1000);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + months);
  if (date.getUTCDate() < day) date.setUTCDate(0);
  return Math.floor(date.getTime() / 1000);
}

function parsePlan(row) {
  if (!row) return null;
  let features = [];
  try { features = JSON.parse(row.features || "[]").filter((f) => FEATURES.includes(f)); } catch { features = []; }
  return {
    id: row.id, name: row.name, tier: Number(row.tier), months: Number(row.months),
    price_cents: Number(row.price_cents), currency: row.currency, connections: Number(row.connections),
    profiles: Number(row.profiles), features, public: Number(row.public) === 1, active: Number(row.active) === 1,
    referral_invites: Number(row.referral_invites || 0), referral_months: Number(row.referral_months || 0),
    // Extra Family & Friend invites a customer on this plan may buy per billing cycle.
    extra_invites: Number(row.extra_invites || 0),
  };
}
export async function getPlan(env, id) { return parsePlan(await first(env, "SELECT * FROM sub_plans WHERE id=?1", [id])); }
export async function publicPlans(env) {
  return (await rows(env, "SELECT * FROM sub_plans WHERE public=1 AND active=1 ORDER BY tier")).map(parsePlan);
}

async function event(env, userId, actor, action, details) {
  await run(env, "INSERT INTO sub_events(user_id,actor,action,details,created_at) VALUES(?1,?2,?3,?4,?5)",
    [userId, actor, action, details ? JSON.stringify(details) : null, now()]);
}

/**
 * SQL for "this account still counts toward an admin's open-account limit".
 * With paid plans on, accounts never get an end date, so a free-plan account
 * would count forever and fill the admin's budget: only accounts with a paid
 * plan or a trial count then.
 */
export function openAccountSql(env, alias, nowParam) {
  const timed = `(${alias}.expires_at IS NULL OR ${alias}.expires_at>${nowParam})`;
  return subscriptionsEnabled(env) ? `(${timed} AND NOT EXISTS(SELECT 1 FROM sub_accounts sa WHERE sa.user_id=${alias}.id AND sa.status='free'))` : timed;
}

/** When paid plans were first switched on (recorded the first time it is needed). */
export async function plansStartedAt(env) {
  await run(env, "INSERT OR IGNORE INTO sub_settings(key,value) VALUES('started_at',?1)", [String(now())]);
  return Number((await first(env, "SELECT value FROM sub_settings WHERE key='started_at'"))?.value || now());
}

/**
 * The subscription row for an account; created on first use. When paid plans
 * are switched on, every customer account starts on the free plan (existing
 * ones included) and pays for more. "Members" keep everything: admins (until
 * their own end date) and customer accounts the owner had set to unlimited
 * before the switch (no end date, for good).
 */
async function ensureAccount(env, user, at) {
  const existing = await first(env, "SELECT * FROM sub_accounts WHERE user_id=?1", [user.id]);
  if (existing) return existing;
  const started = await plansStartedAt(env);
  // New accounts made after the switch also have no end date, but they get their
  // free-plan row when they are made, so only accounts from before reach this.
  const unlimitedBefore = (user.expires_at === null || user.expires_at === undefined) && Number(user.created_at || 0) <= started;
  const legacy = user.role === "admin" || unlimitedBefore;
  if (legacy) await run(env, `INSERT OR IGNORE INTO sub_accounts(user_id,plan_id,status,started_at,paid_until,updated_at)
    VALUES(?1,'legacy','legacy',?2,?3,?2)`, [user.id, at, user.expires_at === null || user.expires_at === undefined ? null : Number(user.expires_at)]);
  else await run(env, "INSERT OR IGNORE INTO sub_accounts(user_id,plan_id,status,started_at,paid_until,updated_at) VALUES(?1,'free','free',?2,NULL,?2)", [user.id, at]);
  return first(env, "SELECT * FROM sub_accounts WHERE user_id=?1", [user.id]);
}

/**
 * A new account from an invitation while paid plans are on: it starts on the
 * free plan and has no end date of its own (the plan decides what it can use),
 * so it is never deleted when an invitation's day count runs out.
 */
export async function startInvitedAccount(env, userId) {
  if (!subscriptionsEnabled(env)) return;
  const at = now();
  await plansStartedAt(env);
  await run(env, "UPDATE users SET expires_at=NULL WHERE id=?1 AND role='user'", [userId]);
  await run(env, "INSERT OR IGNORE INTO sub_accounts(user_id,plan_id,status,started_at,paid_until,updated_at) VALUES(?1,'free','free',?2,NULL,?2)", [userId, at]);
  await applyConnections(env, userId, await getPlan(env, "free"), at);
  await event(env, userId, userId, "joined_free", null);
}

/**
 * With paid plans on, an account whose own end date passes is not deleted: it
 * drops to the free plan and loses its end date. Returns true when handled.
 */
export async function accountTimeEnded(env, user) {
  if (!subscriptionsEnabled(env)) return false;
  const account = await ensureAccount(env, user, now());
  if (account.status !== "free") await endPlan(env, user.id, "account_time_ended");
  await run(env, "UPDATE users SET expires_at=NULL WHERE id=?1 AND role='user'", [user.id]);
  return true;
}

/** Keeps only the newest `limit` signed-in devices. */
async function trimSessions(env, userId, limit, at) {
  const active = await rows(env, "SELECT id FROM sessions WHERE user_id=?1 AND revoked=0 AND expires_at>?2 ORDER BY last_activity_at DESC", [userId, at]);
  for (const session of active.slice(Math.max(1, limit))) await run(env, "UPDATE sessions SET revoked=1 WHERE id=?1", [session.id]);
}

/**
 * Devices at once: the plan's number, less one for each friend using a FREE
 * Family & Friend invite from this account (bought invites use none). A friend
 * whose plan comes from an invite watches on one device.
 */
async function applyConnections(env, userId, plan, at) {
  const account = await first(env, "SELECT via_referral FROM sub_accounts WHERE user_id=?1", [userId]);
  let limit = plan.connections;
  if (account?.via_referral) limit = 1;
  else if (plan.id !== "free") {
    const shared = await first(env, `SELECT COUNT(*) AS n FROM sub_referrals r JOIN sub_accounts f ON f.user_id=r.redeemed_by AND f.via_referral=r.id
      WHERE r.owner_user_id=?1 AND r.kind='free' AND r.status='active'`, [userId]);
    limit = Math.max(1, plan.connections - Number(shared?.n || 0));
  }
  await run(env, "UPDATE users SET max_sessions=?1 WHERE id=?2 AND role='user'", [limit, userId]);
  await trimSessions(env, userId, limit, at);
}

/** Re-applies an account's device limit (after one of its friends joined or left). */
export async function refreshConnections(env, userId) {
  const account = await first(env, "SELECT plan_id,status FROM sub_accounts WHERE user_id=?1", [userId]);
  if (!account || account.status === "legacy") return;
  const plan = await getPlan(env, account.plan_id);
  if (plan) await applyConnections(env, userId, plan, now());
}

/**
 * A friend's plan stops coming from an invite (they bought their own, their
 * invited plan ended, the owner changed it). The invite is marked ended and a
 * free invite's device goes back to the inviter.
 */
async function detachInvite(env, userId, reason) {
  const account = await first(env, "SELECT via_referral FROM sub_accounts WHERE user_id=?1", [userId]);
  if (!account?.via_referral) return null;
  const referral = await first(env, "SELECT id,owner_user_id,kind FROM sub_referrals WHERE id=?1", [account.via_referral]);
  await run(env, "UPDATE sub_accounts SET via_referral=NULL WHERE user_id=?1", [userId]);
  if (referral) {
    await run(env, "UPDATE sub_referrals SET status='ended',ended_at=?2,end_reason=?3 WHERE id=?1 AND status='active'", [referral.id, now(), String(reason).slice(0, 60)]);
    if (referral.kind === "free") await refreshConnections(env, referral.owner_user_id);
  }
  return referral;
}

/** The inviter still keeps an active plan at the friend's tier or higher (unlimited members always do). */
function inviterKeeps(owner, tier, at) {
  if (!owner) return false;
  if (owner.status === "legacy") return true;
  return owner.status === "active" && (owner.paid_until === null || Number(owner.paid_until) > at) && Number(owner.tier) >= Number(tier);
}
const INVITER = "SELECT s.status,s.paid_until,p.tier FROM sub_accounts s JOIN sub_plans p ON p.id=s.plan_id WHERE s.user_id=?1";

/**
 * Invited accounts (free and bought invites) follow the inviter: when the
 * inviter's plan ends or drops below the friend's tier, the friends go to the
 * free plan, and unused invites above the inviter's tier can no longer be used.
 */
export async function enforceInvitees(env, ownerId) {
  if (!subscriptionsEnabled(env)) return 0;
  const at = now();
  const owner = await first(env, INVITER, [ownerId]);
  const friends = await rows(env, `SELECT r.redeemed_by,p.tier FROM sub_referrals r JOIN sub_plans p ON p.id=r.plan_id
    JOIN sub_accounts f ON f.user_id=r.redeemed_by AND f.via_referral=r.id WHERE r.owner_user_id=?1 AND r.status='active'`, [ownerId]);
  let ended = 0;
  for (const friend of friends) if (!inviterKeeps(owner, friend.tier, at)) { await endPlan(env, friend.redeemed_by, "inviter_plan_ended"); ended++; }
  if (owner?.status !== "legacy") {
    const tier = owner && owner.status === "active" && (owner.paid_until === null || Number(owner.paid_until) > at) ? Number(owner.tier) : 0;
    await run(env, `UPDATE sub_referrals SET status='expired',invite_code=NULL WHERE owner_user_id=?1 AND status IN('available','unused')
      AND plan_id IN (SELECT id FROM sub_plans WHERE tier>?2)`, [ownerId, tier]);
  }
  return ended;
}

/** Ends paid or trial time: back to the free tier, lines switched off. */
export async function endPlan(env, userId, reason, actor = "system") {
  const at = now();
  const free = await getPlan(env, "free");
  // A friend's invited plan ending also ends the invite (a free invite's device goes back).
  await detachInvite(env, userId, reason);
  await run(env, "UPDATE sub_accounts SET plan_id='free',status='free',paid_until=NULL,updated_at=?2 WHERE user_id=?1", [userId, at]);
  await applyConnections(env, userId, free, at);
  const lines = await rows(env, "SELECT id FROM sub_lines WHERE user_id=?1 AND status='active'", [userId]);
  for (const line of lines) {
    await run(env, "UPDATE sub_lines SET status='disabled',updated_at=?2 WHERE id=?1", [line.id, at]);
    await lineTask(env, userId, "disable", null, null, `Line ${line.id} (${reason})`);
  }
  await event(env, userId, actor, "plan_ended", { reason });
  // Friends this account invited follow it to the free plan.
  await enforceInvitees(env, userId);
}

/** Moves due trials and paid plans back to the free tier. Run by the scheduler. */
export async function sweepSubscriptions(env, limit = 200) {
  if (!subscriptionsEnabled(env)) return 0;
  const due = await rows(env, `SELECT user_id,status FROM sub_accounts
    WHERE status IN('trial','active') AND paid_until IS NOT NULL AND paid_until<=?1 LIMIT ?2`, [now(), limit]);
  for (const row of due) await endPlan(env, row.user_id, row.status === "trial" ? "trial_ended" : "expired");
  // Invited friends whose inviter no longer keeps a plan at their tier or higher.
  const lapsed = await rows(env, `SELECT r.redeemed_by FROM sub_referrals r JOIN sub_plans rp ON rp.id=r.plan_id
    JOIN sub_accounts f ON f.user_id=r.redeemed_by AND f.via_referral=r.id
    LEFT JOIN sub_accounts o ON o.user_id=r.owner_user_id LEFT JOIN sub_plans op ON op.id=o.plan_id
    WHERE r.status='active' AND NOT (COALESCE(o.status,'')='legacy' OR (o.status='active' AND (o.paid_until IS NULL OR o.paid_until>?1) AND op.tier>=rp.tier)) LIMIT ?2`, [now(), limit]);
  for (const row of lapsed) await endPlan(env, row.redeemed_by, "inviter_plan_ended");
  return due.length + lapsed.length;
}

async function lineTask(env, userId, action, planId, untilAt, note) {
  await run(env, `INSERT INTO sub_line_tasks(id,user_id,action,plan_id,until_at,status,note,created_at)
    VALUES(?1,?2,?3,?4,?5,'open',?6,?7)`, [crypto.randomUUID(), userId, action, planId, untilAt, note || null, now()]);
}

/**
 * Adds paid time on a plan (payment, gift code or owner grant). Time stacks on
 * top of an unexpired paid plan; trial time is not carried over.
 */
export async function applyTime(env, userId, planId, months, actor, reason) {
  const at = now();
  const plan = await getPlan(env, planId);
  if (!plan || !plan.active || plan.id === "free") fail("That plan is not available.", 400);
  const span = Math.floor(Number(months));
  if (!Number.isInteger(span) || span < 1 || span > 60) fail("Months must be between 1 and 60.", 400);
  const user = await first(env, "SELECT * FROM users WHERE id=?1", [userId]);
  if (!user) fail("Account not found.", 404);
  // Admins keep full access; plan time would turn them into customers whose plan ends.
  if (user.role === "admin") fail("Admin accounts already have full access.", 409, "admin_account");
  let account = await ensureAccount(env, user, at);
  // A friend on an invited plan who gets a plan of their own: it is theirs from now on, no longer
  // tied to the inviter. The invited time is not carried over (it belonged to the inviter's invite).
  if (account.via_referral) {
    await detachInvite(env, userId, "own_plan");
    account = { ...account, via_referral: null, paid_until: null, status: "free" };
  }
  // Paying during a trial or a plan adds the time after it ends, so nothing already given is lost.
  const base = ["active", "legacy", "trial"].includes(account.status) && account.paid_until && Number(account.paid_until) > at ? Number(account.paid_until) : at;
  const until = addMonths(base, span);
  await run(env, `UPDATE sub_accounts SET plan_id=?2,status='active',started_at=COALESCE(started_at,?3),paid_until=?4,updated_at=?3 WHERE user_id=?1`,
    [userId, plan.id, at, until]);
  await applyConnections(env, userId, plan, at);
  if (plan.features.includes("supplied_channels")) {
    const line = await first(env, "SELECT id FROM sub_lines WHERE user_id=?1 AND role='customer' AND status='active' LIMIT 1", [userId]);
    await lineTask(env, userId, line ? "extend" : "create", plan.id, until, reason);
  }
  await event(env, userId, actor, "time_added", { plan: plan.id, months: span, until, reason });
  // A move to a lower plan: friends invited at a higher tier go to the free plan.
  await enforceInvitees(env, userId);
  return { plan_id: plan.id, paid_until: until };
}

/**
 * Takes back time that was added by mistake or for a payment that was
 * reversed (chargeback, refund). If nothing is left, the plan ends.
 */
export async function removeTime(env, userId, months, actor, reason) {
  const at = now();
  const account = await first(env, "SELECT * FROM sub_accounts WHERE user_id=?1", [userId]);
  if (!account || account.paid_until === null || !["active", "trial"].includes(account.status)) return { ended: false, paid_until: account?.paid_until ?? null };
  const until = addMonths(Number(account.paid_until), -Math.floor(Number(months)));
  if (until <= at) {
    await endPlan(env, userId, reason || "time_removed", actor);
    return { ended: true, paid_until: null };
  }
  await run(env, "UPDATE sub_accounts SET paid_until=?2,updated_at=?3 WHERE user_id=?1", [userId, until, at]);
  if (await first(env, "SELECT id FROM sub_lines WHERE user_id=?1 AND role='customer' AND status='active' LIMIT 1", [userId]))
    await lineTask(env, userId, "extend", account.plan_id, until, "Shorten the line to this date (" + (reason || "time removed") + ")");
  await event(env, userId, actor, "time_removed", { months, until, reason });
  return { ended: false, paid_until: until };
}

/** The owner set a customer to Unlimited while paid plans are on: full access, no end date. */
export async function makeUnlimited(env, userId, actor) {
  if (!subscriptionsEnabled(env)) return;
  const at = now();
  await detachInvite(env, userId, "made_unlimited");
  await run(env, `INSERT INTO sub_accounts(user_id,plan_id,status,started_at,paid_until,updated_at) VALUES(?1,'legacy','legacy',?2,NULL,?2)
    ON CONFLICT(user_id) DO UPDATE SET plan_id='legacy',status='legacy',paid_until=NULL,updated_at=excluded.updated_at`, [userId, at]);
  // Their device limit stays what the owner set (Users → Manage).
  await event(env, userId, actor, "made_unlimited", null);
}

/** Put an account on a paid plan until an exact date (no payment recorded). */
export async function setPlanUntil(env, userId, planId, until, actor, note, { viaReferral = null } = {}) {
  const at = now();
  const plan = await getPlan(env, planId);
  if (!plan || !plan.active || ["free", "legacy"].includes(plan.id)) fail("Choose a paid plan (to move someone to free, use End plan).", 400);
  if (!Number.isFinite(until) || until <= at || until > at + 3650 * DAY) fail("Pick an end date in the future (at most 10 years).", 400);
  const user = await first(env, "SELECT * FROM users WHERE id=?1 AND role='user'", [userId]);
  if (!user) fail("Account not found.", 404);
  const account = await ensureAccount(env, user, at);
  // The owner setting a plan makes it the account's own; a friend invite sets the invite it comes from.
  if (account.via_referral && account.via_referral !== viaReferral) await detachInvite(env, userId, "plan_set_by_owner");
  await run(env, "UPDATE sub_accounts SET plan_id=?2,status='active',started_at=COALESCE(started_at,?3),paid_until=?4,updated_at=?3,via_referral=?5 WHERE user_id=?1", [userId, plan.id, at, until, viaReferral]);
  await applyConnections(env, userId, plan, at);
  if (!viaReferral) await enforceInvitees(env, userId);
  if (plan.features.includes("supplied_channels") && !await first(env, "SELECT id FROM sub_lines WHERE user_id=?1 AND role='customer' AND status='active' LIMIT 1", [userId]))
    await lineTask(env, userId, "create", plan.id, until, note || "Plan set by owner");
  await event(env, userId, actor, "plan_changed", { from: account.plan_id, plan: plan.id, until, note: String(note || "").slice(0, 200) });
  return { plan_id: plan.id, paid_until: until };
}

/** What this account may use right now. */
export async function entitlements(env, user) {
  if (!subscriptionsEnabled(env)) return { enabled: false };
  const at = now();
  let account = await ensureAccount(env, user, at);
  if (["trial", "active"].includes(account.status) && account.paid_until !== null && Number(account.paid_until) <= at) {
    await endPlan(env, user.id, account.status === "trial" ? "trial_ended" : "expired");
    account = await first(env, "SELECT * FROM sub_accounts WHERE user_id=?1", [user.id]);
  }
  // An invited plan lasts only while the inviter keeps a plan at the same tier or higher.
  if (account.via_referral) {
    const ref = await first(env, "SELECT r.owner_user_id,p.tier FROM sub_referrals r JOIN sub_plans p ON p.id=r.plan_id WHERE r.id=?1", [account.via_referral]);
    if (!ref || !inviterKeeps(await first(env, INVITER, [ref.owner_user_id]), ref.tier, at)) {
      await endPlan(env, user.id, "inviter_plan_ended");
      account = await first(env, "SELECT * FROM sub_accounts WHERE user_id=?1", [user.id]);
    }
  }
  const plan = (await getPlan(env, account.plan_id)) || (await getPlan(env, "free"));
  const trialPlan = await getPlan(env, trialPlanId(env));
  return {
    enabled: true,
    status: account.status,
    plan: { id: plan.id, name: plan.name, tier: plan.tier },
    paid_until: account.paid_until === null ? null : Number(account.paid_until),
    connections: plan.connections,
    profiles: plan.profiles,
    features: plan.features,
    // The plan comes from a Family & Friend invite (it follows the inviter's plan; buying one makes it their own).
    via_invite: !!account.via_referral,
    trial: {
      available: account.status === "free" && !account.trial_used_at && !!trialPlan,
      days: trialDays(env),
      plan: trialPlan ? trialPlan.name : null,
    },
    plans: await publicPlans(env),
    payment_methods: await paymentMethodNames(env),
    latest_payment: await latestPayment(env, user.id, at),
    open_invoice: await first(env, "SELECT reference,plan_name,expires_at FROM sub_orders WHERE user_id=?1 AND status='open' AND expires_at>?2 ORDER BY expires_at LIMIT 1", [user.id, at]).catch(() => null),
    reminder_offer: await reminderOffer(env).catch(() => null),
    pending_payment: !!(await first(env, "SELECT 1 AS x FROM sub_orders WHERE user_id=?1 AND status='submitted' LIMIT 1", [user.id]).catch(() => null)),
    checked_at: at,
  };
}

/** The newest payment decision in the last 14 days, for the app's "payment confirmed / not confirmed" message. */
async function latestPayment(env, userId, at) {
  const o = await first(env, `SELECT reference,status,plan_name,months,decided_at,decision_note FROM sub_orders WHERE user_id=?1 AND status IN('approved','rejected','reversed')
    AND decided_at>?2 ORDER BY decided_at DESC LIMIT 1`, [userId, at - 14 * DAY]).catch(() => null);
  return o ? { reference: o.reference, status: o.status, plan_name: o.plan_name, months: Number(o.months), decided_at: Number(o.decided_at),
    note: o.status === "approved" ? "" : String(o.decision_note || "") } : null;
}

/** Names of the ways to pay set up in the admin panel (or the PAYMENT_METHODS setting). */
export async function paymentMethodNames(env) {
  const set = await rows(env, "SELECT name FROM sub_payment_methods WHERE active=1 ORDER BY sort,name LIMIT 12").catch(() => []);
  return set.length ? set.map((m) => m.name) : paymentMethods(env);
}

/** Payment methods from the PAYMENT_METHODS setting (before any are set up in the panel). */
export function paymentMethods(env) {
  return String(env.PAYMENT_METHODS || "").split(",").map((m) => m.trim()).filter(Boolean).slice(0, 12);
}

export async function startTrial(env, user, body) {
  if (!subscriptionsEnabled(env)) fail("Route not found.", 404);
  const at = now();
  const account = await ensureAccount(env, user, at);
  if (account.status !== "free") fail("A free trial is only for accounts on the free tier.", 409, "not_free");
  if (account.trial_used_at) fail("This account already used its free trial.", 409, "trial_used");
  const device = String(body?.device_id || "").trim().slice(0, 200);
  const deviceHash = device ? await sha256("trial-device:" + device) : null;
  if (deviceHash && await first(env, "SELECT device_hash FROM sub_trial_devices WHERE device_hash=?1", [deviceHash]))
    fail("This device already used a free trial.", 409, "trial_used");
  const plan = await getPlan(env, trialPlanId(env));
  if (!plan || !plan.active) fail("Free trials are not available right now.", 503, "no_trial");
  const until = at + trialDays(env) * DAY;
  const result = await run(env, `UPDATE sub_accounts SET plan_id=?2,status='trial',started_at=?3,paid_until=?4,trial_used_at=?3,updated_at=?3
    WHERE user_id=?1 AND status='free' AND trial_used_at IS NULL`, [user.id, plan.id, at, until]);
  if (!Number(result?.meta?.changes || 0)) fail("This account already used its free trial.", 409, "trial_used");
  if (deviceHash) await run(env, "INSERT OR IGNORE INTO sub_trial_devices(device_hash,user_id,used_at) VALUES(?1,?2,?3)", [deviceHash, user.id, at]);
  await applyConnections(env, user.id, plan, at);
  if (plan.features.includes("supplied_channels")) await lineTask(env, user.id, "create", plan.id, until, "Free trial");
  await event(env, user.id, user.id, "trial_started", { plan: plan.id, until });
  return entitlements(env, await first(env, "SELECT * FROM users WHERE id=?1", [user.id]));
}

function cleanCode(value) { return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }

export async function redeemCode(env, user, body) {
  if (!subscriptionsEnabled(env)) fail("Route not found.", 404);
  const at = now();
  const misses = await first(env, "SELECT COUNT(*) AS count FROM sub_events WHERE user_id=?1 AND action='code_rejected' AND created_at>?2", [user.id, at - 3600]);
  if (Number(misses?.count || 0) >= 10) fail("Too many wrong codes. Try again in an hour.", 429, "too_many");
  const code = cleanCode(body?.code);
  const row = code.length >= 8 ? await first(env, "SELECT * FROM sub_codes WHERE code_hash=?1", [await sha256("code:" + code)]) : null;
  if (!row || row.status !== "unused") {
    await event(env, user.id, user.id, "code_rejected", null);
    fail(row ? "This code was already used." : "That code is not valid.", row ? 409 : 404, "bad_code");
  }
  const claimed = await run(env, "UPDATE sub_codes SET status='used',used_by=?2,used_at=?3 WHERE code_hash=?1 AND status='unused'", [row.code_hash, user.id, at]);
  if (!Number(claimed?.meta?.changes || 0)) fail("This code was already used.", 409, "bad_code");
  await recordPayment(env, { provider: "code", provider_ref: row.code_hash, user_id: user.id, plan_id: row.plan_id, amount_cents: 0, currency: "USD", status: "paid" });
  const added = await applyTime(env, user.id, row.plan_id, row.months, user.id, "Gift code " + row.hint);
  await grantReferralInvites(env, user.id, row.plan_id, row.months, "code:" + row.code_hash, added.paid_until);
  return entitlements(env, await first(env, "SELECT * FROM users WHERE id=?1", [user.id]));
}

/**
 * Records a payment from any provider once (the provider's own reference is
 * unique), then adds the plan's time. Payment webhooks call this.
 */
export async function recordPayment(env, payment) {
  const at = now();
  const result = await run(env, `INSERT OR IGNORE INTO sub_payments(id,user_id,plan_id,provider,provider_ref,amount_cents,currency,status,created_at)
    VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)`, [crypto.randomUUID(), payment.user_id, payment.plan_id, payment.provider, String(payment.provider_ref),
    Math.max(0, Math.floor(Number(payment.amount_cents) || 0)), String(payment.currency || "USD").toUpperCase().slice(0, 3), payment.status, at]);
  return Number(result?.meta?.changes || 0) === 1;
}

/** A paid provider payment: recorded once, then time added. Repeated webhooks change nothing. */
export async function completePayment(env, payment) {
  const fresh = await recordPayment(env, { ...payment, status: "paid" });
  if (!fresh) return { duplicate: true };
  const plan = await getPlan(env, payment.plan_id);
  if (!plan) fail("Unknown plan.", 400);
  const added = await applyTime(env, payment.user_id, plan.id, plan.months, payment.provider, `Payment ${payment.provider}`);
  await grantReferralInvites(env, payment.user_id, plan.id, plan.months, payment.provider + ":" + payment.provider_ref, added.paid_until);
  return added;
}

/* ---------------- Lines: encrypted reseller logins ---------------- */

async function lineKey(env) {
  const raw = String(env.LINE_SECRET_KEY || "");
  let bytes;
  try { bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)); } catch { bytes = new Uint8Array(); }
  if (bytes.length !== 32) fail("Customer lines need the LINE_SECRET_KEY setting (32 random bytes, base64).", 503, "no_line_key");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}
function hasLineKey(env) {
  try { return atob(String(env.LINE_SECRET_KEY || "")).length === 32; } catch { return false; }
}
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export async function sealSecret(env, value) {
  const key = await lineKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(value))));
  return "v1:" + b64(iv) + ":" + b64(data);
}
async function openSecret(env, sealed) {
  const [version, iv, data] = String(sealed).split(":");
  if (version !== "v1") fail("Unsupported line secret.", 500);
  const key = await lineKey(env);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, key, unb64(data))));
}

function httpUrl(value) {
  try { const url = new URL(String(value || "").trim()); return url.protocol === "http:" || url.protocol === "https:" ? url : null; } catch { return null; }
}

/** The playlist and guide addresses a line gives the app. */
async function lineSource(env, line) {
  const secret = await openSecret(env, line.secret);
  if (line.kind === "xtream") {
    const server = String(secret.server).replace(/\/+$/, "");
    const q = `username=${encodeURIComponent(secret.username)}&password=${encodeURIComponent(secret.password)}`;
    return { id: "primary", playlist_url: `${server}/get.php?${q}&type=m3u_plus&output=ts`, epg_url: line.epg_url || `${server}/xmltv.php?${q}` };
  }
  return { id: "primary", playlist_url: secret.playlist_url, epg_url: line.epg_url || "" };
}

/**
 * Supplied channels for this account while subscriptions are on: its own line
 * when it has one, else the shared supplied sources (unless SHARED_SOURCES=off).
 * Returns null to mean "use the shared sources".
 */
export async function subscriptionSources(env, user) {
  const ent = await entitlements(env, user);
  const at = now();
  if (ent.features.includes("supplied_channels")) {
    const line = await first(env, "SELECT * FROM sub_lines WHERE user_id=?1 AND role='customer' AND status='active' AND (expires_at IS NULL OR expires_at>?2) ORDER BY updated_at DESC LIMIT 1", [user.id, at]);
    if (line) return [await lineSource(env, line)];
    if (String(env.SHARED_SOURCES || "").trim().toLowerCase() === "off") fail("Your channels are being set up. Please try again soon.", 503, "line_pending");
    return null;
  }
  if (ent.features.includes("free_channels")) {
    // Free accounts only ever receive a free-tier line, never the paid sources.
    const free = await rows(env, "SELECT * FROM sub_lines WHERE role='free' AND status='active' AND (expires_at IS NULL OR expires_at>?1) ORDER BY created_at,id", [at]);
    if (!free.length) fail("Free channels are unavailable right now.", 503, "free_unavailable");
    // Each account keeps the same free line, and free accounts spread evenly across them.
    const slot = parseInt((await sha256("free-line:" + user.id)).slice(0, 8), 16) % free.length;
    return [await lineSource(env, free[slot])];
  }
  fail("Supplied channels are part of the paid plans.", 403, "plan_required");
}

/* ---------------- Open sign-up (free tier) ---------------- */

export async function openSignup(request, env, helpers) {
  const { safeJson, json, hashPassword, issueSession, publicUser, audit } = helpers;
  if (!subscriptionsEnabled(env) || String(env.OPEN_SIGNUP || "").trim().toLowerCase() !== "on") fail("Route not found.", 404);
  const body = await safeJson(request);
  const username = String(body.username || "").trim().toLowerCase();
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!/^[a-z0-9._-]{3,32}$/.test(username) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("Enter a valid username and email.", 400);
  if (password.length < 8 || password.length > 256) fail("Use a password of 8–256 characters.", 400);
  const at = now();
  const day = Math.floor(at / DAY);
  const ip = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
  const ipHash = await sha256("signup-ip:" + ip.split(",")[0].trim());
  const limit = Math.min(50, Math.max(1, Math.floor(Number(env.SIGNUP_PER_IP_DAY || 3))));
  await run(env, `INSERT INTO sub_signup_limits(ip_hash,day,count) VALUES(?1,?2,1)
    ON CONFLICT(ip_hash,day) DO UPDATE SET count=count+1`, [ipHash, day]);
  const used = await first(env, "SELECT count FROM sub_signup_limits WHERE ip_hash=?1 AND day=?2", [ipHash, day]);
  if (Number(used?.count || 0) > limit) fail("Too many new accounts from this network today. Try again tomorrow.", 429);
  await run(env, "DELETE FROM sub_signup_limits WHERE day<?1", [day - 2]);
  const free = await getPlan(env, "free");
  const id = crypto.randomUUID();
  if (await emailTaken(env, email)) fail("That username or email is already registered.", 409);
  const ef = await emailFields(env, email);
  try {
    await env.DB.batch([
      stmt(env, `INSERT INTO users(id,username,email,password_hash,role,status,max_sessions,created_at,activated_at,expires_at,email_hash)
        VALUES(?1,?2,?3,?4,'user','active',?5,?6,?6,NULL,?7)`, [id, username, ef.stored, await hashPassword(password), free.connections, at, ef.hash]),
      stmt(env, "INSERT INTO sub_accounts(user_id,plan_id,status,started_at,paid_until,updated_at) VALUES(?1,'free','free',?2,NULL,?2)", [id, at]),
    ]);
  } catch (error) {
    if (/UNIQUE constraint failed: users\.(username|email)/i.test(String(error.message))) fail("That username or email is already registered.", 409);
    throw error;
  }
  const user = await first(env, "SELECT * FROM users WHERE id=?1", [id]);
  const issued = await issueSession(env, user, at);
  await audit(env, id, null, "account_signed_up", null);
  await event(env, id, id, "signed_up", null);
  return json({ success: true, token: issued.token, session_expires_at: issued.expiresAt, user: publicUser(user) }, 201);
}

/* ---------------- Owner tools ---------------- */

const PLAN_FIELDS = ["name", "months", "price_cents", "currency", "connections", "profiles", "features", "public", "active", "referral_invites", "referral_months", "extra_invites"];

function checkPlanEdit(body, existing) {
  for (const key of Object.keys(body)) if (!PLAN_FIELDS.includes(key)) fail(`Unsupported field: ${key}`);
  const next = { ...existing, ...body };
  const name = String(next.name || "").trim();
  if (!name || name.length > 40) fail("Plan names need 1–40 characters.");
  const ints = { months: [0, 60], price_cents: [0, 10_000_000], connections: [1, 10], profiles: [1, 8], referral_invites: [0, 10], referral_months: [0, 60], extra_invites: [0, 10] };
  for (const [key, [min, max]] of Object.entries(ints)) if (!Number.isInteger(next[key]) || next[key] < min || next[key] > max) fail(`${key} must be ${min}–${max}.`);
  if (!/^[A-Z]{3}$/.test(String(next.currency))) fail("Currency must be a 3-letter code such as USD.");
  if (!Array.isArray(next.features) || next.features.some((f) => !FEATURES.includes(f))) fail(`Features must be from: ${FEATURES.join(", ")}.`);
  if (existing.id === "free" && (next.months !== 0 || next.price_cents !== 0)) fail("The free tier has no price or length.");
  if (["free", "legacy"].includes(existing.id) && next.referral_invites) fail("Only paid plans can earn Family & Friend invites.");
  if (next.referral_invites && !next.referral_months) fail("Set how many months each Family & Friend invite gives.");
  if (["free", "legacy"].includes(existing.id) && next.extra_invites) fail("Only paid plans can sell extra invites.");
  return { name, months: next.months, price_cents: next.price_cents, currency: next.currency, connections: next.connections, profiles: next.profiles,
    features: Array.from(new Set(next.features)), public: next.public ? 1 : 0, active: next.active ? 1 : 0,
    referral_invites: next.referral_invites, referral_months: next.referral_months, extra_invites: next.extra_invites };
}

function packageOut(row) {
  return row ? { id: row.id, plan_id: row.plan_id, plan_name: row.plan_name || undefined, months: Number(row.months), price_cents: Number(row.price_cents), currency: row.currency, active: Number(row.active) === 1 } : null;
}
function checkPackage(body, existing) {
  for (const key of Object.keys(body)) if (!["plan_id", "months", "price_cents", "currency", "active"].includes(key)) fail(`Unsupported field: ${key}`);
  const next = { plan_id: existing?.plan_id, currency: "USD", active: true, ...existing, ...body };
  if (existing && body.plan_id !== undefined && body.plan_id !== existing.plan_id) fail("A package stays on its plan; add a new one instead.");
  if (!Number.isInteger(next.months) || next.months < 1 || next.months > 60) fail("Months must be 1–60.");
  if (!Number.isInteger(next.price_cents) || next.price_cents < 0 || next.price_cents > 10_000_000) fail("Price must be 0–100,000.00.");
  if (!/^[A-Z]{3}$/.test(String(next.currency))) fail("Currency must be a 3-letter code such as USD.");
  return { plan_id: String(next.plan_id || ""), months: next.months, price_cents: next.price_cents, currency: next.currency, active: next.active ? 1 : 0 };
}

/** Gift codes for a plan (shown once; only hashes are stored). Used by the panel and Mr. Charm. */
export async function createGiftCodes(env, { plan_id, months, count, note }, actorId) {
  const at = now();
  const plan = await getPlan(env, String(plan_id || ""));
  if (!plan || plan.id === "free" || plan.id === "legacy") fail("Choose a paid plan.");
  const length = Number.isInteger(months) ? months : plan.months;
  if (length < 1 || length > 60) fail("Months must be between 1 and 60.");
  const many = Number.isInteger(count) ? count : 1;
  if (many < 1 || many > 100) fail("Make 1–100 codes at a time.");
  const codes = [];
  for (let i = 0; i < many; i++) {
    const code = codeText();
    await run(env, "INSERT INTO sub_codes(code_hash,hint,plan_id,months,status,note,created_by,created_at) VALUES(?1,?2,?3,?4,'unused',?5,?6,?7)",
      [await sha256("code:" + cleanCode(code)), code.slice(-4), plan.id, length, note ? String(note).slice(0, 200) : null, actorId, at]);
    codes.push(code);
  }
  return { codes, plan_id: plan.id, plan_name: plan.name, months: length };
}

function codeText() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const raw = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return raw.match(/.{4}/g).join("-");
}

/** The guide address a playlist names in its first line (#EXTM3U x-tvg-url="..." or url-tvg="..."). */
export async function guideFromPlaylist(env, playlistUrl) {
  try {
    const response = await (env.PLAYLIST_FETCH || fetch)(playlistUrl, { headers: { Range: "bytes=0-4095" }, signal: AbortSignal.timeout(10000) });
    if (!response.ok && response.status !== 206) return null;
    const head = (await response.text()).slice(0, 4096);
    const m = head.match(/#EXTM3U[^\n]*?(?:x-tvg-url|url-tvg)="([^"\s,]+)/i);
    return m ? httpUrl(m[1])?.toString() || null : null;
  } catch { return null; }
}
/** An M3U line saved without a guide gets the one its playlist names, or is refused. */
async function withGuide(env, input) {
  if (input.kind !== "m3u" || input.epg_url) return input;
  const guide = await guideFromPlaylist(env, input.secret.playlist_url);
  if (!guide) fail("This playlist doesn't name a guide. Add its guide (EPG) address too.");
  return { ...input, epg_url: guide };
}

function lineInput(body) {
  const kind = body.kind === "m3u" ? "m3u" : body.kind === "xtream" ? "xtream" : fail("kind must be xtream or m3u.");
  const connections = Number.isInteger(body.connections) ? body.connections : 1;
  if (connections < 1 || connections > 10) fail("connections must be 1–10.");
  const epg = body.epg_url ? httpUrl(body.epg_url) : null;
  if (body.epg_url && !epg) fail("Use an http(s) guide address.");
  let secret;
  if (kind === "xtream") {
    const server = httpUrl(body.server_url);
    if (!server || !String(body.username || "") || !String(body.password || "")) fail("Xtream lines need a server address, username and password.");
    secret = { server: server.origin + server.pathname.replace(/\/+$/, ""), username: String(body.username), password: String(body.password) };
  } else {
    const playlist = httpUrl(body.playlist_url);
    if (!playlist) fail("M3U lines need an http(s) playlist address.");
    // The app only accepts a supplied playlist together with its guide. A missing guide is
    // looked up in the playlist itself (#EXTM3U x-tvg-url="...") before the line is saved.
    secret = { playlist_url: playlist.toString() };
  }
  const expires = body.expires_at === null || body.expires_at === undefined ? null : Math.floor(Number(body.expires_at));
  if (expires !== null && !Number.isFinite(expires)) fail("expires_at must be a Unix time or null.");
  // Something safe to show in the panel: a masked username, or the playlist's host.
  const hint = kind === "xtream"
    ? new URL(secret.server).host + " · " + secret.username.slice(0, 3) + "•••"
    : new URL(secret.playlist_url).host;
  return { kind, secret, hint: hint.slice(0, 120), epg_url: epg ? epg.toString() : null, connections, expires_at: expires,
    label: body.label ? String(body.label).slice(0, 80) : null, reseller_ref: body.reseller_ref ? String(body.reseller_ref).slice(0, 120) : null };
}

const publicLine = (line) => ({ id: line.id, user_id: line.user_id, role: line.role, hint: line.hint, kind: line.kind, epg_url: line.epg_url, connections: Number(line.connections),
  username: line.username || null, status: line.status, reseller_ref: line.reseller_ref, label: line.label, expires_at: line.expires_at === null ? null : Number(line.expires_at),
  created_at: Number(line.created_at), updated_at: Number(line.updated_at) });

/** /admin/subscription* routes. Owner only: these change what people pay for. */
export async function subscriptionsAdmin(request, env, auth, helpers) {
  const { json, safeJson, audit } = helpers;
  if (!auth.isOwner) fail("Only the owner can manage plans, codes and lines.", 403);
  const url = new URL(request.url), path = url.pathname, method = request.method, at = now();
  const done = async (action, userId, details) => { await audit(env, userId || null, auth.user.id, action, null); await event(env, userId || null, auth.user.id, action, details); };

  if (path === "/admin/subscription-summary" && method === "GET") {
    const counts = Object.fromEntries((await rows(env, "SELECT status,COUNT(*) AS count FROM sub_accounts GROUP BY status")).map((r) => [r.status, Number(r.count)]));
    const lineCounts = await rows(env, "SELECT role,status,COUNT(*) AS count,SUM(connections) AS connections FROM sub_lines GROUP BY role,status");
    const notSetUp = await first(env, `SELECT COUNT(*) AS count FROM users u WHERE u.role='user' AND NOT EXISTS(SELECT 1 FROM sub_accounts s WHERE s.user_id=u.id)`);
    return json({ success: true, settings: {
      subscriptions: subscriptionsEnabled(env), open_signup: String(env.OPEN_SIGNUP || "").trim().toLowerCase() === "on",
      line_key: hasLineKey(env), trial_days: trialDays(env), trial_plan: trialPlanId(env),
      shared_sources: String(env.SHARED_SOURCES || "").trim().toLowerCase() !== "off", payment_methods: await paymentMethodNames(env),
    }, accounts: { ...counts, not_checked_in: Number(notSetUp?.count || 0) },
      lines: lineCounts.map((r) => ({ role: r.role, status: r.status, count: Number(r.count), connections: Number(r.connections || 0) })),
      open_tasks: Number((await first(env, "SELECT COUNT(*) AS count FROM sub_line_tasks WHERE status='open'"))?.count || 0),
      unused_codes: Number((await first(env, "SELECT COUNT(*) AS count FROM sub_codes WHERE status='unused'"))?.count || 0),
      expiring7: Number((await first(env, "SELECT COUNT(*) AS count FROM sub_accounts WHERE status IN('trial','active') AND paid_until<=?1", [at + 7 * DAY]))?.count || 0) });
  }
  // Money: totals by month and by way of paying, and every payment as a spreadsheet.
  if (path === "/admin/subscription-money" && method === "GET") {
    const months = Math.min(36, Math.max(1, Math.floor(Number(url.searchParams.get("months") || 12))));
    const since = addMonths(Math.floor(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1) / 1000), -(months - 1));
    const list = await rows(env, `SELECT strftime('%Y-%m',created_at,'unixepoch') AS month,provider,currency,status,COUNT(*) AS count,SUM(amount_cents) AS cents
      FROM sub_payments WHERE created_at>=?1 AND amount_cents>0 GROUP BY month,provider,currency,status ORDER BY month DESC`, [since]);
    const names = Object.fromEntries((await rows(env, "SELECT id,name FROM sub_payment_methods").catch(() => [])).map((m) => [m.id, m.name]));
    const label = (provider) => provider.startsWith("manual:") ? names[provider.slice(7)] || "Manual payment" : provider === "manual" ? "Added by owner" : provider;
    return json({ success: true, since, rows: list.map((r) => ({ month: r.month, method: label(r.provider), currency: r.currency, status: r.status, count: Number(r.count), cents: Number(r.cents || 0) })) });
  }
  if (path === "/admin/subscription-money.csv" && method === "GET") {
    const list = await rows(env, `SELECT p.created_at,u.username,p.plan_id,pl.name AS plan_name,p.provider,p.provider_ref,p.amount_cents,p.currency,p.status
      FROM sub_payments p LEFT JOIN users u ON u.id=p.user_id LEFT JOIN sub_plans pl ON pl.id=p.plan_id ORDER BY p.created_at DESC LIMIT 20000`);
    const names = Object.fromEntries((await rows(env, "SELECT id,name FROM sub_payment_methods").catch(() => [])).map((m) => [m.id, m.name]));
    // Spreadsheet-safe: a cell starting with = + - @ is never run as a formula.
    const cellText = (v) => { let t = String(v ?? ""); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const lines = [["Date (UTC)", "Customer", "Plan", "Paid with", "Reference", "Amount", "Currency", "Status"].join(",")];
    for (const p of list) lines.push([new Date(Number(p.created_at) * 1000).toISOString().replace("T", " ").slice(0, 19), p.username || "(deleted account)", p.plan_name || p.plan_id || "",
      p.provider.startsWith("manual:") ? names[p.provider.slice(7)] || "Manual payment" : p.provider === "code" ? "Gift code" : p.provider,
      p.provider === "code" ? "" : p.provider_ref, (Number(p.amount_cents) / 100).toFixed(2), p.currency, p.status].map(cellText).join(","));
    await audit(env, null, auth.user.id, "payments_exported", String(list.length));
    return new Response("\uFEFF" + lines.join("\r\n") + "\r\n", { headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="Charming-MediaLab-payments-${new Date().toISOString().slice(0, 10)}.csv"`, "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff" } });
  }
  // Recent accounts: everyone created in the last N days (who made them, their old end date,
  // their plan now), as a list or a spreadsheet; then give a tier to the ones the owner picks.
  // The owner's words and discount offer added to plan and trial reminders (app popups and Mr. Charm).
  if (path === "/admin/subscription-reminders" && method === "GET") {
    const offer = await reminderOffer(env);
    let saved = {}; try { saved = JSON.parse((await first(env, "SELECT value FROM sub_settings WHERE key='reminder_offer'"))?.value || "{}") || {}; } catch {}
    const codes = await rows(env, "SELECT code,percent,ends_at FROM sub_discounts WHERE active=1 AND ends_at>?1 ORDER BY created_at DESC LIMIT 100", [at]);
    return json({ success: true, plan_note: offer.plan_note, trial_note: offer.trial_note, discount_code: saved.discount_code || "", offered: offer.discount, codes });
  }
  if (path === "/admin/subscription-reminders" && method === "PUT") {
    const body = await safeJson(request);
    const plan_note = String(body.plan_note || "").trim().slice(0, 400), trial_note = String(body.trial_note || "").trim().slice(0, 400);
    const code = String(body.discount_code || "").trim().toUpperCase();
    if (code && !await first(env, "SELECT code FROM sub_discounts WHERE code=?1 AND active=1 AND ends_at>?2", [code, at])) fail("Pick a discount code that is on and hasn't ended.");
    await run(env, "INSERT INTO sub_settings(key,value) VALUES('reminder_offer',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [JSON.stringify({ plan_note, trial_note, discount_code: code })]);
    await done("reminder_offer_saved", null, { discount_code: code });
    return json({ success: true, offered: (await reminderOffer(env)).discount });
  }
  // Messages to groups of customers through Mr. Charm (owner).
  if (path.startsWith("/admin/subscription-broadcasts")) {
    const result = await broadcastsAdmin(env, path, method, method === "GET" || path.endsWith("/cancel") ? {} : await safeJson(request), auth.user.id);
    if (result) { if (method !== "GET") await done("broadcast_" + (path.endsWith("/cancel") ? "canceled" : "sent"), null, { id: result.id, total: result.total }); return json({ success: true, ...result }, method === "POST" && !path.endsWith("/cancel") ? 201 : 200); }
  }
  // Discount codes (owner).
  if (path.startsWith("/admin/subscription-discounts")) {
    const result = await discountsAdmin(env, path, method, method === "GET" || path.endsWith("/disable") ? {} : await safeJson(request), auth.user.id);
    if (result) { if (method !== "GET") await done("discount_" + (path.endsWith("/disable") ? "disabled" : "created"), null, result); return json({ success: true, ...result }, method === "POST" && !path.endsWith("/disable") ? 201 : 200); }
  }
  // A new plan (package). It starts hidden and off: set it up, then show it.
  if (path === "/admin/subscription-plans" && method === "POST") {
    const body = await safeJson(request);
    const name = String(body.name || "").trim();
    if (!name || name.length > 40) fail("Plan names need 1–40 characters.");
    const top = Number((await first(env, "SELECT MAX(tier) AS t FROM sub_plans WHERE tier<99"))?.t || 0);
    const id = "plan" + Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("");
    await run(env, `INSERT INTO sub_plans(id,name,tier,months,price_cents,currency,connections,profiles,features,public,active,updated_at) VALUES(?1,?2,?3,1,0,'USD',1,1,'["supplied_channels","vod","multiview"]',0,0,?4)`, [id, name, top + 1, at]);
    await done("subscription_plan_added", null, { plan: id, name });
    return json({ success: true, plan: await getPlan(env, id) }, 201);
  }
  // Puts Mr. Charm's command menus in Telegram (customers, admins, owner, group).
  if (path === "/admin/subscription-bot-commands" && method === "POST") {
    const result = await publishCommands(env);
    await done("bot_commands_published", null, result);
    return json({ success: true, ...result });
  }
  // Payments, 30 per page (list or a PDF of one page), and every paid account as one PDF.
  const methodNames = async () => Object.fromEntries((await rows(env, "SELECT id,name FROM sub_payment_methods").catch(() => [])).map((m) => [m.id, m.name]));
  const paidWith = (names, provider) => provider.startsWith("manual:") ? names[provider.slice(7)] || "Manual payment" : provider === "code" ? "Gift code" : provider === "manual" ? "Added by owner" : provider;
  const day = (t) => (t ? new Date(Number(t) * 1000).toISOString().slice(0, 10) : "");
  const cash = (cents, currency) => (currency === "USD" ? "$" : (currency || "") + " ") + (Number(cents) / 100).toFixed(2);
  if ((path === "/admin/subscription-payments" || path === "/admin/subscription-payments.pdf") && method === "GET") {
    const pageSize = 30, total = Number((await first(env, "SELECT COUNT(*) AS n FROM sub_payments WHERE amount_cents>0"))?.n || 0);
    const pages = Math.max(1, Math.ceil(total / pageSize)), page = Math.min(pages, Math.max(1, Math.floor(Number(url.searchParams.get("page") || 1))));
    const list = await rows(env, `SELECT p.created_at,p.provider,p.provider_ref,p.amount_cents,p.currency,p.status,u.username,u.email,pl.name AS plan_name
      FROM sub_payments p LEFT JOIN users u ON u.id=p.user_id LEFT JOIN sub_plans pl ON pl.id=p.plan_id WHERE p.amount_cents>0
      ORDER BY p.created_at DESC,p.id LIMIT ?1 OFFSET ?2`, [pageSize, (page - 1) * pageSize]);
    const names = await methodNames();
    const items = list.map((p) => ({ date: Number(p.created_at), customer: p.username || "(deleted account)", email: p.email || "", plan: p.plan_name || "",
      paid_with: paidWith(names, p.provider), reference: p.provider.startsWith("manual:") ? p.provider_ref : "", amount_cents: Number(p.amount_cents), currency: p.currency, status: p.status }));
    if (path.endsWith(".pdf")) {
      const paidOnPage = items.filter((i) => i.status === "paid");
      return pdfResponse(renderTablePdf({ title: `Payments, page ${page} of ${pages}`, subtitle: `${total} payments in all, 30 per page, newest first. Refunded and reversed payments are marked.`,
        columns: [{ label: "Date", width: 9 }, { label: "Customer", width: 14 }, { label: "Email", width: 20 }, { label: "Plan", width: 13 }, { label: "Paid with", width: 12 },
          { label: "Reference", width: 14 }, { label: "Amount", width: 9, align: "right" }, { label: "Status", width: 9 }],
        rows: items.map((i) => [day(i.date), i.customer, i.email, i.plan, i.paid_with, i.reference, cash(i.amount_cents, i.currency), i.status === "paid" ? "Paid" : i.status]),
        totals: ["", "Page total (paid)", "", "", "", "", cash(paidOnPage.reduce((n, i) => n + i.amount_cents, 0), paidOnPage[0]?.currency || "USD"), ""] }),
        `Charming-MediaLab-payments-page-${page}.pdf`);
    }
    return json({ success: true, page, pages, total, page_size: pageSize, payments: items });
  }
  if (path === "/admin/subscription-paid-accounts.pdf" && method === "GET") {
    const list = await rows(env, `SELECT u.username,u.email,s.status,pl.name AS plan_name,s.paid_until,COUNT(p.id) AS payments,SUM(CASE WHEN p.status='paid' THEN p.amount_cents ELSE 0 END) AS paid_cents,
        MAX(p.currency) AS currency,MAX(p.created_at) AS last_paid
      FROM sub_payments p JOIN users u ON u.id=p.user_id LEFT JOIN sub_accounts s ON s.user_id=u.id LEFT JOIN sub_plans pl ON pl.id=s.plan_id
      WHERE p.amount_cents>0 GROUP BY u.id ORDER BY lower(u.username)`);
    const grand = list.reduce((n, r) => n + Number(r.paid_cents || 0), 0);
    await audit(env, null, auth.user.id, "paid_accounts_exported", String(list.length));
    return pdfResponse(renderTablePdf({ title: "Every paid account", subtitle: `${list.length} accounts that have paid. Totals count paid payments only (not refunded or reversed).`,
      columns: [{ label: "Customer", width: 14 }, { label: "Email", width: 22 }, { label: "Plan now", width: 14 }, { label: "Plan ends", width: 10 }, { label: "Payments", width: 8, align: "right" },
        { label: "Total paid", width: 11, align: "right" }, { label: "Last paid", width: 10 }],
      rows: list.map((r) => [r.username, r.email, r.status === "active" ? r.plan_name : r.status === "legacy" ? "Unlimited" : r.status === "trial" ? "Trial" : "Free", day(r.paid_until), String(r.payments),
        cash(r.paid_cents || 0, r.currency || "USD"), day(r.last_paid)]),
      totals: ["Total", "", "", "", String(list.reduce((n, r) => n + Number(r.payments), 0)), cash(grand, list[0]?.currency || "USD"), ""] }), "Charming-MediaLab-paid-accounts.pdf");
  }
  if ((path === "/admin/subscription-recent" || path === "/admin/subscription-recent.csv" || path === "/admin/subscription-recent.pdf") && method === "GET") {
    const days = Math.min(3650, Math.max(1, Math.floor(Number(url.searchParams.get("days") || 60))));
    const unlimitedOnly = url.searchParams.get("unlimited") === "1";
    const list = await rows(env, `SELECT u.id,u.username,u.email,u.created_at,u.expires_at AS old_end,u.status AS account_status,
        COALESCE(c.username, CASE a.origin WHEN 'referral' THEN 'Family/friend invite' ELSE 'Unknown' END) AS created_by,
        s.status AS plan_status,p.name AS plan_name,s.paid_until,
        EXISTS(SELECT 1 FROM bot_members m WHERE m.account_id=u.id) AS on_telegram
      FROM users u LEFT JOIN admin_user_attribution a ON a.user_id=u.id LEFT JOIN users c ON c.id=a.admin_user_id
      LEFT JOIN sub_accounts s ON s.user_id=u.id LEFT JOIN sub_plans p ON p.id=s.plan_id
      WHERE u.role='user' AND u.created_at>=?1 ${unlimitedOnly ? "AND u.expires_at IS NULL AND (s.status IS NULL OR s.status='legacy')" : ""} ORDER BY u.created_at DESC LIMIT 2000`, [at - days * DAY]);
    const out = list.map((r) => ({ id: r.id, username: r.username, email: r.email, created_at: Number(r.created_at), created_by: r.created_by,
      old_end: r.old_end === null ? null : Number(r.old_end), account_status: r.account_status, on_telegram: Number(r.on_telegram) === 1,
      plan: { status: r.plan_status || "free", name: r.plan_name || "Breadcrumbs", paid_until: r.paid_until === null || r.paid_until === undefined ? null : Number(r.paid_until) } }));
    if (path.endsWith(".pdf")) return pdfResponse(renderTablePdf({ title: `${unlimitedOnly ? "Unlimited accounts" : "Accounts"} created in the last ${days} days`, subtitle: `${out.length} accounts.`,
      columns: [{ label: "Username", width: 16 }, { label: "Email", width: 26 }, { label: "Created", width: 10 }, { label: "Created by", width: 14 }, { label: "Old end date", width: 11 },
        { label: "Plan now", width: 13 }, { label: "Mr. Charm", width: 9 }],
      rows: out.map((r) => [r.username, r.email, new Date(r.created_at * 1000).toISOString().slice(0, 10), r.created_by, r.old_end ? new Date(r.old_end * 1000).toISOString().slice(0, 10) : "Unlimited",
        r.plan.status === "active" ? r.plan.name : r.plan.status === "legacy" ? "Unlimited" : r.plan.status, r.on_telegram ? "Linked" : "No"]) }),
      `Charming-MediaLab-${unlimitedOnly ? "unlimited-" : ""}accounts-last-${days}-days.pdf`);
    if (path.endsWith(".csv")) {
      const cellText = (v) => { let t = String(v ?? ""); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
      const day = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : "");
      const lines = [["Username", "Email", "Created", "Created by", "Old end date", "Plan now", "Plan ends", "On Mr. Charm"].join(",")];
      for (const r of out) lines.push([r.username, r.email, day(r.created_at), r.created_by, day(r.old_end), r.plan.status === "active" ? r.plan.name : r.plan.status, day(r.plan.paid_until), r.on_telegram ? "yes" : "no"].map(cellText).join(","));
      return new Response("\uFEFF" + lines.join("\r\n") + "\r\n", { headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "private, no-store", "Access-Control-Allow-Origin": "*",
        "Content-Disposition": `attachment; filename="Charming-MediaLab-accounts-last-${days}-days.csv"`, "X-Content-Type-Options": "nosniff" } });
    }
    return json({ success: true, days, accounts: out });
  }
  // Give a tier to many accounts at once: for N months, until a date, or until their old end date.
  if (path === "/admin/subscription-bulk" && method === "POST") {
    const body = await safeJson(request);
    const ids = Array.isArray(body.user_ids) ? [...new Set(body.user_ids.map(String))].slice(0, 200) : [];
    if (!ids.length) fail("Tick at least one account.", 400);
    const mode = ["months", "until", "old_end"].includes(body.mode) ? body.mode : fail("Choose how long.", 400);
    const results = [];
    for (const id of ids) {
      try {
        const user = await first(env, "SELECT * FROM users WHERE id=?1 AND role='user'", [id]);
        if (!user) throw Object.assign(new Error("Account not found."), { status: 404 });
        const note = String(body.note || "Given by owner").slice(0, 200);
        let result;
        if (mode === "months") result = await applyTime(env, id, String(body.plan_id || ""), body.months, auth.user.id, note);
        else {
          const until = mode === "until" ? Math.floor(Number(body.paid_until)) : Number(user.expires_at || 0);
          if (mode === "old_end" && !(until > at)) throw Object.assign(new Error("No future end date from before paid plans."), { status: 400 });
          result = await setPlanUntil(env, id, String(body.plan_id || ""), until, auth.user.id, note);
        }
        results.push({ id, username: user.username, ok: true, paid_until: result.paid_until });
      } catch (e) {
        if (!e.status || e.status >= 500) throw e;
        results.push({ id, ok: false, error: e.message });
      }
    }
    await done("plans_given_in_bulk", null, { count: results.filter((r) => r.ok).length, plan: body.plan_id, mode });
    return json({ success: true, results });
  }
  if (path === "/admin/subscription-users" && method === "GET") {
    const q = String(url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 60);
    if (q.length < 2) return json({ success: true, users: [] });
    const pattern = "%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
    // A full email address is found by its fingerprint (emails are stored encrypted).
    return json({ success: true, users: await rows(env, `SELECT u.id,u.username,u.email,s.status,s.plan_id,s.paid_until FROM users u LEFT JOIN sub_accounts s ON s.user_id=u.id
      WHERE u.role='user' AND (lower(u.username) LIKE ?1 ESCAPE '\\' OR lower(u.email) LIKE ?1 ESCAPE '\\' OR (?2 IS NOT NULL AND u.email_hash=?2)) ORDER BY u.username LIMIT 20`, [pattern, await blind(env, normalEmail(q))]) });
  }
  // Extra Family & Friend invite packages (what each costs and how many months the friend gets).
  if (path === "/admin/subscription-invite-packages" && method === "GET")
    return json({ success: true, packages: (await rows(env, "SELECT k.*,p.name AS plan_name FROM sub_invite_packages k LEFT JOIN sub_plans p ON p.id=k.plan_id ORDER BY p.tier,k.months")).map(packageOut) });
  if (path === "/admin/subscription-invite-packages" && method === "POST") {
    const next = checkPackage(await safeJson(request), null);
    if (!await getPlan(env, next.plan_id)) fail("Pick a plan for this package.");
    const id = "pkg" + Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("");
    await run(env, "INSERT INTO sub_invite_packages(id,plan_id,months,price_cents,currency,active,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7)", [id, next.plan_id, next.months, next.price_cents, next.currency, next.active, at]);
    await done("invite_package_added", null, { id, ...next });
    return json({ success: true, package: packageOut(await first(env, "SELECT * FROM sub_invite_packages WHERE id=?1", [id])) }, 201);
  }
  const pkgMatch = path.match(/^\/admin\/subscription-invite-packages\/([a-z0-9_-]{1,32})$/);
  if (pkgMatch && method === "PUT") {
    const existing = await first(env, "SELECT * FROM sub_invite_packages WHERE id=?1", [pkgMatch[1]]);
    if (!existing) fail("Package not found.", 404);
    const next = checkPackage(await safeJson(request), packageOut(existing));
    await run(env, "UPDATE sub_invite_packages SET months=?2,price_cents=?3,currency=?4,active=?5,updated_at=?6 WHERE id=?1", [existing.id, next.months, next.price_cents, next.currency, next.active, at]);
    await done("invite_package_updated", null, { id: existing.id, ...next });
    return json({ success: true, package: packageOut(await first(env, "SELECT * FROM sub_invite_packages WHERE id=?1", [existing.id])) });
  }
  if (path === "/admin/subscription-plans" && method === "GET")
    return json({ success: true, enabled: subscriptionsEnabled(env), features: FEATURES, plans: (await rows(env, "SELECT * FROM sub_plans ORDER BY tier")).map(parsePlan) });
  let match = path.match(/^\/admin\/subscription-plans\/([a-z0-9_-]{1,32})$/);
  if (match && method === "PUT") {
    const existing = await getPlan(env, match[1]);
    if (!existing) fail("Plan not found.", 404);
    const next = checkPlanEdit(await safeJson(request), existing);
    await run(env, `UPDATE sub_plans SET name=?2,months=?3,price_cents=?4,currency=?5,connections=?6,profiles=?7,features=?8,public=?9,active=?10,updated_at=?11,referral_invites=?12,referral_months=?13,extra_invites=?14 WHERE id=?1`,
      [existing.id, next.name, next.months, next.price_cents, next.currency, next.connections, next.profiles, JSON.stringify(next.features), next.public, next.active, at, next.referral_invites, next.referral_months, next.extra_invites]);
    await done("subscription_plan_updated", null, { plan: existing.id });
    return json({ success: true, plan: await getPlan(env, existing.id) });
  }

  if (path === "/admin/subscriptions" && method === "GET") {
    const status = url.searchParams.get("status") || "all";
    const values = [];
    let where = "u.role='user'";
    if (["free", "trial", "active", "legacy"].includes(status)) { values.push(status); where += ` AND s.status=?${values.length}`; }
    else if (status === "expiring7") { values.push(at + 7 * DAY); where += ` AND s.status IN('trial','active') AND s.paid_until<=?${values.length}`; }
    else if (status !== "all") fail("Invalid status filter.");
    const list = await rows(env, `SELECT u.id,u.username,u.email,u.max_sessions,s.status,s.plan_id,p.name AS plan_name,s.paid_until,s.trial_used_at,
      (SELECT COUNT(*) FROM sub_lines l WHERE l.user_id=u.id AND l.status='active') AS active_lines
      ,EXISTS(SELECT 1 FROM bot_members m WHERE m.account_id=u.id AND m.dm_started=1 AND m.blocked=0) AS on_telegram
      FROM users u JOIN sub_accounts s ON s.user_id=u.id JOIN sub_plans p ON p.id=s.plan_id WHERE ${where} ORDER BY s.paid_until IS NULL,s.paid_until LIMIT 500`, values);
    const reminded = await lastReminders(env, list.map((r) => r.id));
    return json({ success: true, subscriptions: list.map((r) => ({ ...r, on_telegram: Number(r.on_telegram) === 1, last_reminder: reminded[r.id] || null })) });
  }
  match = path.match(/^\/admin\/subscriptions\/([^/]+)(?:\/(grant|end|remind|change))?$/);
  if (match) {
    const user = await first(env, "SELECT * FROM users WHERE id=?1 AND role='user'", [match[1]]);
    if (!user) fail("Account not found.", 404);
    if (!match[2] && method === "GET") {
      const account = await ensureAccount(env, user, at);
      return json({ success: true, account, entitlements: await entitlements(env, user),
        lines: (await rows(env, "SELECT * FROM sub_lines WHERE user_id=?1 ORDER BY created_at DESC", [user.id])).map(publicLine),
        payments: await rows(env, "SELECT id,plan_id,provider,amount_cents,currency,status,created_at FROM sub_payments WHERE user_id=?1 ORDER BY created_at DESC LIMIT 50", [user.id]),
        events: await rows(env, "SELECT actor,action,details,created_at FROM sub_events WHERE user_id=?1 ORDER BY id DESC LIMIT 50", [user.id]) });
    }
    if (match[2] === "grant" && method === "POST") {
      const body = await safeJson(request);
      const result = await applyTime(env, user.id, String(body.plan_id || ""), body.months, auth.user.id, String(body.note || "Owner grant").slice(0, 200));
      if (body.amount_cents) await recordPayment(env, { provider: String(body.provider || "manual").slice(0, 30), provider_ref: crypto.randomUUID(), user_id: user.id, plan_id: result.plan_id,
        amount_cents: body.amount_cents, currency: body.currency || "USD", status: "paid" });
      await done("subscription_granted", user.id, result);
      return json({ success: true, ...result });
    }
    if (match[2] === "remind" && method === "POST") {
      await ensureAccount(env, user, at);
      const result = await remindNow(env, user.id, auth.user.id);
      await done("renewal_reminder_sent", user.id, result);
      return json({ success: true, ...result });
    }
    // Fix a mistake or a special case: another plan and/or an exact end date, without a payment.
    if (match[2] === "change" && method === "POST") {
      const body = await safeJson(request);
      const account = await ensureAccount(env, user, at);
      const until = body.paid_until === undefined ? Number(account.paid_until || 0) : Math.floor(Number(body.paid_until));
      const result = await setPlanUntil(env, user.id, body.plan_id === undefined ? account.plan_id : String(body.plan_id), until, auth.user.id, body.note);
      await audit(env, user.id, auth.user.id, "plan_changed", null);
      return json({ success: true, ...result });
    }
    if (match[2] === "end" && method === "POST") {
      await ensureAccount(env, user, at);
      await endPlan(env, user.id, "ended_by_owner", auth.user.id);
      return json({ success: true });
    }
  }

  if (path === "/admin/subscription-codes" && method === "POST") {
    const body = await safeJson(request);
    const made = await createGiftCodes(env, body, auth.user.id);
    await done("subscription_codes_created", null, { plan: made.plan_id, months: made.months, count: made.codes.length });
    // Shown once: only hashes are stored.
    return json({ success: true, codes: made.codes, plan_id: made.plan_id, months: made.months }, 201);
  }
  if (path === "/admin/subscription-codes" && method === "GET")
    return json({ success: true, codes: await rows(env, "SELECT code_hash,hint,plan_id,months,status,note,created_at,used_by,used_at FROM sub_codes ORDER BY created_at DESC LIMIT 500") });
  match = path.match(/^\/admin\/subscription-codes\/([a-f0-9]{64})\/disable$/);
  if (match && method === "POST") {
    const result = await run(env, "UPDATE sub_codes SET status='disabled' WHERE code_hash=?1 AND status='unused'", [match[1]]);
    if (!Number(result?.meta?.changes || 0)) fail("Only unused codes can be disabled.", 409);
    await done("subscription_code_disabled", null, null);
    return json({ success: true });
  }

  if (path === "/admin/subscription-lines" && method === "GET") {
    const userId = url.searchParams.get("user_id");
    const list = userId ? await rows(env, "SELECT l.*,u.username FROM sub_lines l LEFT JOIN users u ON u.id=l.user_id WHERE l.user_id=?1 ORDER BY l.created_at DESC", [userId])
      : await rows(env, "SELECT l.*,u.username FROM sub_lines l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.role='free' DESC,l.created_at DESC LIMIT 500");
    return json({ success: true, lines: list.map(publicLine) });
  }
  if (path === "/admin/subscription-lines" && method === "POST") {
    if (!hasLineKey(env)) fail("Customer lines need the LINE_SECRET_KEY setting (32 random bytes, base64) on the account server.", 412, "no_line_key");
    const body = await safeJson(request);
    const input = await withGuide(env, lineInput(body));
    const freeTier = body.free_tier === true;
    const userId = body.user_id && !freeTier ? String(body.user_id) : null;
    if (userId && !await first(env, "SELECT id FROM users WHERE id=?1 AND role='user'", [userId])) fail("Account not found.", 404);
    const id = crypto.randomUUID();
    await run(env, `INSERT INTO sub_lines(id,user_id,role,kind,hint,secret,epg_url,connections,status,reseller_ref,label,expires_at,created_at,updated_at)
      VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?13)`, [id, userId, freeTier ? "free" : "customer", input.kind, input.hint, await sealSecret(env, input.secret),
      input.epg_url, input.connections, userId || freeTier ? "active" : "spare", input.reseller_ref, input.label, input.expires_at, at]);
    if (userId) await run(env, "UPDATE sub_line_tasks SET status='done',done_at=?2 WHERE user_id=?1 AND action='create' AND status='open'", [userId, at]);
    await done("subscription_line_added", userId, { line: id });
    return json({ success: true, line: publicLine(await first(env, "SELECT * FROM sub_lines WHERE id=?1", [id])) }, 201);
  }
  match = path.match(/^\/admin\/subscription-lines\/([^/]+)$/);
  if (match && method === "DELETE") {
    const line = await first(env, "SELECT * FROM sub_lines WHERE id=?1", [match[1]]);
    if (!line) fail("Line not found.", 404);
    if (line.status === "active") fail("Switch the line off before deleting it.", 409);
    await run(env, "DELETE FROM sub_lines WHERE id=?1", [line.id]);
    await done("subscription_line_deleted", line.user_id, { line: line.id });
    return json({ success: true });
  }
  match = path.match(/^\/admin\/subscription-lines\/([^/]+)\/(assign|disable|enable|free|update)$/);
  if (match && method === "POST") {
    const line = await first(env, "SELECT * FROM sub_lines WHERE id=?1", [match[1]]);
    if (!line) fail("Line not found.", 404);
    const action = match[2];
    if (action === "disable") {
      await run(env, "UPDATE sub_lines SET status='disabled',updated_at=?2 WHERE id=?1", [line.id, at]);
      await done("subscription_line_disabled", line.user_id, { line: line.id });
    } else if (action === "enable") {
      await run(env, "UPDATE sub_lines SET status=?2,updated_at=?3 WHERE id=?1", [line.id, line.user_id || line.role === "free" ? "active" : "spare", at]);
      await done("subscription_line_enabled", line.user_id, { line: line.id });
    } else if (action === "free") {
      const body = await safeJson(request);
      if (body.free === true) await run(env, "UPDATE sub_lines SET role='free',user_id=NULL,status='active',updated_at=?2 WHERE id=?1", [line.id, at]);
      else await run(env, "UPDATE sub_lines SET role='customer',status='spare',updated_at=?2 WHERE id=?1 AND role='free'", [line.id, at]);
      await done(body.free === true ? "subscription_line_made_free" : "subscription_line_free_removed", null, { line: line.id });
    } else if (action === "update") {
      if (!hasLineKey(env)) fail("Customer lines need the LINE_SECRET_KEY setting (32 random bytes, base64) on the account server.", 412, "no_line_key");
      const input = await withGuide(env, lineInput(await safeJson(request)));
      await run(env, `UPDATE sub_lines SET kind=?2,hint=?3,secret=?4,epg_url=?5,connections=?6,reseller_ref=?7,label=?8,expires_at=?9,updated_at=?10 WHERE id=?1`,
        [line.id, input.kind, input.hint, await sealSecret(env, input.secret), input.epg_url, input.connections, input.reseller_ref, input.label, input.expires_at, at]);
      await done("subscription_line_updated", line.user_id, { line: line.id });
    } else {
      const body = await safeJson(request);
      const userId = String(body.user_id || "");
      if (!await first(env, "SELECT id FROM users WHERE id=?1 AND role='user'", [userId])) fail("Account not found.", 404);
      await run(env, "UPDATE sub_lines SET user_id=?2,role='customer',status='active',updated_at=?3 WHERE id=?1", [line.id, userId, at]);
      await run(env, "UPDATE sub_line_tasks SET status='done',done_at=?2 WHERE user_id=?1 AND action='create' AND status='open'", [userId, at]);
      await done("subscription_line_assigned", userId, { line: line.id });
    }
    return json({ success: true, line: publicLine(await first(env, "SELECT * FROM sub_lines WHERE id=?1", [line.id])) });
  }

  if (path === "/admin/subscription-tasks" && method === "GET") {
    const status = url.searchParams.get("status") || "open";
    if (!["open", "done", "canceled"].includes(status)) fail("Invalid status filter.");
    return json({ success: true, tasks: await rows(env, `SELECT t.*,u.username FROM sub_line_tasks t LEFT JOIN users u ON u.id=t.user_id
      WHERE t.status=?1 ORDER BY t.created_at LIMIT 500`, [status]) });
  }
  match = path.match(/^\/admin\/subscription-tasks\/([^/]+)\/(done|cancel)$/);
  if (match && method === "POST") {
    const result = await run(env, "UPDATE sub_line_tasks SET status=?2,done_at=?3 WHERE id=?1 AND status='open'", [match[1], match[2] === "done" ? "done" : "canceled", at]);
    if (!Number(result?.meta?.changes || 0)) fail("Task not found or already closed.", 404);
    return json({ success: true });
  }

  fail("Route not found.", 404);
}
