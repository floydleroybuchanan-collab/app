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
