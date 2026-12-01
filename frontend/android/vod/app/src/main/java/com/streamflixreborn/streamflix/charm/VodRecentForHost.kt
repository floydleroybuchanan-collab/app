package com.streamflixreborn.streamflix.charm

import android.content.Context
import com.streamflixreborn.streamflix.database.AppDatabase
import com.streamflixreborn.streamflix.models.Movie
import com.streamflixreborn.streamflix.models.TvShow
import com.streamflixreborn.streamflix.models.WatchItem
import com.streamflixreborn.streamflix.utils.UserPreferences
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Calendar

/**
 * VOD titles for Charming MediaLab's Live TV and Search screens.
 *
 * Read-only. Uses the same Room queries (and the same per-provider database)
 * as VOD Home's own rows, so Live TV never shows titles VOD itself would not.
 * Only ids, titles, one artwork URL and a short label leave this object (no
 * full models are kept). Call from a background thread.
 */
object VodRecentForHost {
    class Entry(
        val id: String,
        val kind: String,
        val title: String,
        val image: String?,
        val playedAt: Long,
        val progress: Int,
        /** Short extra line: the episode to resume, or a search result's year. */
        val detail: String? = null,
    )

    fun read(context: Context, limit: Int): List<Entry> {
        val db = AppDatabase.getInstance(context.applicationContext)
        val movies = runBlocking { db.movieDao().getRecentlyWatched().first() }
        val shows = runBlocking { db.tvShowDao().getRecentlyWatched().first() }
        val out = ArrayList<Entry>(movies.size + shows.size)
        for (movie in movies) {
            val at = movie.lastPlayedAtMillis ?: continue
            val history = movie.watchHistory
            val progress = when {
                history != null && history.durationMillis > 0 ->
                    ((history.lastPlaybackPositionMillis * 100) / history.durationMillis).toInt().coerceIn(0, 100)
                movie.isWatched -> 100
                else -> 0
            }
            out += Entry(movie.id, "movie", movie.title, movie.banner ?: movie.poster, at, progress)
        }
        for (show in shows) {
            val at = show.lastPlayedAtMillis ?: continue
            out += Entry(show.id, "tv_show", show.title, show.banner ?: show.poster, at, 0)
        }
        out.sortByDescending { it.playedAt }
        return if (out.size > limit) out.subList(0, limit) else out
    }

    // Under a minute in, or nearly at the credits, is not worth resuming.
    private const val MIN_RESUME_MS = 60_000L
    private const val DONE_PERCENT = 95

    private fun resumePercent(history: WatchItem.WatchHistory?): Int? {
        if (history == null || history.durationMillis <= 0) return null
        if (history.lastPlaybackPositionMillis < MIN_RESUME_MS) return null
        val percent = ((history.lastPlaybackPositionMillis * 100) / history.durationMillis).toInt()
        return if (percent >= DONE_PERCENT) null else percent.coerceIn(1, 99)
    }

    /**
     * Movies and episodes stopped part way, newest first: one card per show
     * (its latest episode), labelled with the episode to resume.
     */
    fun continueWatching(context: Context, limit: Int): List<Entry> {
        val db = AppDatabase.getInstance(context.applicationContext)
        val movies = runBlocking { db.movieDao().getWatchingMovies().first() }
        val episodes = runBlocking { db.episodeDao().getWatchingEpisodes().first() }
        val out = ArrayList<Entry>()
        for (movie in movies) {
            val history = movie.watchHistory ?: continue
            val progress = resumePercent(history) ?: continue
            out += Entry(movie.id, "movie", movie.title, movie.banner ?: movie.poster,
                history.lastEngagementTimeUtcMillis, progress)
        }
        // The query is newest first, so the first in-progress episode seen per show is its latest.
        val shows = HashSet<String>()
        val latest = episodes.filter { episode ->
            val showId = episode.tvShow?.id
            showId != null && resumePercent(episode.watchHistory) != null && shows.add(showId)
        }.take(limit)
        if (latest.isNotEmpty()) {
            val seasons = db.seasonDao().getByIds(latest.mapNotNull { it.season?.id }.distinct()).associateBy { it.id }
            for (episode in latest) {
                val history = episode.watchHistory ?: continue
                val progress = resumePercent(history) ?: continue
                val show = db.tvShowDao().getById(episode.tvShow?.id ?: continue) ?: continue
                val season = episode.season?.id?.let { seasons[it] }
                val label = listOfNotNull(
                    season?.let { "S${it.number}" }, "E${episode.number}",
                    episode.title?.takeIf { it.isNotBlank() },
                ).joinToString(" · ")
                out += Entry(show.id, "tv_show", show.title, show.banner ?: show.poster ?: episode.poster,
                    history.lastEngagementTimeUtcMillis, progress, label)
            }
        }
        out.sortByDescending { it.playedAt }
        return if (out.size > limit) out.subList(0, limit) else out
    }

    /**
     * Movies and series matching [query] from the VOD provider currently chosen
     * in VOD. Empty when no provider is chosen, or the search fails or is slow.
     */
    fun search(query: String, limit: Int, timeoutMs: Long): List<Entry> {
        val provider = UserPreferences.currentProvider ?: return emptyList()
        val items = runBlocking {
            withTimeoutOrNull(timeoutMs) {
                try { provider.search(query, 1) } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
            }
        }.orEmpty()
        val out = ArrayList<Entry>()
        val seen = HashSet<String>()
        for (item in items) {
            val entry = when (item) {
                is Movie -> Entry(item.id, "movie", item.title, item.poster ?: item.banner, 0, 0,
                    item.released?.get(Calendar.YEAR)?.toString())
                is TvShow -> Entry(item.id, "tv_show", item.title, item.poster ?: item.banner, 0, 0,
                    item.released?.get(Calendar.YEAR)?.toString())
                else -> null
            } ?: continue
            if (entry.id.isBlank() || !seen.add(entry.kind + ":" + entry.id)) continue
            out += entry
            if (out.size >= limit) break
        }
        return out
    }
}
