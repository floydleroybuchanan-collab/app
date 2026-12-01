package com.streamflixreborn.streamflix.vod

import android.os.SystemClock
import com.streamflixreborn.streamflix.StreamFlixApp
import com.streamflixreborn.streamflix.models.Video
import com.streamflixreborn.streamflix.utils.UserPreferences
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import kotlin.coroutines.coroutineContext

/**
 * The source that last played for each movie or show, per provider. When that
 * title (or another episode of that show) plays again, Watch Now tries it first.
 *
 * Only the provider's own sources are kept. Real-Debrid rows are found again by
 * search each time and are never carried between visits.
 */
object VodLastSource {
    const val PREFS = "charm-vod-last-source"
    private const val MAX_TITLES = 300
    private const val REFRESH_MS = 24 * 60 * 60_000L
    private val prefs get() = StreamFlixApp.instance.getSharedPreferences(PREFS, 0)

    /** What was saved for a title: the exact source, and its server name for other episodes. */
    class Saved(val id: String, val name: String) {
        fun matches(server: Video.Server) = server.details?.isDebrid != true &&
            (server.id == id || (name.isNotEmpty() && server.name.equals(name, ignoreCase = true)))
    }

    private fun keyOf(type: Video.Type): String? {
        // Each profile remembers its own sources ("<provider>__p_<id>|…"; Main keeps "<provider>|…").
        val provider = (UserPreferences.currentProvider?.name ?: return null) +
            com.streamflixreborn.streamflix.charm.VodProfile.fileSuffix()
        return when (type) {
            is Video.Type.Movie -> "$provider|movie|${type.id}"
            is Video.Type.Episode -> "$provider|show|${type.tvShow.id}"
        }
    }

    private fun parse(raw: String?): JSONObject? =
        raw?.let { try { JSONObject(it) } catch (_: Exception) { null } }

    fun saved(type: Video.Type): Saved? {
        val json = try { parse(keyOf(type)?.let { prefs.getString(it, null) }) } catch (_: Exception) { null } ?: return null
        val id = json.optString("id")
        return if (id.isEmpty()) null else Saved(id, json.optString("name"))
    }

    /**
     * The source to try first for [type] among [servers]: the exact one that
     * played this title, else the same server for another episode. Null when
     * nothing was saved or it is not offered any more.
     */
    fun preferred(type: Video.Type, servers: List<Video.Server>): Video.Server? {
        val saved = saved(type) ?: return null
        return servers.firstOrNull { it.id == saved.id && it.details?.isDebrid != true }
            ?: servers.firstOrNull { saved.matches(it) }
    }

    /** Called once a source has actually opened (its video track is known). */
    fun remember(type: Video.Type, server: Video.Server) {
        if (server.details?.isDebrid == true) return
        try {
            val key = keyOf(type) ?: return
            val prefs = prefs
            val now = System.currentTimeMillis()
            val old = parse(prefs.getString(key, null))
            // Tracks are reported again after every seek or source refresh; only a change is written.
            if (old != null && old.optString("id") == server.id && old.optString("name") == server.name &&
                now - old.optLong("at") < REFRESH_MS) return
            val editor = prefs.edit()
                .putString(key, JSONObject().put("id", server.id).put("name", server.name).put("at", now).toString())
            val all = prefs.all
            if (old == null && all.size >= MAX_TITLES) {
                // Forget the titles played longest ago.
                all.entries
                    .sortedBy { (_, value) -> parse(value as? String)?.optLong("at") ?: 0L }
                    .take(all.size - MAX_TITLES + 1)
                    .forEach { editor.remove(it.key) }
            }
            editor.apply()
        } catch (_: Exception) { /* Remembering a source must never disturb playback. */ }
    }
}

/**
 * One movie source resolved ahead of Watch Now while the viewer rests on the
 * movie page, so playback starts without waiting for the link lookup.
 *
 * Only the provider's own sources are prepared: preparing a Real-Debrid torrent
 * would add it to the viewer's account before they chose to watch it.
 */
object VodPrefetch {
    private const val LIFETIME_MS = 3 * 60_000L
    private const val RESOLVE_TIMEOUT_MS = 20_000L
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private class Entry(val key: String, val job: Deferred<Video?>, val at: Long)
    private var entry: Entry? = null

    private fun keyOf(type: Video.Type, server: Video.Server): String? {
        val provider = UserPreferences.currentProvider?.name ?: return null
        val title = when (type) {
            is Video.Type.Movie -> "movie:" + type.id
            is Video.Type.Episode -> "episode:" + type.id
        }
        // Some providers reuse one server id for every title, so the title is part of the key.
        return "$provider|$title|${server.id}"
    }

    private fun fresh(entry: Entry) = SystemClock.elapsedRealtime() - entry.at < LIFETIME_MS

    /** Starts resolving [server] for [type]; replaces any earlier preparation. */
    @Synchronized
    fun start(type: Video.Type, server: Video.Server) {
        if (server.details?.isDebrid == true) return
        val key = keyOf(type, server) ?: return
        val provider = UserPreferences.currentProvider ?: return
        entry?.let { if (it.key == key && fresh(it)) return; it.job.cancel() }
        val job = scope.async {
            withTimeoutOrNull(RESOLVE_TIMEOUT_MS) {
                try { provider.getVideo(server).takeIf { it.source.isNotEmpty() } }
                catch (e: CancellationException) { throw e }
                catch (_: Exception) { null }
            }
        }
        entry = Entry(key, job, SystemClock.elapsedRealtime())
    }

    @Synchronized
    private fun take(type: Video.Type, server: Video.Server): Deferred<Video?>? {
        val current = entry ?: return null
        if (current.key != keyOf(type, server)) return null
        entry = null
        if (!fresh(current)) { current.job.cancel(); return null }
        return current.job
    }

    /**
     * The prepared video for this source, used once (waiting for it if it is
     * still resolving). Null when none was prepared, it expired or it failed;
     * the caller then resolves the source as usual.
     */
    suspend fun prepared(type: Video.Type, server: Video.Server): Video? {
        val job = take(type, server) ?: return null
        return try {
            job.await()
        } catch (e: CancellationException) {
            // Rethrow only when the caller itself was cancelled, not the preparation.
            coroutineContext.ensureActive()
            null
        } catch (_: Exception) {
            null
        }
    }
}
