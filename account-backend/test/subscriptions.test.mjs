import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, PASSWORD, NOW, DAY } from "./fixture.mjs";
import worker from "../worker.js";
import { addMonths, completePayment, sweepSubscriptions } from "../subscriptions.js";

function on(f, extra = {}) {
  Object.assign(f.env, { SUBSCRIPTIONS: "on", OPEN_SIGNUP: "on", LINE_SECRET_KEY: randomBytes(32).toString("base64"), ...extra });
  return f;
}
async function signup(f, name = "free" + Math.random().toString(36).slice(2, 8)) {
  const r = await f.request("/auth/signup", { method: "POST", body: { username: name, email: name + "@example.test", password: PASSWORD } });
  return r;
}

test("with the switch off nothing changes: no plans, no sign-up, shared sources as before", async () => {
  const f = fixture(); f.user("viewer");
  const t = f.token("viewer");
  const ent = await f.request("/me/entitlements", { token: t });
  assert.equal(ent.status, 200); assert.deepEqual(ent.body.entitlements, { enabled: false });
  assert.equal((await f.request("/trial/start", { method: "POST", token: t, body: {} })).status, 404);
  assert.equal((await f.request("/redeem", { method: "POST", token: t, body: { code: "ABCD-EFGH-JKLM" } })).status, 404);
  assert.equal((await signup(f)).status, 404);
  assert.equal((await f.request("/checkout", { method: "POST", token: t, body: {} })).status, 404);
  const access = await f.request("/content/access", { token: t });
  assert.equal(access.status, 200); assert.equal(access.body.content.sources.length, 2);
  assert.equal(await sweepSubscriptions(f.env), 0);
});

test("at switch-on every customer account starts on the free plan; admins keep everything", async () => {
  const f = on(fixture()); f.user("viewer", { created_at: NOW() - 300 * DAY });
  const ent = (await f.request("/me/entitlements", { token: f.token("viewer") })).body.entitlements;
  assert.equal(ent.enabled, true); assert.equal(ent.status, "free"); assert.deepEqual(ent.features, ["free_channels"]);
  assert.equal(ent.trial.available, true, "existing customers can still take the free trial");
  const admin = (await f.request("/me/entitlements", { token: f.ownerToken })).body.entitlements;
  assert.equal(admin.status, "legacy"); assert.ok(admin.features.includes("supplied_channels") && admin.features.includes("vod"));
  assert.equal((await f.request("/content/access", { token: f.ownerToken })).status, 200);
});

test("open sign-up gives the free tier: no supplied channels, one device, and is rate limited", async () => {
  const f = on(fixture());
  const r = await signup(f, "freebie");
  assert.equal(r.status, 201); assert.equal(r.body.user.expires_at, null); assert.equal(r.body.user.max_sessions, 1);
  const ent = (await f.request("/me/entitlements", { token: r.body.token })).body.entitlements;
  assert.equal(ent.status, "free"); assert.deepEqual(ent.features, ["free_channels"]); assert.equal(ent.trial.available, true);
  assert.ok(ent.plans.length >= 6 && ent.plans.every((p) => p.public));
  const access = await f.request("/content/access", { token: r.body.token });
  // No free-tier line set up yet: free accounts get no channels (never the paid ones).
  assert.equal(access.status, 503); assert.equal(access.body.code, "free_unavailable");
  assert.equal((await signup(f, "freebie")).status, 409);
  await signup(f); await signup(f);
  assert.equal((await signup(f)).status, 429, "fourth sign-up from one network on one day");
  assert.equal((await signup(on(fixture(), { OPEN_SIGNUP: "off" }))).status, 404);
});

test("a 7-day trial unlocks paid features once per account and per device, then ends", async () => {
  const f = on(fixture());
  const a = (await signup(f, "triala")).body.token;
  const ent = (await f.request("/trial/start", { method: "POST", token: a, body: { device_id: "tv-1" } })).body.entitlements;
  assert.equal(ent.status, "trial"); assert.ok(ent.features.includes("supplied_channels"));
  assert.ok(Math.abs(ent.paid_until - (NOW() + 7 * DAY)) < 5);
  assert.equal((await f.request("/content/access", { token: a })).status, 200);
  assert.equal((await f.request("/trial/start", { method: "POST", token: a, body: {} })).body.code, "not_free");
  const b = (await signup(f, "trialb")).body.token;
  const again = await f.request("/trial/start", { method: "POST", token: b, body: { device_id: "tv-1" } });
  assert.equal(again.status, 409); assert.equal(again.body.code, "trial_used");
  const tasks = (await f.request("/admin/subscription-tasks", { token: f.ownerToken })).body.tasks;
  assert.equal(tasks.length, 1); assert.equal(tasks[0].action, "create");
  f.db.prepare("UPDATE sub_accounts SET paid_until=? WHERE status='trial'").run(NOW() - 1);
  assert.equal(await sweepSubscriptions(f.env), 1);
  const after = (await f.request("/me/entitlements", { token: a })).body.entitlements;
  assert.equal(after.status, "free"); assert.equal(after.trial.available, false);
  assert.equal((await f.request("/content/access", { token: a })).body.code, "free_unavailable");
});

