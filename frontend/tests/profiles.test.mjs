import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";

const text = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const vod = "android/vod/app/src/main/java/com/streamflixreborn/streamflix/";

test("Main keeps the original storage keys; other profiles get their own copy", async () => {
  const core = await text("src/core/profiles.ts");
  assert.match(core, /if \(!PERSONAL\.has\(key\) \|\| profileId === MAIN_PROFILE_ID\) return key;\s*return `\$\{key\}::profile:\$\{profileId\}`;/);
  for (const key of ["gs_favorites", "gs_recent", "gs_last_channel", "gs_reminders", "gs_favorite_folders", "gs_favorite_folders_seeded"])
    assert.match(core, new RegExp(`"${key}",`));
  // The most any plan allows (We're Dating Now: 8); with paid plans off the 2.7.1 limit of 5 stays (entitlements.ts).
  assert.match(core, /export const MAX_PROFILES = 8;/);
  assert.match(await text("src/core/entitlements.ts"), /: Math\.min\(max, 5\);/);
  const store = await text("src/store.tsx");
  // Every personal read and write goes through the active profile's key.
  assert.doesNotMatch(store.slice(store.indexOf("export function GuideProvider(")), /[^(]\b(FAV_KEY|RECENT_KEY|LAST_CHANNEL_KEY|REM_KEY|FAVORITE_FOLDERS_KEY|FAVORITE_FOLDERS_SEEDED_KEY)\b(?!\))/);
  assert.match(store, /BOOTSTRAP_SETTING_KEYS\.map\(\(key\) => pk\(key\)\)/);
  // Hidden groups apply through the same filter as Settings' hidden groups.
  assert.match(store, /\.\.\.legacyVisibility\.hiddenGroups,\.\.\.profileHiddenGroups\]/);
});

test("switching profile stops playback and remounts the app on the new profile", async () => {
  const gate = await text("src/components/ProfileGate.tsx");
  assert.match(gate, /await stopAllPlaybackSessions\("user-stop"\)/);
  assert.match(gate, /<React\.Fragment key=\{mountKey\}>\{children\}<\/React\.Fragment>/);
  // Leaving a Kids profile, even after a restart, needs the parent PIN.
  assert.match(gate, /if \(hasPin && current\.kids && profile\.id !== current\.id\)/);
  const layout = await text("app/_layout.tsx");
  assert.ok(layout.indexOf("<ProfileGate>") < layout.indexOf("<GuideProvider>"));
  const core = await text("src/core/profiles.ts");
  assert.match(core, /settingsUnlocked = false;[\s\S]{0,120}lockParentalSession\(\);/);
});

test("VOD keeps one database per profile, Main unchanged", async () => {
  const db = await text(vod + "database/AppDatabase.kt");
  assert.match(db, /"\$\{sanitizeProviderName\(providerName\)\}\$\{com\.streamflixreborn\.streamflix\.charm\.VodProfile\.fileSuffix\(\)\}\.db"/);
  assert.match(db, /val instanceKey = providerName \+ PROFILE_SEPARATOR \+ com\.streamflixreborn\.streamflix\.charm\.VodProfile\.id/);
  const profile = await text(vod + "charm/VodProfile.kt");
  assert.match(profile, /fun fileSuffix\(profile: String = id\): String = if \(profile == MAIN\) "" else "__p_\$profile"/);
  const backup = await text(vod + "backup/BackupRestoreManager.kt");
  // Restores only plain database names, into the current profile.
  assert.match(backup, /Regex\("\^\(\[a-z0-9_\]\+\)\\\\\.db\(-wal\|-shm\|-journal\)\?\$"\)/);
});

