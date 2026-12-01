package com.streamflixreborn.streamflix.charm

import android.content.Context
import com.streamflixreborn.streamflix.StreamFlixApp
import com.streamflixreborn.streamflix.vod.VodLastSource
import org.json.JSONObject
import java.io.File

/**
 * The Charming MediaLab profile on screen, as VOD sees it.
 *
 * The Main profile keeps VOD's original file names, so nothing anybody had
 * before profiles moves. Every other profile gets its own database files
 * ("<provider>__p_<id>.db"), its own cached rows and search history.
 * The rules (VOD on or off, genres, Settings access) are set by the app's
 * profile screen and saved here so they apply from the very first VOD read
 * after a restart.
 */
object VodProfile {
    const val MAIN = "main"
    private val ID = Regex("^[a-z0-9]{1,24}$")
    private val prefs get() = StreamFlixApp.instance.getSharedPreferences("charm-profile", 0)

    class Rules(
        val name: String,
        val kids: Boolean,
        val vod: Boolean,
        /** "hide": [genres] are hidden. "only": only titles in [genres] show. */
        val onlyListed: Boolean,
        val genres: List<String>,
        val settings: Boolean,
    )

    private val FULL_ACCESS = Rules("Main", false, true, false, emptyList(), true)

    @Volatile private var cachedId: String? = null
    @Volatile private var cachedRules: Rules? = null

    val id: String
        get() = cachedId ?: (prefs.getString("id", MAIN)?.takeIf { ID.matches(it) } ?: MAIN).also { cachedId = it }

    val rules: Rules
        get() = cachedRules ?: parse(prefs.getString("rules", null)).also { cachedRules = it }

    /** "" for Main (existing files keep their names), "__p_<id>" for every other profile. */
    fun fileSuffix(profile: String = id): String = if (profile == MAIN) "" else "__p_$profile"

    /**
     * Makes [profile] current. Returns true when it changed (VOD's open database
     * then belongs to the previous profile and must be closed by the caller).
     */
    @Synchronized
    fun activate(profile: String, rulesJson: String?): Boolean {
        val next = if (ID.matches(profile)) profile else MAIN
        val changed = next != id
        if (changed) settingsUnlocked = false
        // commit(), not apply(): VOD may open its database right after this returns.
        prefs.edit().putString("id", next).putString("rules", rulesJson).commit()
        cachedId = next
        cachedRules = parse(rulesJson)
        return changed
    }

    private fun parse(json: String?): Rules {
        if (json.isNullOrBlank()) return FULL_ACCESS
        return try {
            val o = JSONObject(json)
            val list = o.optJSONArray("genres")
            val genres = buildList { if (list != null) for (i in 0 until list.length()) list.optString(i).takeIf { it.isNotBlank() }?.let { add(it) } }
            Rules(
                name = o.optString("name").ifBlank { "this profile" },
                kids = o.optBoolean("kids", false),
                vod = o.optBoolean("vod", true),
                onlyListed = o.optString("genreMode") == "only",
                genres = genres,
                settings = o.optBoolean("settings", true),
            )
        } catch (_: Exception) {
            FULL_ACCESS
        }
    }

    /** Set when a parent typed the PIN in the app's Settings; cleared when the profile changes. */
    @Volatile var settingsUnlocked: Boolean = false

    /** VOD Settings and the provider list may be opened on this profile. */
    val settingsAllowed: Boolean get() = rules.settings || settingsUnlocked

    /**
     * Keeps a destination this profile may not open off screen: VOD Settings and
     * the provider list when Settings are locked, and a genre page whose genre is
     * hidden. Call from a NavController destination listener.
     */
    fun guard(
        controller: androidx.navigation.NavController,
        destination: androidx.navigation.NavDestination,
        args: android.os.Bundle?,
        anchor: android.view.View,
    ) {
        val message = when {
            destination.id == com.streamflixreborn.streamflix.R.id.settings && !settingsAllowed ->
                "VOD settings are locked on the ${rules.name} profile. A parent can unlock Settings with the PIN."
            // The provider list stays open while VOD has no provider yet, or VOD could never start.
            destination.id == com.streamflixreborn.streamflix.R.id.providers && !settingsAllowed &&
                com.streamflixreborn.streamflix.utils.UserPreferences.currentProvider != null ->
                "VOD settings are locked on the ${rules.name} profile. A parent can unlock Settings with the PIN."
            // Judged by the genre's name; a page opened without one is left to the title check.
            destination.id == com.streamflixreborn.streamflix.R.id.genre &&
                !args?.getString("name").isNullOrBlank() && !allowsGenre(args?.getString("name").orEmpty()) ->
                "That genre is not available on the ${rules.name} profile."
            else -> null
        } ?: return
        anchor.post {
            android.widget.Toast.makeText(anchor.context, message, android.widget.Toast.LENGTH_LONG).show()
            if (controller.currentDestination?.id == destination.id && !controller.popBackStack())
                runCatching { controller.navigate(com.streamflixreborn.streamflix.R.id.home) }
        }
    }