test("gift codes add stacking time once, wrong codes are limited", async () => {
  const f = on(fixture());
  const made = await f.request("/admin/subscription-codes", { method: "POST", token: f.ownerToken, body: { plan_id: "tier1", count: 2, note: "test" } });
  assert.equal(made.status, 201); assert.equal(made.body.codes.length, 2); assert.equal(made.body.months, 1);
  const listed = await f.request("/admin/subscription-codes", { token: f.ownerToken });
  assert.equal(JSON.stringify(listed.body).includes(made.body.codes[0]), false, "plain codes are never stored");
  const t = (await signup(f, "gifted")).body.token;
  const first = (await f.request("/redeem", { method: "POST", token: t, body: { code: made.body.codes[0].toLowerCase() } })).body.entitlements;
  assert.equal(first.status, "active"); assert.equal(first.plan.id, "tier1");
  assert.equal(first.paid_until, addMonths(NOW(), 1));
  const second = (await f.request("/redeem", { method: "POST", token: t, body: { code: made.body.codes[1] } })).body.entitlements;
  assert.equal(second.paid_until, addMonths(addMonths(NOW(), 1), 1), "time stacks");
  assert.equal((await f.request("/redeem", { method: "POST", token: t, body: { code: made.body.codes[0] } })).status, 409);
  for (let i = 0; i < 9; i++) await f.request("/redeem", { method: "POST", token: t, body: { code: "WRONG-CODE-0000" } });
  assert.equal((await f.request("/redeem", { method: "POST", token: t, body: { code: "WRONG-CODE-0001" } })).status, 429);
});

test("a customer's own line replaces the shared sources; secrets stay encrypted and hidden", async () => {
  const f = on(fixture());
  const signed = await signup(f, "liner"); const t = signed.body.token, id = signed.body.user.id;
  await f.request(`/admin/subscriptions/${id}/grant`, { method: "POST", token: f.ownerToken, body: { plan_id: "tier2", months: 6 } });
  const added = await f.request("/admin/subscription-lines", { method: "POST", token: f.ownerToken,
    body: { user_id: id, kind: "xtream", server_url: "http://line.example.test:8080/", username: "cust1", password: "s3cret!", connections: 2 } });
  assert.equal(added.status, 201); assert.equal(JSON.stringify(added.body).includes("s3cret"), false);
  const stored = f.db.prepare("SELECT secret FROM sub_lines WHERE id=?").get(added.body.line.id).secret;
  assert.ok(stored.startsWith("v1:") && !stored.includes("s3cret"));
  const access = await f.request("/content/access", { token: t });
  assert.equal(access.status, 200); assert.equal(access.body.content.sources.length, 1);
  assert.equal(access.body.content.sources[0].playlist_url, "http://line.example.test:8080/get.php?username=cust1&password=s3cret!&type=m3u_plus&output=ts");
  assert.equal(access.body.content.sources[0].epg_url, "http://line.example.test:8080/xmltv.php?username=cust1&password=s3cret!");
  assert.equal(access.body.content.primary.playlist_url, access.body.content.sources[0].playlist_url);
  await f.request(`/admin/subscriptions/${id}/end`, { method: "POST", token: f.ownerToken });
  assert.equal(f.db.prepare("SELECT status FROM sub_lines WHERE id=?").get(added.body.line.id).status, "disabled");
  assert.equal((await f.request("/content/access", { token: t })).body.code, "free_unavailable");
  const keyless = on(fixture(), { LINE_SECRET_KEY: "" });
  const r = await keyless.request("/admin/subscription-lines", { method: "POST", token: keyless.ownerToken, body: { kind: "m3u", playlist_url: "http://x.example.test/p.m3u", epg_url: "http://x.example.test/epg.xml" } });
  assert.equal(r.status, 412); assert.equal(r.body.code, "no_line_key");
});

