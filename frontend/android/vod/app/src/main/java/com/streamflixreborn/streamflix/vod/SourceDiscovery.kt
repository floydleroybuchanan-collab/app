package com.streamflixreborn.streamflix.vod

import com.streamflixreborn.streamflix.models.Video
import kotlinx.coroutines.CancellationException
import okhttp3.Request
import org.json.JSONObject

object SourceDiscovery {
    /** One torrent search result before it is matched to the viewer's own cloud. */
    private class Found(val hash: String, val index: Int?, val title: String, val filename: String?)

    // The title page and the player's Sources list ask for the same title within
    // seconds of each other. The public search result is the same for every
    // account, so it is kept briefly; the viewer's cloud is always read fresh.
    private const val SEARCH_TTL_MS = 10 * 60_000L
    private const val SEARCH_CACHE_SIZE = 12
    private val searchCache = object : LinkedHashMap<String, Pair<Long, List<Found>>>(16, .75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Pair<Long, List<Found>>>?) =
            size > SEARCH_CACHE_SIZE
    }

    private fun path(type: Video.Type): String? {
        val imdb = when (type) {
            is Video.Type.Movie -> type.imdbId
            is Video.Type.Episode -> type.tvShow.imdbId
        }?.takeIf { it.matches(Regex("tt[0-9]+")) } ?: return null
        return when (type) {
            is Video.Type.Movie -> "movie/$imdb"
            is Video.Type.Episode -> "series/$imdb:${type.season.number}:${type.number}"
        }
    }

    private suspend fun fetch(path: String): List<Found> {
        synchronized(searchCache) {
            searchCache[path]?.let { (at, rows) ->
                if (System.currentTimeMillis() - at < SEARCH_TTL_MS) return rows
            }
        }
        // Only public title identifiers leave the device. Never put RD credentials in an addon URL.
        val body = VodHttp.request(Request.Builder()
            .url("https://torrentio.strem.fun/stream/$path.json").build()).use {
            if (!it.isSuccessful) throw java.io.IOException("Torrent source search is unavailable (HTTP ${it.code}).")
            val data = it.body ?: return emptyList()
            if (data.contentLength() > 2_000_000) throw java.io.IOException("Source response is too large.")
            val buffer = data.source()
            buffer.request(2_000_001)
            if (buffer.buffer.size > 2_000_000) throw java.io.IOException("Source response is too large.")
            data.string()
        }
        val streams = JSONObject(body).optJSONArray("streams") ?: return emptyList()
        val rows = (0 until minOf(streams.length(), 100)).mapNotNull { i ->
            val row = streams.optJSONObject(i) ?: return@mapNotNull null
            val hash = row.optString("infoHash").lowercase()
                .takeIf { it.matches(Regex("[a-f0-9]{40}")) } ?: return@mapNotNull null
            val index = if (row.has("fileIdx") && !row.isNull("fileIdx")) row.optInt("fileIdx").takeIf { it >= 0 } else null
            Found(hash, index, row.optString("title").take(500),
                row.optJSONObject("behaviorHints")?.optString("filename")?.takeIf { it.isNotBlank() })
        }
        synchronized(searchCache) { searchCache[path] = System.currentTimeMillis() to rows }
        return rows
    }

    /**
     * Real-Debrid torrent sources for a title, matched against the viewer's cloud
     * but not yet verified file by file. Fast: one search and one cloud listing.
     */
    suspend fun search(type: Video.Type): List<Video.Server> {
        val path = path(type) ?: return emptyList()
        val found = fetch(path)
        if (found.isEmpty()) return emptyList()
        val cloud = try { RealDebrid.cloud() } catch (e: CancellationException) { throw e }
            catch (_: Exception) { emptyList() }
        return found.map { row ->
            val existing = cloud.firstOrNull { it.optString("hash").equals(row.hash, true) }
            val details = SourceDetails.parse(row.filename ?: row.title).copy(kind = SourceDetails.Kind.REAL_DEBRID,
                infoHash = row.hash, fileIndex = row.index, filename = row.filename, cloudTorrentId = existing?.optString("id"),
                // A downloaded pack does not establish that this particular file is selected.
                availability = if (existing != null && existing.optString("status") != "downloaded")
                    SourceDetails.Availability.PREPARING else SourceDetails.Availability.UNKNOWN)
            Video.Server("rd:${row.hash}:${row.index ?: -1}", row.title.ifBlank { row.filename ?: "Real-Debrid source" },
                details = details)
        }.distinctBy { it.id }
    }

    /** Checks, one by one, which of these are already downloaded in the viewer's cloud (at most 20). */
    suspend fun verify(rows: List<Video.Server>, type: Video.Type): List<Video.Server> {
        var verified = 0
        return rows.map { server ->
            if (server.details?.cloudTorrentId != null && verified++ < 20) {
                try { RealDebrid.verifyCloud(server, type) }
                catch (e: CancellationException) { throw e }
                catch (_: Exception) { server }
            } else server
        }
    }

    suspend fun debrid(type: Video.Type): List<Video.Server> = verify(search(type), type)
}

/**
 * The one order every source list uses: the viewer's paid Real-Debrid sources
 * first (ready in the cloud, then preparing, then the rest; easiest for this
 * device to decode first), then Real-Debrid host links, then the free direct
 * sources in the provider's own order. Ties keep their search order.
 */
object SourceOrder {
    private fun availability(details: SourceDetails?) = when (details?.availability) {
        SourceDetails.Availability.READY -> 0
        SourceDetails.Availability.PREPARING -> 1
        SourceDetails.Availability.UNAVAILABLE -> 3
        else -> 2
    }

    fun debrid(rows: List<Video.Server>): List<Video.Server> =
        rows.sortedWith(compareBy({ availability(it.details) }, { DeviceCompatibility.rank(it.details) }))

    fun all(rows: List<Video.Server>): List<Video.Server> {
        val distinct = rows.distinctBy { it.id }
        val torrents = distinct.filter { it.details?.kind == SourceDetails.Kind.REAL_DEBRID }
        val hosts = distinct.filter { it.details?.kind == SourceDetails.Kind.REAL_DEBRID_HOST }
        val direct = distinct.filter { it.details?.isDebrid != true }
        return debrid(torrents) + hosts + direct
    }
}
