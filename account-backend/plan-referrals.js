// Family & Friend invites with paid plans (only while SUBSCRIPTIONS=on).
//
// Buying a plan that rewards invites (by default the 12-month plan: 1 invite,
// the 2-year plan: 2) gives the customer that many invites. Each one, once
// a friend registers with it, gives the friend a set number of months (7 / 12
// by default) on the SAME plan the invite was earned from; after that the
// friend is on the free plan unless they buy one.
//
// - Invites come only with a real purchase (approved invoice, provider payment,
//   gift code) of the full plan length, never with time the owner gives by hand.
// - Used invites are not replaced until the next qualifying purchase.
// - Unused invites last until the end of the plan time that earned them.
// - A generated code is valid 7 days; if nobody uses it, the invite comes back.
// - A reversed payment takes back the unused invites it earned.
//
// - A FREE invite (included with the plan) uses one of the inviter's devices while
//   the friend's invited plan lasts; extra invites the customer BUYS (packages,
//   a set number per billing cycle) use none.
// - Every invited plan (free or bought) lasts only while the inviter keeps an
//   active plan at the same tier or higher; otherwise the friend goes to the free
//   plan (subscriptions.js enforceInvitees). A friend who buys a plan of their own
//   is no longer tied to the inviter.
//
// The app's existing Family & Friend Invites screen reads this through the same
// /referrals routes (with mode "plan").

import { addMonths, endPlan, getPlan, refreshConnections, setPlanUntil, subscriptionsEnabled } from "./subscriptions.js";

const DAY = 86400, CODE_DAYS = 7;
const now = () => Math.floor(Date.now() / 1000);
const stmt = (env, sql, values = []) => (values.length ? env.DB.prepare(sql).bind(...values) : env.DB.prepare(sql));
const first = (env, sql, values = []) => stmt(env, sql, values).first();
const rows = async (env, sql, values = []) => ((await stmt(env, sql, values).all()).results || []);
const run = (env, sql, values = []) => stmt(env, sql, values).run();
const fail = (message, status = 400, code) => { throw Object.assign(new Error(message), { status, code }); };
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";


/** After a qualifying purchase: add the plan's invites, valid until the plan time ends. */
export async function grantReferralInvites(env, userId, planId, months, sourceRef, paidUntil) {
  if (!subscriptionsEnabled(env)) return 0;
  const plan = await getPlan(env, planId);
  if (!plan || !plan.referral_invites || !plan.referral_months || Number(months) < plan.months) return 0;
  const at = now();
  for (let i = 0; i < plan.referral_invites; i++)
    await run(env, `INSERT INTO sub_referrals(id,owner_user_id,source_ref,plan_id,months,status,granted_at,valid_until,kind) VALUES(?1,?2,?3,?4,?5,'available',?6,?7,'free')`,
      [crypto.randomUUID(), userId, String(sourceRef).slice(0, 120), plan.id, plan.referral_months, at, Number(paidUntil)]);
  return plan.referral_invites;
}

/**
 * A reversed payment takes back the invites it earned that nobody has used yet.
 * For a bought invite (endFriends) a friend already using it goes to the free plan too.
 */
export async function revokeReferralInvites(env, sourceRef, { endFriends = false } = {}) {
  await run(env, "UPDATE sub_referrals SET status='revoked',invite_code=NULL WHERE source_ref=?1 AND status IN('available','unused')", [String(sourceRef)]);
  if (!endFriends) return;
  const used = await rows(env, "SELECT r.redeemed_by FROM sub_referrals r JOIN sub_accounts f ON f.user_id=r.redeemed_by AND f.via_referral=r.id WHERE r.source_ref=?1 AND r.status='active'", [String(sourceRef)]);
  for (const row of used) await endPlan(env, row.redeemed_by, "payment_reversed");
}

/* ---------------- Extra invites customers buy ---------------- */

/** The customer's billing cycle: their last qualifying purchase (the one that gave free invites), else the plan start. */
async function cycleRef(env, userId) {
  const granted = await first(env, "SELECT source_ref FROM sub_referrals WHERE owner_user_id=?1 AND kind='free' ORDER BY granted_at DESC,rowid DESC LIMIT 1", [userId]);
  if (granted) return "plan:" + granted.source_ref;
  const account = await first(env, "SELECT started_at FROM sub_accounts WHERE user_id=?1", [userId]);
  return "start:" + Number(account?.started_at || 0);
}

/**
 * The extra invite packages this customer can buy now. Only customers on an
 * active plan of their own that sells extra invites, a set number per billing
 * cycle (open and paid invoices for invites count, so no one can get extra).
 */