test("plans and paid time: device limit follows the plan, payments count once, owner only", async () => {
  const f = on(fixture());
  const signed = await signup(f, "payer"); const id = signed.body.user.id;
  const pay = { provider: "card", provider_ref: "pi_123", user_id: id, plan_id: "tier4", amount_cents: 7000, currency: "usd" };
  const result = await completePayment(f.env, pay);
  assert.equal(result.plan_id, "tier4"); assert.equal(result.paid_until, addMonths(NOW(), 12));
  assert.deepEqual(await completePayment(f.env, pay), { duplicate: true });
  assert.equal(f.db.prepare("SELECT max_sessions FROM users WHERE id=?").get(id).max_sessions, 4);
  const plans = await f.request("/admin/subscription-plans", { token: f.ownerToken });
  assert.equal(plans.body.plans.find((p) => p.id === "tier4").name, "Netflix & Chill");
  const edit = await f.request("/admin/subscription-plans/tier1", { method: "PUT", token: f.ownerToken, body: { price_cents: 1999, features: ["supplied_channels"] } });
  assert.equal(edit.status, 200); assert.equal(edit.body.plan.price_cents, 1999);
  assert.equal((await f.request("/admin/subscription-plans/tier1", { method: "PUT", token: f.ownerToken, body: { features: ["free_money"] } })).status, 400);
  assert.equal((await f.request("/admin/subscription-plans/free", { method: "PUT", token: f.ownerToken, body: { price_cents: 100 } })).status, 400);
  const staff = await f.staff("seller");
  assert.equal((await f.request("/admin/subscription-plans", { token: staff.token })).status, 403);
  const checkout = await f.request("/checkout", { method: "POST", token: signed.body.token, body: { plan_id: "tier1" } });
  assert.equal(checkout.status, 501); assert.equal(checkout.body.code, "payments_not_ready");
});

test("deleting a subscribed account removes its plan and frees its line", async () => {
  const f = on(fixture());
  const signed = await signup(f, "leaver"); const id = signed.body.user.id;
  const line = await f.request("/admin/subscription-lines", { method: "POST", token: f.ownerToken, body: { user_id: id, kind: "m3u", playlist_url: "http://x.example.test/p.m3u", epg_url: "http://x.example.test/epg.xml" } });
  const gone = await f.request("/me", { method: "DELETE", token: signed.body.token, body: { confirmation: "please cancel me", password: PASSWORD } });
  assert.equal(gone.status, 200);
  assert.equal(f.db.prepare("SELECT COUNT(*) c FROM sub_accounts WHERE user_id=?").get(id).c, 0);
  assert.equal(f.db.prepare("SELECT user_id FROM sub_lines WHERE id=?").get(line.body.line.id).user_id, null);
});