test("profile rules are enforced in VOD and in the app", async () => {
  const panels = await text(vod + "charm/VodTitlePanels.kt");
  assert.match(panels, /if \(blocked\(host, key, movie\.title, movie\.genres\.map \{ it\.name \}, watch\)\) return/);
  assert.match(panels, /if \(blocked\(host, "tv:" \+ show\.id, show\.title, show\.genres\.map \{ it\.name \}, watch\)\) return/);
  for (const root of ["charm/VodRootFragment.kt", "charm/VodRootMobileFragment.kt"])
    assert.match(await text(vod + root), /VodProfile\.guard\(controller, destination, args,/);
  const hub = await text(vod + "charm/VodGenresHubFragment.kt");
  assert.match(hub, /\.filter \{ VodProfile\.allowsGenre\(it\.name\) \}/);
  const vodPage = await text("app/(tabs)/vod.tsx");
  assert.match(vodPage, /!profile\.rules\.vod \?/);
  for (const page of ["app/group-settings.tsx", "app/(tabs)/epg-sources.tsx", "app/epg-source.tsx", "app/epg-custom.tsx"])
    assert.match(await text(page), /export default withSettingsLock\(/, page);
  const settings = await text("app/(tabs)/settings.tsx");
  assert.match(settings, /if \(parental\.hasPin && !parental\.verifyPin\(currentPinDraft\)\)/);
  assert.match(settings, /const needing = profilesNeedingPin\(\);/);
});

test("the drawer shows the active profile and opens the switcher", async () => {
  const shell = await text("src/components/PurpleTvShell.tsx");
  assert.match(shell, /onPress=\{\(\) => \{ closeDrawer\(\); openSwitcher\(\); \}\}/);
  assert.match(shell, /<Text numberOfLines=\{1\} style=\{styles\.signedInName\}>\{profile\.name\}<\/Text>/);
  assert.doesNotMatch(shell, /user\.username/);
});

test("16 built-in pictures and device photos kept under 100 KB", async () => {
  for (const group of ["man", "woman", "boy", "girl"])
    for (let n = 1; n <= 4; n += 1) {
      const file = await stat(new URL(`../assets/avatars/${group}_${n}.png`, import.meta.url));
      // 3D glass pictures: small PNGs, never more than 100 KB each.
      assert.ok(file.size > 0 && file.size < 100 * 1024, `${group}_${n}.png`);
    }
  const module = await text("android/app/src/main/java/com/charmiptv/app/CharmProfileModule.kt");
  assert.match(module, /const val MAX_OUTPUT_BYTES = 100 \* 1024/);
  assert.match(module, /const val MAX_SOURCE_BYTES = 20L \* 1024 \* 1024/);
  assert.match(module, /BitmapFactory\.Options\(\)\.apply \{ inSampleSize = sample \}/);
  const pkg = await text("android/app/src/main/java/com/charmiptv/app/CharmVodPackage.kt");
  assert.match(pkg, /CharmProfileModule\(context\)/);
});

test("every new parent PIN is exactly 4 numbers; an older longer PIN still unlocks", async () => {
  const core = await import("../src/core/parentalPinCore.ts");
  assert.equal(core.PARENTAL_PIN_LENGTH, 4);
  assert.equal(core.isNewParentalPin("1234"), true);
  for (const bad of ["123", "12345", "12a4", "", null]) assert.equal(core.isNewParentalPin(bad), false);
  core.setParentalPinMemory("123456");
  assert.equal(core.parentalPinLength(), 6);
  assert.equal(core.verifyParentalPin("123456"), true);
  core.setParentalPinMemory(null);
  assert.equal(core.parentalPinLength(), 4);
  const pin = await text("src/core/parentalPin.ts");
  assert.match(pin, /if \(pin !== null && !isNewParentalPin\(pin\)\) return false;/);
  const pad = await text("src/components/PinPad.tsx");
  assert.match(pad, /if \(next\.length === length\) void submit\(next\);/);
  const settings = await text("app/(tabs)/settings.tsx");
  assert.ok(settings.includes("if (!/^\\d{4}$/.test(pinDraft))"));
});

test("a forgotten parent PIN can be reset with the recovery code or the remembered account password", async () => {
  const pin = await text("src/core/parentalPin.ts");
  assert.match(pin, /const RESET_MAX_TRIES = 5;/);
  assert.match(pin, /const RESET_LOCK_MS = 5 \* 60 \* 1000;/);
  // Checked on the device only: signing in again could sign this TV out (one session per account).
  assert.match(pin, /const saved = await readRememberedLogin\(\);/);
  assert.doesNotMatch(pin, /loginToAccount/);
  assert.match(pin, /return \(await storage\.secureSet\(RECOVERY_KEY, code\)\) \? code : null;/);
  const prompt = await text("src/components/ParentPinPrompt.tsx");
  assert.match(prompt, /Forgot PIN\?/);
  assert.match(prompt, /Clear data/);
  for (const file of ["src/components/ProfileGate.tsx", "src/components/SettingsLock.tsx", "app/profiles.tsx"])
    assert.match(await text(file), /<ParentPinPrompt/, file);
  const module = await text("android/app/src/main/java/com/charmiptv/app/CharmProfileModule.kt");
  assert.match(module, /val random = java\.security\.SecureRandom\(\)/);
});

test("built-in profile pictures are the licensed Fluent Emoji set with its credit", async () => {
  const license = await text("assets/avatars/LICENSE-fluentui-emoji.txt");
  assert.match(license, /MIT License/);
  assert.match(license, /Copyright \(c\) Microsoft Corporation/);
  const settings = await text("app/(tabs)/settings.tsx");
  assert.match(settings, /Fluent Emoji 3D, Copyright \(c\) Microsoft Corporation, used under the MIT License/);
});
