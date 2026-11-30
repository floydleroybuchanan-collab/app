import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const vod = "android/vod/app/src/main/";
const kt = vod + "java/com/streamflixreborn/streamflix/";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("Up inside a scrolled VOD grid is left to the grid, before any fallback can leave it", () => {
  const c = read(kt + "charm/VodFocusCoordinator.kt");
  assert.match(c, /fun hasRowsAboveInList\(view: View, content: View\)/);
  assert.match(c, /canScrollVertically\(-1\)/);
  assert.match(c, /SCROLL_STATE_IDLE/);
  const guard = c.indexOf("hasRowsAboveInList(current, content)");
  const fallback = c.indexOf("nearestAbove(content, current)");
  const toBar = c.indexOf("return binding.vodGlassActions.focusLastAction()");
  assert.ok(guard > 0 && guard < fallback && guard < toBar, "the list guard must run first");
});

test("VOD search wires D-pad focus to real chips and never parks on an empty grid", () => {
  const f = read(kt + "fragments/search/SearchTvFragment.kt");
  assert.match(f, /private fun wireFocus\(\)/);
  assert.match(f, /recents\.isNotEmpty\(\) -> recents\.first\(\)\.id/, "Down reaches the recent-search chips");
  assert.match(f, /chip\.nextFocusUpId = current\.llGlobalSearch\.id/);
  assert.match(f, /current\.etSearch\.nextFocusDownId = current\.llGlobalSearch\.id/, "a failed search no longer strands Down on Retry");
  assert.match(f, /vgvSearch\.setOnFocusChangeListener/, "focus on the bare grid is handed to a poster");
  assert.match(f, /vgvSearch\.selectedPosition = 0/, "a new search starts at the first poster");
  assert.match(f, /VodSearchRecents\.show\(current\.llSearchRecents, empty\) \{ query ->\s*\/\/[\s\S]{0,300}current\.llGlobalSearch\.requestFocus\(\)/, "picking a chip keeps focus on the page");
  assert.match(f, /focusResultsWhenReady = false\s*if \(shownCount > 0\) binding\.vgvSearch\.post/, "then lands on the first poster");
  assert.doesNotMatch(f, /nextFocusDownId = when \{\s*recents -> current\.llSearchRecents\.id/, "rows are not focus targets");
});

test("voice search uses the system voice screen first and has a valid fallback", () => {
  const v = read(kt + "utils/VoiceRecognitionHelper.kt");
  assert.match(v, /ActivityResultContracts\.StartActivityForResult\(\)/);
  assert.match(v, /RecognizerIntent\.EXTRA_RESULTS/);
  assert.ok(v.indexOf("voiceScreenLauncher.launch") < v.indexOf("permissionLauncher.launch"), "system screen is tried before the in-app recognizer");
  assert.doesNotMatch(v, /EXTRA_LANGUAGE_DETECTION_ALLOWED_LANGUAGES, true/, "that extra takes a list, not a boolean");
  assert.match(read(vod + "embedded/AndroidManifest.xml"), /android\.speech\.action\.RECOGNIZE_SPEECH/);
  for (const name of ["SearchTvFragment", "SearchMobileFragment"]) {
    const f = read(kt + `fragments/search/${name}.kt`);
    assert.match(f, /if \(listening\) \{[\s\S]{0,200}startAnimation\(blink\)[\s\S]{0,200}\} else \{[\s\S]{0,80}clearAnimation\(\)/, `${name} stops blinking when listening ends`);
    assert.match(f, /val current = _binding \?: return@voice[A-Za-z]+/, `${name} survives a late voice result`);
  }
});