test("the scheduled job sweeps due plans only when switched on", async () => {
  const f = on(fixture());
  const signed = await signup(f, "sweeper");
  await f.request(`/admin/subscriptions/${signed.body.user.id}/grant`, { method: "POST", token: f.ownerToken, body: { plan_id: "tier1", months: 3 } });
  f.db.prepare("UPDATE sub_accounts SET paid_until=? WHERE user_id=?").run(NOW() - 10, signed.body.user.id);
  const waits = [];
  await worker.scheduled({}, f.env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.equal(f.db.prepare("SELECT status FROM sub_accounts WHERE user_id=?").get(signed.body.user.id).status, "free");
});

test("free accounts get only the owner's free-tier line(s), spread evenly; paid accounts never get it", async () => {
  const f = on(fixture(), { SIGNUP_PER_IP_DAY: "40" });
  const add = (body) => f.request("/admin/subscription-lines", { method: "POST", token: f.ownerToken, body });
  const one = await add({ free_tier: true, kind: "xtream", server_url: "http://free.example.test", username: "freeone", password: "pw1", connections: 10, label: "Free A" });
  assert.equal(one.status, 201); assert.equal(one.body.line.role, "free"); assert.equal(one.body.line.status, "active"); assert.equal(one.body.line.user_id, null);
  assert.equal(one.body.line.hint, "free.example.test · fre•••");
  const users = [];
  // 24 accounts: the chance all land on one of two lines is about 1 in 8 million.
  for (let i = 0; i < 24; i++) users.push((await signup(f, "freeuser" + i)).body.token);
  for (const t of users) {
    const access = await f.request("/content/access", { token: t });
    assert.equal(access.status, 200); assert.equal(access.body.content.sources.length, 1);
    assert.match(access.body.content.sources[0].playlist_url, /^http:\/\/free\.example\.test\/get\.php\?username=freeone/);
  }
  await add({ free_tier: true, kind: "xtream", server_url: "http://free2.example.test", username: "freetwo", password: "pw2", connections: 10 });
  const hosts = new Set();
  for (const t of users) hosts.add(new URL((await f.request("/content/access", { token: t })).body.content.sources[0].playlist_url).host);
  assert.equal(hosts.size, 2, "free accounts spread across both free lines");
  const again = new URL((await f.request("/content/access", { token: users[0] })).body.content.sources[0].playlist_url).host;
  assert.equal(again, new URL((await f.request("/content/access", { token: users[0] })).body.content.sources[0].playlist_url).host, "each account keeps its line");
  // A paying account gets the paid sources, never a free line.
  const payer = await signup(f, "payer2");
  await f.request(`/admin/subscriptions/${payer.body.user.id}/grant`, { method: "POST", token: f.ownerToken, body: { plan_id: "tier1", months: 3 } });
  const paid = await f.request("/content/access", { token: payer.body.token });
  assert.equal(paid.body.content.sources.length, 2); assert.equal(JSON.stringify(paid.body).includes("free.example.test"), false);
  // Switching the free lines off: free accounts stay signed in with no channels.
  for (const line of (await f.request("/admin/subscription-lines", { token: f.ownerToken })).body.lines.filter((l) => l.role === "free"))
    await f.request(`/admin/subscription-lines/${line.id}/disable`, { method: "POST", token: f.ownerToken });
  const off = await f.request("/content/access", { token: users[0] });
  assert.equal(off.status, 503); assert.equal(off.body.code, "free_unavailable");
  // Lines can be edited, enabled, moved off the free tier, and deleted once off.
  const id = one.body.line.id;
  const updated = await f.request(`/admin/subscription-lines/${id}/update`, { method: "POST", token: f.ownerToken, body: { kind: "m3u", playlist_url: "http://m3u.example.test/free.m3u", epg_url: "http://m3u.example.test/epg.xml", connections: 5 } });
  assert.equal(updated.body.line.hint, "m3u.example.test"); assert.equal(updated.body.line.connections, 5);
  assert.equal((await f.request(`/admin/subscription-lines/${id}/enable`, { method: "POST", token: f.ownerToken })).body.line.status, "active");
  assert.equal((await f.request(`/admin/subscription-lines/${id}`, { method: "DELETE", token: f.ownerToken })).status, 409);
  const unfree = await f.request(`/admin/subscription-lines/${id}/free`, { method: "POST", token: f.ownerToken, body: { free: false } });
  assert.equal(unfree.body.line.role, "customer"); assert.equal(unfree.body.line.status, "spare");
  await f.request(`/admin/subscription-lines/${id}/disable`, { method: "POST", token: f.ownerToken });
  assert.equal((await f.request(`/admin/subscription-lines/${id}`, { method: "DELETE", token: f.ownerToken })).status, 200);
});

test("the owner overview and account search", async () => {
  const f = on(fixture());
  await signup(f, "searchme");
  const summary = await f.request("/admin/subscription-summary", { token: f.ownerToken });
  assert.equal(summary.status, 200); assert.equal(summary.body.settings.subscriptions, true); assert.equal(summary.body.settings.line_key, true);
  assert.equal(summary.body.accounts.free, 1);
  const found = await f.request("/admin/subscription-users?q=searc", { token: f.ownerToken });
  assert.equal(found.body.users.length, 1); assert.equal(found.body.users[0].username, "searchme"); assert.equal(found.body.users[0].status, "free");
  assert.equal((await f.request("/admin/subscription-users?q=%25", { token: f.ownerToken })).body.users.length, 0, "wildcards are literal");
  const staff = await f.staff("seller2");
  assert.equal((await f.request("/admin/subscription-summary", { token: staff.token })).status, 403);
});

test("invite-only: a new invitee starts free with no end date, and time running out never deletes an account", async () => {
  const f = on(fixture(), { OPEN_SIGNUP: "off" });
  const old = f.user("oldmember", { created_at: NOW() - 30 * DAY, expires_at: NOW() + 10 * DAY });
  // Paid plans are switched on now: the existing customer is on the free plan too.
  assert.equal((await f.request("/me/entitlements", { token: f.token("oldmember") })).body.entitlements.status, "free");
  const code = (await f.invite(f.ownerToken, { account_duration_days: 90 })).body.invite.invite_code;
  const reg = await f.request("/auth/register", { method: "POST", body: { invite_code: code, username: "newbie", email: "newbie@example.test", password: PASSWORD } });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.user.expires_at, null, "the plan decides, not the invitation's day count");
  const ent = (await f.request("/me/entitlements", { token: reg.body.token })).body.entitlements;
  assert.equal(ent.status, "free"); assert.equal(ent.trial.available, true);
  assert.equal((await f.request("/auth/signup", { method: "POST", body: { username: "walkin", email: "w@example.test", password: PASSWORD } })).status, 404, "no sign-up without an invite");

  // Their old account end date passes: they stay free and keep the account.
  f.db.prepare("UPDATE users SET expires_at=? WHERE id=?").run(NOW() - 5, old.id);
  await f.request("/me/entitlements", { token: reg.body.token }); // any request runs the clean-up
  const after = f.db.prepare("SELECT u.expires_at,s.status FROM users u JOIN sub_accounts s ON s.user_id=u.id WHERE u.id=?").get(old.id);
  assert.ok(after, "the account still exists"); assert.equal(after.status, "free"); assert.equal(after.expires_at, null);
});

