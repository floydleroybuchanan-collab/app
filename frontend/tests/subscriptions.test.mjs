import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const text = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const ent = await import("../src/core/entitlements.ts");
const now = () => Math.floor(Date.now() / 1000);

test("with paid plans switched off (or an older service) everything stays unlocked", () => {
  for (const raw of [{ enabled: false }, null, undefined, "nonsense"]) {
    const value = ent.sanitizeEntitlements(raw);
    for (const feature of ent.PLAN_FEATURES) assert.equal(ent.canUse(value, feature), true);
    assert.equal(ent.profileLimit(value, 5), 5);
  }
});

test("the free plan locks paid features; a paid plan unlocks only its own", () => {
  const free = ent.sanitizeEntitlements({ enabled: true, status: "free", features: [], profiles: 1, connections: 1, checked_at: now() });
  assert.equal(ent.canUse(free, "vod"), false);
  assert.equal(ent.canUse(free, "supplied_channels"), false);
  assert.equal(ent.profileLimit(free, 5), 1);
  const paid = ent.sanitizeEntitlements({ enabled: true, status: "active", features: ["vod", "supplied_channels", "hack"], profiles: 3, paid_until: now() + 999, checked_at: now() });
  assert.deepEqual(paid.features, ["vod", "supplied_channels"]);
  assert.equal(ent.canUse(paid, "vod"), true);
  assert.equal(ent.canUse(paid, "multiview"), false);
  assert.equal(ent.profileLimit(paid, 5), 3);
});

test("an ended plan or a cache older than the 48-hour grace keeps only free features", () => {
  const ended = ent.sanitizeEntitlements({ enabled: true, status: "trial", features: ["vod"], profiles: 3, paid_until: now() - 5, checked_at: now() });
  assert.equal(ent.canUse(ended, "vod"), false);
  assert.equal(ent.profileLimit(ended, 5), 1);
  const stale = ent.sanitizeEntitlements({ enabled: true, status: "active", features: ["vod"], profiles: 3, paid_until: null, checked_at: now() - ent.OFFLINE_GRACE_SECONDS - 60 });
  assert.equal(ent.canUse(stale, "vod"), false);
  const fresh = ent.sanitizeEntitlements({ enabled: true, status: "legacy", features: ["vod"], paid_until: null, checked_at: now() - 3600 });
  assert.equal(ent.canUse(fresh, "vod"), true);
});

test("a plan without channels keeps the viewer signed in instead of signing them out", async () => {
  const auth = await text("src/auth/AuthContext.tsx");
  assert.match(auth, /if \(status === 403 && content\.data\.code === "plan_required"\) return "locked";/);
  assert.match(auth, /if \(status === 503 && \(content\.data\.code === "line_pending" \|\| content\.data\.code === "free_unavailable"\)\) return "pending";/);
  // Only a real revoke signs out; every content check goes through contentOutcome.
  assert.equal((auth.match(/const outcome = contentOutcome\(content\);/g) || []).length, 4);
  assert.doesNotMatch(auth, /content\.response\?\.status === 401 \|\| content\.response\?\.status === 403/);
  // An older service without /me/entitlements leaves everything unlocked.
  assert.match(auth, /if \(result\.response\?\.status === 404\) \{ applyEntitlements\(UNRESTRICTED\); return; \}/);
});