export async function invitePackagesFor(env, user, { excludeOrderId = null } = {}) {
  const none = (reason) => ({ per_cycle: 0, used: 0, remaining: 0, packages: [], reason });
  if (!subscriptionsEnabled(env) || user.role !== "user") return none("");
  const at = now();
  const account = await first(env, "SELECT * FROM sub_accounts WHERE user_id=?1", [user.id]);
  const plan = account ? await getPlan(env, account.plan_id) : null;
  if (!account || account.status !== "active" || !plan || !plan.extra_invites || (account.paid_until !== null && Number(account.paid_until) <= at))
    return none("Extra Family & Friend invites come with the 12-month and 2-year plans.");
  if (account.via_referral) return none("Your plan comes from a Family & Friend invite. Get a plan of your own to buy invites.");
  const cycle = await cycleRef(env, user.id);
  const bought = await first(env, "SELECT COUNT(*) AS n FROM sub_referrals WHERE owner_user_id=?1 AND kind='bought' AND cycle_ref=?2 AND status<>'revoked'", [user.id, cycle]);
  // Invoices for extra invites still waiting count too, so nobody can get more than the plan allows.
  const pending = await first(env, "SELECT COUNT(*) AS n FROM sub_orders WHERE user_id=?1 AND kind='invite' AND status IN('open','submitted') AND expires_at>?2 AND id<>COALESCE(?3,'')", [user.id, at, excludeOrderId]);
  const used = Number(bought?.n || 0) + Number(pending?.n || 0);
  const packages = (await rows(env, "SELECT * FROM sub_invite_packages WHERE plan_id=?1 AND active=1 ORDER BY months", [plan.id]))
    .map((p) => ({ id: p.id, months: Number(p.months), price_cents: Number(p.price_cents), currency: p.currency, plan_name: plan.name }));
  const remaining = Math.max(0, plan.extra_invites - used);
  return { per_cycle: plan.extra_invites, used, remaining, packages: remaining ? packages : [], plan_name: plan.name,
    reason: remaining ? "" : "You've bought this billing cycle's extra invites. More become available when you renew." };
}

/** Checks a package can be bought now (used when the invoice is made and again when it is approved). */
export async function checkInvitePurchase(env, user, packageId, options = {}) {
  const offer = await invitePackagesFor(env, user, options);
  const pkg = offer.packages.find((p) => p.id === String(packageId || ""));
  if (!pkg) fail(offer.reason || "That invite package isn't available.", 409, "invite_unavailable");
  return pkg;
}

/** After an extra invite's invoice is approved: one invite, valid until the buyer's plan time ends. */
export async function grantBoughtInvite(env, order) {
  const account = await first(env, "SELECT * FROM sub_accounts WHERE user_id=?1", [order.user_id]);
  const id = crypto.randomUUID();
  await run(env, `INSERT INTO sub_referrals(id,owner_user_id,source_ref,plan_id,months,status,granted_at,valid_until,kind,cycle_ref) VALUES(?1,?2,?3,?4,?5,'available',?6,?7,'bought',?8)`,
    [id, order.user_id, order.reference, account?.plan_id || order.plan_id, Number(order.months), now(), Number(account?.paid_until || now()), await cycleRef(env, order.user_id)]);
  return { invite_id: id, paid_until: account?.paid_until === null || account?.paid_until === undefined ? null : Number(account.paid_until) };
}

/** Expired codes return; invites past their plan time end. */
async function tidy(env, userId, at) {
  await run(env, "UPDATE sub_referrals SET status='available',invite_code=NULL,code_created_at=NULL,code_expires_at=NULL WHERE owner_user_id=?1 AND status='unused' AND code_expires_at<=?2 AND valid_until>?2", [userId, at]);
  await run(env, "UPDATE sub_referrals SET status='expired',invite_code=NULL WHERE owner_user_id=?1 AND status IN('available','unused') AND valid_until<=?2", [userId, at]);
}

/** The same shape as the older referral summary, so the app's screen keeps working. */
export async function planReferralSummary(env, user) {
  const at = now();
  await tidy(env, user.id, at);
  const list = await rows(env, `SELECT r.*,f.username AS friend_name,s.paid_until AS friend_until,(s.via_referral=r.id) AS friend_linked FROM sub_referrals r LEFT JOIN users f ON f.id=r.redeemed_by
    LEFT JOIN sub_accounts s ON s.user_id=r.redeemed_by WHERE r.owner_user_id=?1 AND r.status<>'revoked' AND r.hidden=0 ORDER BY r.granted_at DESC LIMIT 50`, [user.id]);
  const live = list.filter((r) => ["available", "unused"].includes(r.status));
  const available = live.filter((r) => r.status === "available").length;
  const current = list.filter((r) => r.valid_until > at || r.status === "active");
  // The friend gets the tier the invite was earned from.
  const friendPlan = live[0] ? await getPlan(env, live[0].plan_id) : null;
  const months = live[0]?.months || null;
  const invitations = list.filter((r) => r.status !== "available").map((r) => {
    const ended = r.status === "ended" || (r.status === "active" && (!r.friend_until || Number(r.friend_until) <= at));
    return { id: r.id, kind: r.kind || "free", invite_code: r.invite_code || "", status: r.status === "unused" ? "unused" : ["active", "ended"].includes(r.status) ? (ended ? "account_expired" : "active") : "code_expired",
      network_slot_number: null, created_at: Number(r.code_created_at || r.granted_at), expires_at: Number(r.code_expires_at || r.valid_until),
      redeemed_at: r.redeemed_at === null ? null : Number(r.redeemed_at), ended_at: r.status === "ended" ? Number(r.ended_at || at) : ended ? Number(r.friend_until || at) : r.status === "expired" ? Number(r.valid_until) : null,
      end_reason: r.end_reason || null, account_expires_at: r.status === "active" && r.friend_until ? Number(r.friend_until) : null, friend: r.friend_name || null, months: Number(r.months) };
  });
  const extra = await invitePackagesFor(env, user);
  return {
    mode: "plan",
    // Free invites in use share the customer's devices (one each); bought ones don't.
    devices_shared: list.filter((r) => r.status === "active" && r.kind !== "bought" && Number(r.friend_linked) === 1).length,
    available_free: live.filter((r) => r.status === "available" && r.kind !== "bought").length,
    available_bought: live.filter((r) => r.status === "available" && r.kind === "bought").length,
    extra_invites: extra,
    limit: current.length, active_limit: current.length, available, used: list.filter((r) => ["active", "ended"].includes(r.status)).length,
    active: live.filter((r) => r.status === "unused").length, active_accounts: invitations.filter((i) => i.status === "active").length,
    occupied: 0, network_available: available, cycle_started_at: Number(current[0]?.granted_at || 0), renews_at: Number(live[0]?.valid_until || 0),
    reward_months: months, friend_plan: friendPlan?.name || null,
    ...(live.length ? {} : { generation_disabled_reason: "Family & Friend invites come with the 12-month and 2-year plans: 1 free invite with 12 months (7 months for a friend), 2 with 2 years (12 months each), and you can buy extra ones. Buy or renew one of those plans to get invites." }),
    invitations,
  };
}