    /** Same table as VOD_GENRES in the app's profiles.ts: a genre name matches by keyword. */
    private val KEYWORDS: Map<String, List<String>> = mapOf(
        "Action" to listOf("action"),
        "Adventure" to listOf("adventure"),
        "Animation" to listOf("anim", "cartoon"),
        "Comedy" to listOf("comed"),
        "Crime" to listOf("crime"),
        "Documentary" to listOf("documentar"),
        "Drama" to listOf("drama"),
        "Family" to listOf("family"),
        "Fantasy" to listOf("fantasy"),
        "History" to listOf("histor"),
        "Horror" to listOf("horror"),
        "Kids" to listOf("kid", "children"),
        "Music" to listOf("music", "musical"),
        "Mystery" to listOf("myster"),
        "News" to listOf("news"),
        "Reality" to listOf("reality"),
        "Romance" to listOf("romance", "romantic"),
        "Science Fiction" to listOf("science fiction", "sci-fi", "scifi", "sci fi"),
        "Soap" to listOf("soap"),
        "Sport" to listOf("sport"),
        "Talk" to listOf("talk"),
        "Thriller" to listOf("thriller"),
        "War" to listOf("war"),
        "Western" to listOf("western"),
        "Adult" to listOf("adult", "erotic", "xxx"),
    )

    private fun matches(genreName: String, canonical: String): Boolean {
        val name = genreName.lowercase()
        // "war" must not match words such as "award" or "Star Wars".
        if (canonical == "War") return Regex("\\bwar\\b").containsMatchIn(name)
        return KEYWORDS[canonical].orEmpty().any { name.contains(it) }
    }

    private fun matchesAny(genreName: String, list: List<String>) = list.any { matches(genreName, it) }

    /** Whether a title with these genres may be shown on this profile. */
    fun allowsTitle(genres: List<String>): Boolean {
        val r = rules
        if (!r.vod) return false
        if (r.genres.isEmpty()) return !r.onlyListed
        val names = genres.filter { it.isNotBlank() }
        return if (r.onlyListed) {
            // Titles with no genre information cannot be checked, so they are not shown.
            names.isNotEmpty() && names.any { matchesAny(it, r.genres) }
        } else {
            names.none { matchesAny(it, r.genres) }
        }
    }

    /** Whether a genre page (Genres hub card) may be shown on this profile. */
    fun allowsGenre(genreName: String): Boolean {
        val r = rules
        if (r.genres.isEmpty()) return !r.onlyListed
        return if (r.onlyListed) matchesAny(genreName, r.genres) else !matchesAny(genreName, r.genres)
    }

    /**
     * Removes everything VOD kept for a deleted profile: its databases (all
     * providers), cached rows, saved sources and search history.
     */
    fun deleteData(context: Context, profile: String): Boolean {
        if (profile == MAIN || !ID.matches(profile)) return false
        val suffix = fileSuffix(profile)
        val app = context.applicationContext
        var ok = true
        app.getDatabasePath("x").parentFile?.listFiles()?.forEach { file ->
            val name = file.name
            if (name.contains("$suffix.db")) ok = file.delete() && ok
        }
        File(app.filesDir, "user-data-cache").listFiles()?.forEach { file ->
            if (file.name.endsWith("$suffix.json")) ok = file.delete() && ok
        }
        // Exact key shapes, so profile "p1" never removes "p12"'s entries.
        app.getSharedPreferences(VodLastSource.PREFS, 0).let { store ->
            val editor = store.edit()
            store.all.keys.filter { it.contains("$suffix|") }.forEach { editor.remove(it) }
            editor.apply()
        }
        app.getSharedPreferences(VodSearchRecents.PREFS, 0).edit().remove(VodSearchRecents.KEY + suffix).apply()
        return ok
    }
}
