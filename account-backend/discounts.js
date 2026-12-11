// Discount codes: percent off an invoice, for a limited time, for some or all plans.
//
// Two kinds:
//   - a shared code the owner names (SPRING20), with an optional total use limit;
//   - one-time codes the panel generates (SAVE-7K3Q-PX2M), each good for one use.
//
// Abuse protection:
//   1. One use per account: the same customer can never use a code twice.
//   2. The use limit counts unpaid and being-checked invoices too (a reservation),
//      so a one-time code cannot be put on several invoices at once.
//   3. Approving re-checks both rules, so a code can never be paid out twice.
//   4. End dates, plan limits and "Switch off".

const now = () => Math.floor(Date.now() / 1000);
const stmt = (env, sql, values = []) => (values.length ? env.DB.prepare(sql).bind(...values) : env.DB.prepare(sql));
const first = (env, sql, values = []) => stmt(env, sql, values).first();
const rows = async (env, sql, values = []) => ((await stmt(env, sql, values).all()).results || []);
const run = (env, sql, values = []) => stmt(env, sql, values).run();
const fail = (message, status = 400, code) => { throw Object.assign(new Error(message), { status, code }); };
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const cleanDiscount = (value) => String(value || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24);
export const discounted = (cents, percent) => Math.max(0, Math.round(Number(cents) * (100 - Number(percent)) / 100));

async function loadValid(env, key, planId) {
  const d = await first(env, "SELECT * FROM sub_discounts WHERE code=?1", [key]);
  const at = now();
  if (!d || !Number(d.active)) fail("That discount code isn't valid.", 400, "bad_discount");
  if (at < Number(d.starts_at)) fail("That discount code isn't active yet.", 400, "bad_discount");
  if (at >= Number(d.ends_at)) fail("That discount code has ended.", 400, "bad_discount");
  let plans = []; try { plans = JSON.parse(d.plan_ids || "[]"); } catch {}
  if (plans.length && !plans.includes(planId)) fail("That discount code doesn't apply to this plan.", 400, "bad_discount");
  return d;
}

/** For a new invoice: the discount, or a clear reason it can't be used. */
export async function checkDiscount(env, code, planId, userId) {
  const key = cleanDiscount(code);
  if (!key) return null;
  const d = await loadValid(env, key, planId);
  // 1. One use per account (a paid or being-checked invoice with this code).
  if (await first(env, "SELECT 1 AS x FROM sub_orders WHERE user_id=?1 AND discount_code=?2 AND status IN('submitted','approved') LIMIT 1", [userId, key]))
    fail("You've already used this discount code.", 400, "bad_discount");
  // 2. The limit counts other people's unpaid and being-checked invoices too.
  if (Number(d.max_uses)) {
    const taken = await first(env, "SELECT COUNT(*) AS n FROM sub_orders WHERE discount_code=?1 AND user_id<>?2 AND status IN('open','submitted','approved')", [key, userId]);
    if (Number(taken?.n || 0) >= Number(d.max_uses)) fail("That discount code has been used up.", 400, "bad_discount");
  }
  return { code: d.code, percent: Number(d.percent) };
}

/** 3. At approval: never pay out a code twice for one account, or past its limit. */
export async function checkDiscountAtApproval(env, order) {
  if (!order.discount_code) return;
  const d = await first(env, "SELECT * FROM sub_discounts WHERE code=?1", [order.discount_code]);
  if (!d) return;
  if (await first(env, "SELECT 1 AS x FROM sub_orders WHERE user_id=?1 AND discount_code=?2 AND status='approved' AND id<>?3 LIMIT 1", [order.user_id, order.discount_code, order.id]))
    fail(`This customer already used discount ${order.discount_code} on an approved payment. Reject this invoice instead.`, 409, "discount_reused");
  if (Number(d.max_uses)) {
    const used = await first(env, "SELECT COUNT(*) AS n FROM sub_orders WHERE discount_code=?1 AND status='approved' AND id<>?2", [order.discount_code, order.id]);
    if (Number(used?.n || 0) >= Number(d.max_uses)) fail(`Discount ${order.discount_code} is already used up. Reject this invoice instead.`, 409, "discount_used_up");
  }
}

/** Counted once an invoice with the code is approved (for the panel's "Used" column). */
export async function useDiscount(env, code) {
  if (code) await run(env, "UPDATE sub_discounts SET uses=uses+1 WHERE code=?1", [code]);
}

function oneTimeCode(prefix) {
  const part = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => ALPHABET[b % 32]).join("");
  return (prefix ? prefix + "-" : "SAVE-") + part() + "-" + part();
}

/** Owner: list, create (a named code, or a batch of one-time codes), switch off. */
export async function discountsAdmin(env, path, method, body, actorId) {
  if (path === "/admin/subscription-discounts" && method === "GET")
    return { discounts: (await rows(env, "SELECT * FROM sub_discounts ORDER BY created_at DESC LIMIT 300")).map((d) => ({ ...d, plan_ids: JSON.parse(d.plan_ids || "[]"), active: Number(d.active) === 1 })) };
  if (path === "/admin/subscription-discounts" && method === "POST") {
    const percent = Math.floor(Number(body.percent));
    if (!Number.isInteger(percent) || percent < 1 || percent > 90) fail("Percent off must be 1 to 90.");
    const days = Math.floor(Number(body.days));
    if (!Number.isInteger(days) || days < 1 || days > 365) fail("Choose how many days it lasts (1 to 365).");
    const plans = Array.isArray(body.plan_ids) ? body.plan_ids.map(String).filter((p) => /^[a-z0-9_-]{1,32}$/.test(p)).slice(0, 20) : [];
    const at = now(), ends = at + days * 86400, note = String(body.note || "").slice(0, 200);
    const insert = (code, maxUses) => run(env, "INSERT OR IGNORE INTO sub_discounts(code,percent,plan_ids,starts_at,ends_at,max_uses,active,note,created_by,created_at) VALUES(?1,?2,?3,?4,?5,?6,1,?7,?8,?4)",
      [code, percent, JSON.stringify(plans), at, ends, maxUses, note, actorId]);
    // A batch of one-time codes, each good for one use.
    const count = body.one_time ? Math.floor(Number(body.count || 1)) : 0;
    if (body.one_time) {
      if (!Number.isInteger(count) || count < 1 || count > 200) fail("Make 1 to 200 one-time codes at a time.");
      const prefix = cleanDiscount(body.prefix || "").replace(/-/g, "").slice(0, 8);
      const codes = [];
      while (codes.length < count) {
        const code = oneTimeCode(prefix);
        if (Number((await insert(code, 1))?.meta?.changes || 0)) codes.push(code);
      }
      return { codes, percent, ends_at: ends, one_time: true };
    }
    const code = cleanDiscount(body.code);
    if (code.length < 3) fail("Codes need 3 to 24 letters or numbers.");
    const maxUses = body.max_uses === undefined || body.max_uses === "" ? 0 : Math.floor(Number(body.max_uses));
    if (!Number.isInteger(maxUses) || maxUses < 0 || maxUses > 100000) fail("Use limit must be 0 (no limit) to 100000.");
    const r = await insert(code, maxUses);
    if (!Number(r?.meta?.changes || 0)) fail("That code already exists. Pick another.", 409);
    return { code, percent, ends_at: ends };
  }
  const m = path.match(/^\/admin\/subscription-discounts\/([A-Z0-9_-]{1,24})\/disable$/);
  if (m && method === "POST") { await run(env, "UPDATE sub_discounts SET active=0 WHERE code=?1", [m[1]]); return { code: m[1] }; }
  return null;
}
