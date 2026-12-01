import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const text = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

// Mirrors railSlotHeight in PurpleTvShell.tsx.
const RAIL_FIXED_HEIGHT = 74;
const RAIL_ITEM_GAP = 3;
function railSlotHeight(railHeight, itemCount) {
  const free = railHeight - RAIL_FIXED_HEIGHT - RAIL_ITEM_GAP * (itemCount - 1);
  return Math.max(30, Math.min(40, Math.floor(free / (itemCount + 1))));
}

test("ten rail icons and Exit fit inside the rail on 1080p and 720p TVs", async () => {
  const shell = await text("src/components/PurpleTvShell.tsx");
  assert.match(shell, /export const RAIL_FIXED_HEIGHT = 74;/);
  assert.match(shell, /export const RAIL_ITEM_GAP = 3;/);
  // Sized for the items this profile sees (Video OnDemand can be off for a profile).
  assert.match(shell, /const railSlot = railSlotHeight\(railHeight, navItems\.length\)/);
  assert.match(shell, /styles\.iconRailPower, \{ minHeight: railSlot, height: railSlot \}/);
  for (const screenHeight of [540, 720, 1080]) {
    const railHeight = Math.max(240, screenHeight - 12);
    const slot = railSlotHeight(railHeight, 10);
    const used = RAIL_FIXED_HEIGHT + RAIL_ITEM_GAP * 9 + slot * 11;
    assert.ok(used <= railHeight, `rail content ${used} > ${railHeight} at ${screenHeight}`);
  }
});

test("TV pages keep a small overscan margin on the left and right, never over video", async () => {
  const shell = await text("src/components/PurpleTvShell.tsx");
  assert.match(shell, /export const TV_SIDE_SAFE_FRACTION = 0\.02;/);
  assert.match(shell, /const side = !phone && !immersiveContent \? Math\.round\(width \* TV_SIDE_SAFE_FRACTION\) : 0;/);
  assert.match(shell, /left: safe\.left \+ side, right: safe\.right \+ side/);
});

test("focus landing on the rail never opens drawer 1 by itself; Left or OK does", async () => {
  const shell = await text("src/components/PurpleTvShell.tsx");
  assert.doesNotMatch(shell, /RAIL_AUTO_OPEN_MS|railAutoOpenTimerRef/);
  assert.match(shell, /onPress=\{\(\) => \{ setRailPressToken\(\(value\) => value \+ 1\); openMainDrawerFromRail\(item\.route\); \}\}/);
  assert.match(shell, /lastMainDrawerRoute = route;[\s\S]{0,200}openDrawer\(\{ force: true \}\)/);
});

test("Guide: drawer 1 Left closes it onto a rail shown by itself, which goes when focus leaves", async () => {
  const shell = await text("src/components/PurpleTvShell.tsx");
  const activity = await text("android/app/src/main/java/com/charmiptv/app/MainActivity.kt");
  assert.match(shell, /if \(active === "\/guide"\) setGuideRailShown\(true\);\s*closeDrawer\(\{ force: true \}\);/);
  assert.match(shell, /if \(iconRailFocusOwnerRef\.current === null\) setGuideRailShown\(false\);/);
  assert.match(activity, /\?: findTagged\(root, "purple-tv-guide-page"\) \?: return false/);
});

test("a held Left runs on to the rail but stops in each drawer and on the rail", async () => {
  const activity = await text("android/app/src/main/java/com/charmiptv/app/MainActivity.kt");
  const coordinator = await text("android/vod/app/src/main/java/com/streamflixreborn/streamflix/charm/VodFocusCoordinator.kt");
  assert.doesNotMatch(coordinator, /return event\.repeatCount > 0 \|\| onHostRailFocus/);
  assert.match(coordinator, /return onHostRailFocus\?\.invoke\(\) == true \|\| event\.repeatCount > 0/);
  assert.match(activity, /groupsDrawer != null && within\(focus, groupsDrawer\)\) \{[\s\S]{0,200}return true/);
  assert.match(activity, /"main_drawer" -> "purple-main-drawer"/);
  assert.match(activity, /if \(holder != null && hasTaggedAncestor\(currentFocus, holder\)\) return true/);
  assert.match(activity, /else if \(now - lastRailRevealAt >= 400L\)/);
});