/** "Generate Invite": turn one available invite into a code for a friend (kind "free" or "bought"; free first by default). */
export async function createPlanReferral(env, user, body = {}) {
  const at = now();
  await tidy(env, user.id, at);
  const kind = ["free", "bought"].includes(body?.kind) ? body.kind : null;
  const credit = await first(env, `SELECT * FROM sub_referrals WHERE owner_user_id=?1 AND status='available' AND valid_until>?2 AND (?3 IS NULL OR kind=?3)
    ORDER BY CASE kind WHEN 'free' THEN 0 ELSE 1 END,valid_until LIMIT 1`, [user.id, at, kind]);
  if (!credit) fail("You have no invites available right now. They come with 12-month and 2-year plans.", 409);
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = "FRIEND-" + Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => ALPHABET[b % 32]).join("").replace(/(.{5})/, "$1-");
    const result = await run(env, `UPDATE sub_referrals SET status='unused',invite_code=?2,code_created_at=?3,code_expires_at=?4 WHERE id=?1 AND status='available'
      AND NOT EXISTS(SELECT 1 FROM sub_referrals WHERE invite_code=?2)`, [credit.id, code, at, Math.min(at + CODE_DAYS * DAY, Number(credit.valid_until))]);
    if (Number(result?.meta?.changes || 0)) return { id: credit.id, invite_code: code, status: "unused", created_at: at, expires_at: Math.min(at + CODE_DAYS * DAY, Number(credit.valid_until)), months: Number(credit.months) };
  }
  fail("Could not make a code right now. Try again.", 503);
}

/** Remove an ended invite from the list (the history stays for the owner). */
export async function hidePlanReferral(env, user, id) {
  const result = await run(env, "UPDATE sub_referrals SET hidden=1 WHERE id=?1 AND owner_user_id=?2 AND status IN('active','expired')", [id, user.id]);
  if (!Number(result?.meta?.changes || 0)) fail("Only ended invites can be removed.", 409);
}

/** Is this a friend code? Used by registration before it creates the account. */
export async function findPlanReferral(env, code) {
  if (!subscriptionsEnabled(env) || !/^FRIEND-/.test(code)) return null;
  const at = now();
  const r = await first(env, "SELECT * FROM sub_referrals WHERE invite_code=?1", [code]);
  if (!r || r.status !== "unused") return { error: "This invitation is no longer available.", status: 409 };
  if (Number(r.code_expires_at) <= at || Number(r.valid_until) <= at) return { error: "This invitation has expired.", status: 410 };
  return { referral: r };
}

/** After the friend's account exists: claim the code and give the friend their days. */
export async function redeemPlanReferral(env, referral, friendId) {
  const at = now();
  const claimed = await run(env, "UPDATE sub_referrals SET status='active',redeemed_by=?2,redeemed_at=?3,invite_code=NULL WHERE id=?1 AND status='unused'", [referral.id, friendId, at]);
  if (!Number(claimed?.meta?.changes || 0)) return false;
  // The friend's time: the invite's months on the same tier, tied to this invite (one device, follows
  // the inviter's plan). It never earns invites itself (not a purchase).
  await setPlanUntil(env, friendId, referral.plan_id, addMonths(at, Number(referral.months)), referral.owner_user_id, "Friend invite", { viaReferral: referral.id });
  // A free invite now uses one of the inviter's devices.
  if ((referral.kind || "free") === "free") await refreshConnections(env, referral.owner_user_id);
  return true;
}
