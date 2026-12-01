import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const vod = "android/vod/app/src/main/java/com/streamflixreborn/streamflix/";
const text = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Watch Now tries the source that played this title or show last", async () => {
  const memory = await text(vod + "vod/SourceMemory.kt");
  // Per provider, per movie, and per show (so the next episode uses the same server).
  assert.match(memory, /is Video\.Type\.Movie -> "\$provider\|movie\|\$\{type\.id\}"/);
  assert.match(memory, /is Video\.Type\.Episode -> "\$provider\|show\|\$\{type\.tvShow\.id\}"/);
  // Real-Debrid rows are never carried between visits.
  assert.match(memory, /fun remember\(type: Video\.Type, server: Video\.Server\) \{\s*if \(server\.details\?\.isDebrid == true\) return/);
  const model = await text(vod + "fragments/player/PlayerViewModel.kt");
  assert.match(model, /VodLastSource\.remember\(contentType, server\)/);
  const nova = await text(vod + "vod/NovaPlayback.kt");
  assert.match(nova, /VodLastSource\.remember\(m\.contentType, s\)/);
  for (const name of ["PlayerTvFragment.kt", "PlayerMobileFragment.kt"]) {
    const player = await text(vod + "fragments/player/" + name);
    // The next-episode server still wins; the remembered one comes before the provider's first.
    assert.match(player, /it\.name\.equals\(args\.preferredServerName, ignoreCase = true\)\s*\} \?: VodLastSource\.preferred\(viewModel\.contentType, state\.servers\)/);
    assert.match(player, /viewModel\.getVideo\(preferredServer \?: state\.servers\.first\(\)\)/);
  }
  const picker = await text(vod + "vod/SourcePicker.kt");
  assert.match(picker, /if \(last\?\.matches\(row\) == true\) "↺ Played last"/);
});

test("a movie page gets Watch Now's source ready once the viewer rests there", async () => {
  const panels = await text(vod + "charm/VodTitlePanels.kt");
  assert.match(panels, /if \(VodPreferences\.prepareEarly && !VodPreferences\.chooseFirst\)/);
  assert.match(panels, /val target = VodLastSource\.preferred\(type, direct\) \?: direct\.firstOrNull\(\)/);
  assert.match(panels, /delay\(PREPARE_AFTER_MS\)\s*if \(host\.getTag\(R\.id\.ll_movie_panels\) == key && host\.isAttachedToWindow\) VodPrefetch\.start\(type, target\)/);
  const memory = await text(vod + "vod/SourceMemory.kt");
  // Never prepares a Real-Debrid torrent (that would add it to the account).
  assert.match(memory, /fun start\(type: Video\.Type, server: Video\.Server\) \{\s*if \(server\.details\?\.isDebrid == true\) return/);
  // Keyed by title too: some providers reuse one server id for every title.
  assert.match(memory, /return "\$provider\|\$title\|\$\{server\.id\}"/);
  assert.match(memory, /private const val LIFETIME_MS = 3 \* 60_000L/);
  // A cancelled preparation falls back to a normal lookup instead of stopping playback.
  assert.match(memory, /catch \(e: CancellationException\) \{[\s\S]{0,120}coroutineContext\.ensureActive\(\)\s*null/);
  const model = await text(vod + "fragments/player/PlayerViewModel.kt");
  assert.match(model, /else -> VodPrefetch\.prepared\(contentType, server\)\s*\?: UserPreferences\.currentProvider!!\.getVideo\(server\)/);
  for (const name of ["settings_tv.xml", "settings_mobile.xml"]) {
    const xml = await text("android/vod/app/src/main/res/xml/" + name);
    assert.match(xml, /android:key="vod_prepare_early" android:title="Get Watch Now ready early" android:defaultValue="true"/);
  }
  const settings = await text(vod + "vod/DebridSettings.kt");
  assert.match(settings, /findPreference<SwitchPreferenceCompat>\("vod_prepare_early"\)[\s\S]{0,200}VodPreferences\.prepareEarly = value as Boolean/);
});

test("Live TV shows Continue Watching for unfinished movies and episodes", async () => {
  const reader = await text(vod + "charm/VodRecentForHost.kt");
  assert.match(reader, /movieDao\(\)\.getWatchingMovies\(\)\.first\(\)/);
  assert.match(reader, /episodeDao\(\)\.getWatchingEpisodes\(\)\.first\(\)/);
  assert.match(reader, /private const val DONE_PERCENT = 95/);
  // One card per show: its latest unfinished episode.
  assert.match(reader, /resumePercent\(episode\.watchHistory\) != null && shows\.add\(showId\)/);
  const module = await text("android/app/src/main/java/com/charmiptv/app/CharmVodHistoryModule.kt");
  assert.match(module, /fun continueWatching\(limit: Double, promise: Promise\)/);
  const home = await text("app/(tabs)/index.tsx");
  assert.match(home, /Continue Watching/);
  assert.match(home, /void loadVodContinue\(\)\.then/);
  // Not repeated in Recently Watched On Demand.
  assert.match(home, /vodRecent\.filter\(\(item\) => !resuming\.has\(`\$\{item\.kind\}:\$\{item\.id\}`\)\)/);
  assert.match(home, /\{vodRecentOnly\.map\(\(item\) =>/);
});

test("Search finds channels, programmes, movies and series in separate sections", async () => {
  const search = await text("app/(tabs)/search.tsx");
  for (const title of ["Channels", "Programs"]) assert.match(search, new RegExp(`<Text style=\\{styles\\.resultsTitle\\}>${title}</Text>`));
  assert.match(search, /\{ title: "Movies", items: vodMovies/);
  assert.match(search, /\{ title: "Series", items: vodShows/);
  assert.match(search, /void searchVod\(value\)\.then/);
  assert.match(search, /pathname: "\/vod", params: \{ section: vodTitleSection\(item\) \}/);
  // A stale answer never shows under a newer query.
  assert.match(search, /return \(\) => \{\s*cancelled = true;\s*clearTimeout\(timer\);/);
  const module = await text("android/app/src/main/java/com/charmiptv/app/CharmVodHistoryModule.kt");
  assert.match(module, /if \(text\.length < 2 \|\| request != latestSearch\.get\(\)\)/);
  const core = await text("src/core/vodRecent.ts");
  // Only titles VOD can open are listed.
  assert.match(core, /const VOD_TITLE_ID = \/\^\[\^\\s\]\{1,300\}\$\/;/);
  const page = await text("app/(tabs)/vod.tsx");
  assert.match(page, /const VOD_TITLE_LINK = \/\^\(movie\|tv_show\):\[\^\\s\]\{1,300\}\$\/;/);
});