test("with paid plans off, accounts whose time ends are still deleted as before", async () => {
  const f = fixture(); const u = f.user("short", { expires_at: NOW() - 5 });
  f.user("other"); await f.request("/me", { token: f.token("other") });
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM users WHERE id=?").get(u.id).n, 0);
});

test("unlimited accounts keep full access with no end date; Unlimited set later does the same", async () => {
  const f = on(fixture());
  f.user("forever", { created_at: NOW() - 100 * DAY, expires_at: null, max_sessions: 3 });
  f.user("timed", { created_at: NOW() - 100 * DAY, expires_at: NOW() + 20 * DAY });
  const forever = (await f.request("/me/entitlements", { token: f.token("forever") })).body.entitlements;
  assert.equal(forever.status, "legacy"); assert.equal(forever.paid_until, null);
  assert.ok(forever.features.includes("supplied_channels") && forever.features.includes("vod"));
  assert.equal(f.db.prepare("SELECT max_sessions FROM users WHERE username='forever'").get().max_sessions, 3, "device limit unchanged");
  assert.equal((await f.request("/me/entitlements", { token: f.token("timed") })).body.entitlements.status, "free");

  // A new invitee has no end date either, but is never treated as unlimited.
  const code = (await f.invite(f.ownerToken, { account_duration_days: 30 })).body.invite.invite_code;
  const reg = await f.request("/auth/register", { method: "POST", body: { invite_code: code, username: "fresh", email: "fresh@example.test", password: PASSWORD } });
  assert.equal((await f.request("/me/entitlements", { token: reg.body.token })).body.entitlements.status, "free");

  // The owner sets a customer to Unlimited after launch.
  assert.equal((await f.request("/admin/users/" + reg.body.user.id, { method: "PATCH", token: f.ownerToken, body: { expires_at: null } })).status, 200);
  const after = (await f.request("/me/entitlements", { token: reg.body.token })).body.entitlements;
  assert.equal(after.status, "legacy"); assert.equal(after.paid_until, null);
});

test("an M3U free line without a guide address uses the guide its playlist names", async () => {
  const f = on(fixture());
  f.env.PLAYLIST_FETCH = async () => new Response('#EXTM3U x-tvg-url="https://dearbulut.github.io/iptv/epg/us.xml.gz"\n#EXTINF:-1,Channel\nhttps://example.test/1.m3u8\n', { status: 206 });
  const r = await f.request("/admin/subscription-lines", { method: "POST", token: f.ownerToken, body: { free_tier: true, kind: "m3u", playlist_url: "https://dearbulut.github.io/iptv/playlists/country/us.m3u", connections: 10, label: "Free US" } });
  assert.equal(r.status, 201); assert.equal(r.body.line.epg_url, "https://dearbulut.github.io/iptv/epg/us.xml.gz");
  f.env.PLAYLIST_FETCH = async () => new Response("#EXTM3U\n#EXTINF:-1,X\nhttps://example.test/x.m3u8\n");
  const none = await f.request("/admin/subscription-lines", { method: "POST", token: f.ownerToken, body: { free_tier: true, kind: "m3u", playlist_url: "https://example.test/list.m3u", connections: 1 } });
  assert.equal(none.status, 400); assert.match(none.body.error, /doesn't name a guide/);
  const plans = (await f.request("/admin/subscription-plans", { token: f.ownerToken })).body.plans;
  assert.deepEqual(plans.filter((p) => p.tier > 0 && p.tier < 9).map((p) => [p.id, p.months, p.price_cents]),
    [["tier1", 1, 1000], ["tier2", 3, 2400], ["tier3", 9, 6500], ["tier4", 12, 7500], ["tier5", 24, 11500]]);
});
