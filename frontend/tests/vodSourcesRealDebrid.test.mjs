import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const vod = "android/vod/app/src/main/java/com/streamflixreborn/streamflix/";
const text = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("every source list puts Real-Debrid above the free sources", async () => {
  const discovery = await text(vod + "vod/SourceDiscovery.kt");
  const model = await text(vod + "fragments/player/PlayerViewModel.kt");
  assert.match(discovery, /return debrid\(torrents\) \+ hosts \+ direct/);
  assert.match(discovery, /compareBy\(\{ availability\(it\.details\) \}, \{ DeviceCompatibility\.rank\(it\.details\) \}\)/);
  // No list update appends Real-Debrid rows after the free ones any more.
  assert.doesNotMatch(model, /\(rows \+ (hosts|added)[^)]*\)\.distinctBy/);
  assert.match(model, /_sources\.update \{ rows -> SourceOrder\.all\(rows \+ hosts\) \}/);
  assert.match(model, /_sources\.update \{ rows -> SourceOrder\.all\(rows \+ found\) \}/);
  assert.match(model, /_sources\.update \{ rows -> SourceOrder\.all\(rows \+ added\) \}/);
  // Found rows show before the slow cloud check, which only replaces rows it changed.
  assert.match(model, /val found = SourceDiscovery\.search\(type\)[\s\S]{0,400}val added = SourceDiscovery\.verify\(found, type\)/);
  assert.match(model, /found\.zip\(added\)\.filter \{ \(before, after\) -> before\.details != after\.details \}/);
});

test("the full Sources page keeps the top row in view while Real-Debrid rows arrive", async () => {
  const picker = await text(vod + "vod/SourcePicker.kt");
  assert.match(picker, /list\.setSelection\(if \(!followTop && at >= 0\) at else 0\)/);
  assert.match(picker, /KEYCODE_DPAD_UP \|\| code == android\.view\.KeyEvent\.KEYCODE_DPAD_DOWN\)\) followTop = false/);
  assert.match(picker, /if \(active >= 0\) \{ followTop = false; list\.setSelection\(active\) \}/);
  assert.match(picker, /if \(!picked && !leaving && fragment\.isAdded\) closed\?\.invoke\(\)/);
});

test("Sources on a title page opens the full list before anything plays", async () => {
  const actions = await text(vod + "charm/VodTitleActions.kt");
  const view = await text(vod + "ui/PlayerTvView.kt");
  assert.doesNotMatch(actions, /FIRST_SOURCE\)\?\.requestFocus\(\)/);
  assert.match(actions, /VodSourceRequest\.clearChosen\(\)\s*VodSourceRequest\.pending = true\s*watch\.performClick\(\)/);
  // The player clears and re-creates itself before sources load; that must not drop the request.
  assert.doesNotMatch(view, /VodSourceRequest/);
  for (const name of ["PlayerTvFragment.kt", "PlayerMobileFragment.kt"]) {
    const player = await text(vod + "fragments/player/" + name);
    assert.match(player, /val askedForSources = com\.streamflixreborn\.streamflix\.charm\.VodSourceRequest\.take\(\) \|\|/);
    assert.match(player, /if \(VodPreferences\.chooseFirst \|\| askedForSources \|\| state\.servers\.isEmpty\(\)\) showSourcePicker\(\)/);
    assert.match(player, /if \(currentServer == null && isAdded\) findNavController\(\)\.navigateUp\(\)/);
  }
});

test("a picked source is tied to its title and expires", async () => {
  const actions = await text(vod + "charm/VodTitleActions.kt");
  const picker = await text(vod + "vod/SourcePicker.kt");
  assert.match(actions, /private const val LIFETIME_MS = 30_000L/);
  assert.match(actions, /chosenServer\?\.takeIf \{ now\(\) - chosenAt < LIFETIME_MS && chosenContent == idOf\(content\) \}/);
  assert.match(picker, /VodSourceRequest\.takeChosen\(model\.contentType\)/);
});

test("the title page short list streams Real-Debrid finds in on top, up to 12", async () => {
  const panels = await text(vod + "charm/VodTitlePanels.kt");
  assert.match(panels, /private const val SHORT_LIST_MAX = 12/);
  assert.match(panels, /val debridOn = RealDebrid\.connected && VodPreferences\.debridSearch/);
  assert.match(panels, /for \(start in reveal\.indices\.reversed\(\)\) \{\s*debrid = reveal\.subList\(start, reveal\.size\)/);
  assert.match(panels, /val shown = \(debrid \+ direct\)\.take\(SHORT_LIST_MAX\)/);
  assert.match(panels, /if \(host\.getTag\(R\.id\.ll_movie_panels\) != key\) return/);
  assert.match(panels, /VodSourceRequest\.choose\(server, type\)/);
});

test("the Watch Now opens Sources setting is present and wired on TV and phone", async () => {
  const settings = await text(vod + "vod/DebridSettings.kt");
  assert.match(settings, /findPreference<SwitchPreferenceCompat>\("vod_choose_first"\)[\s\S]{0,200}VodPreferences\.chooseFirst = value as Boolean/);
  for (const name of ["settings_tv.xml", "settings_mobile.xml"]) {
    const xml = await text("android/vod/app/src/main/res/xml/" + name);
    assert.match(xml, /android:key="vod_choose_first" android:title="Watch Now opens Sources first"/);
  }
});