test("Video OnDemand, Multiview and extra profiles follow the plan; Plans & Upgrade is reachable", async () => {
  assert.match(await text("app/(tabs)/vod.tsx"), /!planAllowsVod \? \(\s*\/\/[^\n]*\n\s*<PlanLock feature="Video OnDemand"/);
  assert.match(await text("app/multiview.tsx"), /const allowed = canUse\(useEntitlements\(\), "multiview"\);/);
  assert.match(await text("app/profiles.tsx"), /const allowedProfiles = profileLimit\(useEntitlements\(\), MAX_PROFILES\);/);
  for (const page of ["app/(tabs)/index.tsx", "app/(tabs)/search.tsx"])
    assert.match(await text(page), /const vodAllowed = useActiveProfile\(\)\.rules\.vod && planAllowsVod;/);
  const settings = await text("app/(tabs)/settings.tsx");
  assert.match(settings, /<Action label="Plans & Upgrade" icon="sparkles-outline" onPress=\{\(\) => router\.push\("\/upgrade" as any\)\} \/>/);
  const upgrade = await text("app/upgrade.tsx");
  assert.match(upgrade, /Start my \$\{ent\.trial\.days\}-day free trial/);
  assert.match(upgrade, /Have a gift code\?/);
});

test("free accounts can be made without an invitation where the service allows it", async () => {
  const gate = await text("src/components/AccountGate.tsx");
  assert.match(gate, /if \(!inviteCode\.trim\(\)\) \{\s*const message = await signUp\(username, email, password\);/);
  const api = await text("src/auth/accountApi.ts");
  for (const route of ["/me/entitlements", "/trial/start", "/redeem", "/auth/signup"]) assert.ok(api.includes(`"${route}"`), route);
});

test("in-app reminders match Mr. Charm: 7 days, 2 days and the last day (trials skip 7)", () => {
  const t = 1_800_000_000;
  const at = (status, left) => ent.sanitizeEntitlements({ enabled: true, status, paid_until: t + left, features: ["vod"], checked_at: t });
  assert.equal(ent.renewalStage(at("active", 8 * 86400), t), null);
  assert.equal(ent.renewalStage(at("active", 6 * 86400), t), "7d");
  assert.equal(ent.renewalStage(at("active", 40 * 3600), t), "2d");
  assert.equal(ent.renewalStage(at("active", 5 * 3600), t), "1d");
  assert.equal(ent.renewalStage(at("trial", 6 * 86400), t), null);
  assert.equal(ent.renewalStage(at("trial", 20 * 3600), t), "1d");
  assert.equal(ent.renewalStage(at("free", 3600), t), null);
});

test("payment results reach the app, and the popups are mounted app-wide", async () => {
  const value = ent.sanitizeEntitlements({ enabled: true, status: "active", latest_payment: { reference: "CM-JK7Q-4F2XAB", status: "rejected", plan_name: "Fourplay", months: 9, decided_at: 1, note: "No money" } });
  assert.equal(value.latest_payment.note, "No money");
  assert.equal(ent.sanitizeEntitlements({ enabled: true, latest_payment: { reference: "bad", status: "approved" } }).latest_payment, null);
  const layout = await text("app/_layout.tsx"), notices = await text("src/components/AccountNotices.tsx");
  assert.match(layout, /<AccountNotices \/>/);
  assert.match(notices, /PAYMENT CONFIRMED/); assert.match(notices, /LAST DAY/); assert.match(notices, /SEEN_KEY/);
});

test("update required, version header and support links", async () => {
  const policy = await import("../src/core/appPolicy.ts");
  policy.configureAppPolicy({ multiview_max: 4, update: { version_code: 2800, message: "Update", url: "https://example.test/dl", required: true }, support: { whatsapp_url: "https://wa.me/message/ABC", telegram_url: "https://evil.example/x" } });
  const p = policy.getAppPolicy();
  assert.equal(p.update.required, true); assert.equal(p.support.whatsapp_url, "https://wa.me/message/ABC"); assert.equal(p.support.telegram_url, "", "only Telegram's own address");
  const api = await text("src/auth/accountApi.ts"), auth = await text("src/auth/AuthContext.tsx"), notice = await text("src/components/AppUpdateNotice.tsx"), pay = await text("app/pay.tsx");
  assert.match(api, /X-Charm-App-Version/); assert.match(auth, /setAccountAppVersion\(/); assert.match(auth, /update_required === true\) return "update"/);
  assert.match(notice, /UPDATE REQUIRED/); assert.match(notice, /required \? null/);
  assert.match(pay, /Change payment method/); assert.match(pay, /Share\.share\(/); assert.match(pay, /Message us on WhatsApp/);
});

test("a required update pops up as soon as playback ends, everywhere, and cannot be put off", async () => {
  const policy = await import("../src/core/appPolicy.ts");
  for (const path of ["/", "/guide", "/vod", "/search", "/settings", "/channels", "/favorites", "/movies", "/series", "/upgrade"])
    assert.equal(policy.requiredUpdateShouldShow(path, false), true, path);
  assert.equal(policy.requiredUpdateShouldShow("/player", false), false, "never over a channel playing");
  assert.equal(policy.requiredUpdateShouldShow("/multiview", false), false);
  assert.equal(policy.requiredUpdateShouldShow("/vod", true), false, "never over a VOD title playing");
  const notice = await text("src/components/AppUpdateNotice.tsx");
  assert.match(notice, /CharmVodImmersiveChanged/);
  assert.match(notice, /required \? null/, "no Later button");
  assert.match(notice, /if \(!required\) setOpen\(false\)/, "Back and the download button cannot close it");
});

test("Home plan badge, invoice-expiring popup, faster checks while a payment is checked, receipts, discount box", async () => {
  const t = 1_800_000_000;
  const e = (v) => ent.sanitizeEntitlements({ enabled: true, checked_at: t, features: ["vod"], ...v });
  assert.equal(ent.planBadge(e({ status: "active", plan: { id: "tier3", name: "Fourplay", tier: 3 }, paid_until: t + 23 * 86400 }), t), "Fourplay · 23 days left");
  assert.equal(ent.planBadge(e({ status: "free", features: [] }), t), "Free plan · Upgrade");
  assert.equal(ent.planBadge(e({ status: "legacy", paid_until: null }), t), "Unlimited");
  assert.equal(ent.planBadge(ent.sanitizeEntitlements({ enabled: false }), t), null, "nothing while paid plans are off");
  const withInvoice = e({ status: "free", open_invoice: { reference: "CM-JK7Q-4F2XAB", plan_name: "Fourplay", expires_at: t + 3600 }, pending_payment: true });
  assert.equal(withInvoice.open_invoice.reference, "CM-JK7Q-4F2XAB"); assert.equal(withInvoice.pending_payment, true);
  assert.equal(e({ open_invoice: { reference: "nope" } }).open_invoice, null);
  const notices = await text("src/components/AccountNotices.tsx"), auth = await text("src/auth/AuthContext.tsx"), home = await text("app/(tabs)/index.tsx"), pay = await text("app/pay.tsx");
  assert.match(notices, /INVOICE EXPIRES SOON/);
  assert.match(auth, /entitlements\.pending_payment/); assert.match(auth, /120_000/);
  assert.match(home, /home-plan-badge/); assert.match(pay, /Your receipts/); assert.match(pay, /Discount code \(optional\)/);
});

test("trial popups on day 3 and the last day; the owner's message and discount offer show in reminder popups", async () => {
  const t = 1_800_000_000;
  const trial = (left) => ent.sanitizeEntitlements({ enabled: true, status: "trial", paid_until: t + left, features: ["vod"], checked_at: t,
    reminder_offer: { plan_note: "Thanks!", trial_note: "Loving it?", discount: { code: "STAY15", percent: 15, plans: ["Netflix & Chill"], ends_at: t + 5 * 86400 } } });
  assert.equal(ent.renewalStage(trial(5 * 86400), t), null, "day 2");
  assert.equal(ent.renewalStage(trial(4 * 86400 - 60), t), "t3", "day 3");
  assert.equal(ent.renewalStage(trial(3600), t), "1d", "last day");
  assert.equal(trial(3600).reminder_offer.discount.code, "STAY15");
  assert.equal(ent.sanitizeEntitlements({ enabled: true, reminder_offer: { discount: { code: "bad code!", percent: 200 } } }).reminder_offer.discount, null);
  const notices = await text("src/components/AccountNotices.tsx"), pay = await text("app/pay.tsx");
  assert.match(notices, /FREE TRIAL ENDING SOON/); assert.match(notices, /What you can do next/);
  assert.match(notices, /\/pay\?discount=\$\{encodeURIComponent\(d\.code\)\}/);
  assert.match(pay, /params\.discount/);
});
