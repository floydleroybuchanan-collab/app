package com.streamflixreborn.streamflix.charm

import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.lifecycle.findViewTreeLifecycleOwner
import androidx.lifecycle.lifecycleScope
import androidx.navigation.findNavController
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.streamflixreborn.streamflix.R
import com.streamflixreborn.streamflix.models.Episode
import com.streamflixreborn.streamflix.models.Movie
import com.streamflixreborn.streamflix.models.Season
import com.streamflixreborn.streamflix.models.TvShow
import com.streamflixreborn.streamflix.models.Video
import com.streamflixreborn.streamflix.utils.UserPreferences
import com.streamflixreborn.streamflix.utils.format
import com.streamflixreborn.streamflix.vod.RealDebrid
import com.streamflixreborn.streamflix.vod.SourceDetails
import com.streamflixreborn.streamflix.vod.SourceDiscovery
import com.streamflixreborn.streamflix.vod.SourceOrder
import com.streamflixreborn.streamflix.vod.VodLastSource
import com.streamflixreborn.streamflix.vod.VodPreferences
import com.streamflixreborn.streamflix.vod.VodPrefetch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** The Sources and Episodes panels built into every title page. */
object VodTitlePanels {
    const val FIRST_SOURCE = "vod_first_source"
    const val FIRST_EPISODE = "vod_first_episode"

    private fun View.px(value: Int) = (value * resources.displayMetrics.density + .5f).toInt()

    private fun card(host: ViewGroup, title: String, art: Int): LinearLayout {
        val card = LinearLayout(host.context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(px(12), px(9), px(12), px(9))
            background = VodGlass.surface(0xFFB68AF5.toInt(), px(16).toFloat(), px(1), false)
            clipChildren = false
            clipToPadding = false
        }
        card.addView(LinearLayout(host.context).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(ImageView(context).apply { setImageResource(art) }, LinearLayout.LayoutParams(px(22), px(22)))
            addView(TextView(context).apply {
                text = title; textSize = 15f; setTextColor(Color.WHITE); setTypeface(typeface, Typeface.BOLD)
                setPadding(px(8), 0, 0, 0)
            })
        })
        host.addView(card, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        host.visibility = View.VISIBLE
        VodMotion.stagger(card, 0)
        return card
    }

    /**
     * A title the current profile may not see (its genres are hidden, or VOD is
     * off): say so and leave the page. Its Watch button is disabled meanwhile.
     */
    private fun blocked(host: ViewGroup, key: String, title: String, genres: List<String>, watch: View): Boolean {
        if (VodProfile.allowsTitle(genres)) return false
        watch.isEnabled = false
        val tag = "blocked:$key"
        if (host.getTag(R.id.ll_movie_panels) == tag) return true
        host.setTag(R.id.ll_movie_panels, tag)
        host.removeAllViews()
        host.visibility = View.GONE
        host.post {
            android.widget.Toast.makeText(host.context, "$title is not available on the ${VodProfile.rules.name} profile.", android.widget.Toast.LENGTH_LONG).show()
            runCatching { host.findNavController().navigateUp() }
        }
        return true
    }

    private fun once(host: ViewGroup, key: String): Boolean {
        if (host.getTag(R.id.ll_movie_panels) == key) return false
        host.setTag(R.id.ll_movie_panels, key)
        host.removeAllViews()
        host.visibility = View.GONE
        return true
    }

    private const val SHORT_LIST_MAX = 12
    private const val SHORT_LIST_VISIBLE = 6
    // Each Real-Debrid find drops in at the top of the short list one after another.
    private const val DEBRID_REVEAL_MS = 140L
    // How long the viewer rests on a movie page before Watch Now's source is looked up.
    private const val PREPARE_AFTER_MS = 1_500L

    private suspend fun <T> quietly(fallback: T, block: suspend () -> T): T =
        try { block() } catch (e: CancellationException) { throw e } catch (_: Exception) { fallback }

    private fun trailFor(server: Video.Server, index: Int, last: VodLastSource.Saved?): String {
        val details = server.details
        val quality = details?.height?.let { if (it == 2160) "4K" else "${it}p" }
        val state = when (details?.availability) {
            SourceDetails.Availability.READY -> "✓ Cloud"
            SourceDetails.Availability.PREPARING -> "Preparing"
            else -> null
        }
        return listOfNotNull(if (index == 0) "★ Best" else null, if (last?.matches(server) == true) "↺ Played last" else null,
            state, if (details?.isDebrid == true) quality else null)
            .joinToString(" · ")
    }

    /**
     * The movie page's short source list: the provider's free sources, and with
     * a Real-Debrid account the viewer's paid sources dropping in above them as
     * they are found (each new one on top), then re-ordered once the cloud check
     * says which are ready. Picking one plays it; Sources opens the full list.
     */
    fun movie(host: ViewGroup, movie: Movie, watch: View) {
        val key = "movie:" + movie.id
        if (blocked(host, key, movie.title, movie.genres.map { it.name }, watch)) return
        if (!once(host, key)) return
        host.post {
            val owner = host.findViewTreeLifecycleOwner() ?: return@post
            owner.lifecycleScope.launch {
                // Skip the source lookup for titles the viewer only passes through.
                delay(700L)
                val type = Video.Type.Movie(movie.id, movie.title, movie.released?.format("yyyy-MM-dd") ?: "", movie.poster ?: movie.banner ?: "", movie.imdbId)
                val debridOn = RealDebrid.connected && VodPreferences.debridSearch &&
                    movie.imdbId?.matches(Regex("tt[0-9]+")) == true
                var direct: List<Video.Server> = emptyList()
                var debrid: List<Video.Server> = emptyList()
                var searching = debridOn
                var lines: Lines? = null
                var listView: RecyclerView? = null
                var heading: TextView? = null
                var focusedId: String? = null
                val last = withContext(Dispatchers.IO) { VodLastSource.saved(type) }

                fun pick(server: Video.Server) {
                    VodSourceRequest.pending = false
                    VodSourceRequest.choose(server, type)
                    watch.performClick()
                }

                fun render() {
                    // The page may already show another title in this same host.
                    if (host.getTag(R.id.ll_movie_panels) != key) return
                    if (direct.isEmpty() && debrid.isEmpty()) return
                    if (lines == null) {
                        val card = card(host, "Sources", R.drawable.vod_action_sources)
                        heading = (card.getChildAt(0) as ViewGroup).getChildAt(1) as TextView
                        lines = Lines()
                        listView = list(card, lines!!, SHORT_LIST_VISIBLE)
                    }
                    val rows = lines!!
                    val view = listView!!
                    val total = direct.size + debrid.size
                    heading?.text = "Sources ($total)" + if (searching) " · Finding Real-Debrid…" else ""
                    val shown = (debrid + direct).take(SHORT_LIST_MAX)
                    val hadFocus = view.hasFocus()
                    rows.submit(shown.mapIndexed { index, server ->
                        Line(
                            lead = if (server.details?.isDebrid == true) "RD" else if (index == 0) "◉" else "○",
                            label = server.name,
                            trail = trailFor(server, index, last),
                            tag = if (index == 0) FIRST_SOURCE else null,
                            onFocus = { focusedId = server.id },
                        ) { pick(server) }
                    })
                    // Rows arriving above must not move the viewer off the source they are on.
                    if (hadFocus) {
                        val at = shown.indexOfFirst { it.id == focusedId }
                        focusRow(view, if (at >= 0) at else 0)
                    }
                }

                launch {
                    direct = withContext(Dispatchers.IO) {
                        val provider = UserPreferences.currentProvider ?: return@withContext emptyList<Video.Server>()
                        withTimeoutOrNull(8_000L) { quietly(emptyList<Video.Server>()) { provider.getServers(movie.id, type) } }.orEmpty()
                    }.filter { it.details?.isDebrid != true }
                    render()
                    // Look up the source Watch Now will play (the one that played last, else the
                    // provider's first) once the viewer has rested here; picking another still works.
                    if (VodPreferences.prepareEarly && !VodPreferences.chooseFirst) {
                        val target = VodLastSource.preferred(type, direct) ?: direct.firstOrNull()
                        if (target != null) {
                            delay(PREPARE_AFTER_MS)
                            if (host.getTag(R.id.ll_movie_panels) == key && host.isAttachedToWindow) VodPrefetch.start(type, target)
                        }
                    }
                }
                if (debridOn) launch {
                    val found = withContext(Dispatchers.IO) {
                        quietly(emptyList<Video.Server>()) { SourceOrder.debrid(SourceDiscovery.search(type)) }
                    }
                    // The best one ends on top: the visible block is revealed from
                    // its last row up, each new find landing above the one before.
                    val reveal = found.take(SHORT_LIST_MAX)
                    for (start in reveal.indices.reversed()) {
                        debrid = reveal.subList(start, reveal.size)
                        render()
                        delay(DEBRID_REVEAL_MS)
                    }
                    debrid = found
                    render()
                    val checked = withContext(Dispatchers.IO) {
                        quietly(found) { SourceOrder.debrid(SourceDiscovery.verify(found, type)) }
                    }
                    searching = false
                    debrid = checked
                    render()
                }
            }
        }
    }

    private fun episodeType(show: TvShow, episode: Episode, season: Season) =
        Video.Type.Episode(
            episode.id, episode.number, episode.title, episode.poster, episode.overview,
            Video.Type.Episode.TvShow(show.id, show.title, show.poster, show.banner, show.released?.format("yyyy-MM-dd"), show.imdbId),
            Video.Type.Episode.Season(season.number, season.title),
        )

    /** One line of a scrolling panel list. */
    private class Line(
        val lead: String,
        val label: String,
        val trail: String,
        val tag: String? = null,
        val onFocus: (() -> Unit)? = null,
        val click: (View) -> Unit = {},
    )

    private class LineHolder(val item: LinearLayout, val lead: TextView, val label: TextView, val trail: TextView) :
        RecyclerView.ViewHolder(item)

    /** Rows are recycled, so a season with hundreds of episodes holds only the visible ones. */
    private class Lines : RecyclerView.Adapter<LineHolder>() {
        var lines: List<Line> = emptyList()
        var marked = -1

        fun submit(next: List<Line>, mark: Int = -1) {
            lines = next
            marked = mark
            @Suppress("NotifyDataSetChanged")
            notifyDataSetChanged()
        }

        override fun getItemCount() = lines.size

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): LineHolder {
            fun text(size: Float) = TextView(parent.context).apply {
                textSize = size; setTextColor(Color.WHITE); maxLines = 1; ellipsize = TextUtils.TruncateAt.END
            }
            val lead = text(13f)
            val label = text(13f)
            val trail = text(12f)
            val item = LinearLayout(parent.context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                isFocusable = true
                isClickable = true
                setPadding(px(9), 0, px(9), 0)
                addView(lead, LinearLayout.LayoutParams(px(44), -2))
                addView(label, LinearLayout.LayoutParams(0, -2, 1f))
                addView(trail)
                layoutParams = RecyclerView.LayoutParams(-1, px(ROW_DP)).apply { topMargin = px(ROW_GAP_DP) }
            }
            return LineHolder(item, lead, label, trail)
        }

        private fun glow(view: View) = VodGlass.surface(0xFFA82BF2.toInt(), view.px(9).toFloat(), view.px(1), true)

        override fun onBindViewHolder(holder: LineHolder, position: Int) {
            val line = lines[position]
            holder.lead.text = line.lead
            holder.label.text = line.label
            holder.trail.text = line.trail
            paint(holder, position == marked)
            holder.item.tag = line.tag
            holder.item.contentDescription = line.label
            holder.item.setOnClickListener(line.click)
            holder.item.setOnFocusChangeListener { view, focused ->
                view.background = if (focused) glow(view) else null
                if (focused) line.onFocus?.invoke()
            }
            holder.item.background = if (holder.item.isFocused) glow(holder.item) else null
        }

        fun paint(holder: LineHolder, on: Boolean) {
            val color = if (on) MARK else Color.WHITE
            holder.lead.setTextColor(color)
            holder.label.setTextColor(color)
            holder.label.setTypeface(null, if (on) Typeface.BOLD else Typeface.NORMAL)
        }

        /** Moves the highlight without rebinding, so the focused row keeps focus. */
        fun mark(list: RecyclerView, index: Int) {
            val old = marked
            marked = index
            (list.findViewHolderForAdapterPosition(old) as? LineHolder)?.let { paint(it, false) }
            (list.findViewHolderForAdapterPosition(index) as? LineHolder)?.let { paint(it, true) }
        }
    }

    private const val ROW_DP = 30
    private const val ROW_GAP_DP = 3
    private const val VISIBLE_ROWS = 8
    private const val MARK = 0xFFE9C8FF.toInt()
    private const val SEASON_PREVIEW_MS = 260L
    private const val KEPT_SEASONS = 3

    /** A list that scrolls inside its glass box and never grows past it. */
    private fun list(card: LinearLayout, lines: Lines, rows: Int = VISIBLE_ROWS): RecyclerView {
        val list = RecyclerView(card.context).apply {
            layoutManager = LinearLayoutManager(context)
            adapter = lines
            itemAnimator = null
            overScrollMode = View.OVER_SCROLL_NEVER
            isFocusable = false
            descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
            isVerticalScrollBarEnabled = false
            setHasFixedSize(true)
        }
        card.addView(list, LinearLayout.LayoutParams(-1, card.px(rows * (ROW_DP + ROW_GAP_DP))).apply { topMargin = card.px(3) })
        return list
    }

    private fun focusRow(list: RecyclerView, index: Int) {
        list.scrollToPosition(index)
        list.post { list.findViewHolderForAdapterPosition(index)?.itemView?.requestFocus() }
    }

    /**
     * Seasons on the left, the chosen season's episodes on the right. Both lists
     * scroll inside their boxes; resting on a season shows its episodes.
     */
    fun show(host: ViewGroup, show: TvShow, watch: View) {
        if (blocked(host, "tv:" + show.id, show.title, show.genres.map { it.name }, watch)) return
        if (!once(host, "tv:" + show.id)) return
        val seasons = show.seasons
        if (seasons.isEmpty()) return
        val resume = show.episodeToWatch
        val first = resume?.season?.let { wanted -> seasons.indexOfFirst { it.number == wanted.number } }
            ?.takeIf { it >= 0 } ?: 0
        host.post {
            val owner = host.findViewTreeLifecycleOwner() ?: return@post
            val scope = owner.lifecycleScope
            val context = host.context.applicationContext
            val seasonsCard = card(host, "Seasons (${seasons.size})", R.drawable.vod_action_episodes)
            val episodesCard = card(host, "Episodes", R.drawable.vod_action_episodes)
            (episodesCard.layoutParams as LinearLayout.LayoutParams).apply { weight = 2.2f; marginStart = host.px(10) }
            val episodesTitle = (episodesCard.getChildAt(0) as ViewGroup).getChildAt(1) as TextView
            val seasonLines = Lines()
            val episodeLines = Lines()
            val seasonList = list(seasonsCard, seasonLines)
            val episodeList = list(episodesCard, episodeLines)
            // The few seasons last looked at stay in memory; older ones are fetched again.
            val kept = object : LinkedHashMap<String, List<Episode>>(4, .75f, true) {
                override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, List<Episode>>?) = size > KEPT_SEASONS
            }
            var shown = -1
            var loading: Job? = null
            var preview: Runnable? = null

            fun play(view: View, season: Season, episode: Episode) {
                val name = episode.title ?: "Episode ${episode.number}"
                view.findNavController().navigate(R.id.action_global_player, Bundle().apply {
                    putString("id", episode.id)
                    putString("title", show.title)
                    putString("subtitle", "S${season.number} · E${episode.number}  $name")
                    putSerializable("videoType", episodeType(show, episode, season))
                })
            }

            fun open(index: Int, focusEpisodes: Boolean) {
                val season = seasons.getOrNull(index) ?: return
                if (index == shown && loading?.isActive != true) {
                    if (focusEpisodes && episodeLines.itemCount > 0) focusRow(episodeList, episodeLines.marked.coerceAtLeast(0))
                    return
                }
                shown = index
                seasonLines.mark(seasonList, index)
                episodesTitle.text = "Episodes · " + seasonName(season)
                loading?.cancel()
                loading = scope.launch {
                    val episodes = kept[season.id] ?: run {
                        episodeLines.submit(listOf(Line("", "Loading…", "")))
                        val loaded = withContext(Dispatchers.IO) { episodesOf(context, show, season) }
                        if (loaded.isNotEmpty()) kept[season.id] = loaded
                        loaded
                    }
                    if (episodes.isEmpty()) {
                        episodeLines.submit(listOf(Line("", "No episodes found", "")))
                        return@launch
                    }
                    val next = episodes.indexOfFirst { resume != null && it.id == resume.id }
                    val start = if (next >= 0) next else 0
                    episodeLines.submit(episodes.mapIndexed { at, episode ->
                        Line(
                            lead = "E${episode.number}",
                            label = episode.title ?: "Episode ${episode.number}",
                            trail = progress(episode, at == next),
                            tag = if (at == start) FIRST_EPISODE else null,
                        ) { view -> play(view, season, episode) }
                    }, mark = next)
                    if (focusEpisodes) focusRow(episodeList, start) else episodeList.scrollToPosition(start)
                }
            }

            seasonLines.submit(seasons.mapIndexed { index, season ->
                Line(
                    lead = "S${season.number}",
                    label = seasonName(season),
                    trail = "›",
                    onFocus = {
                        // Passing over seasons does not fetch each one; resting on one does.
                        preview?.let { seasonList.removeCallbacks(it) }
                        preview = Runnable { open(index, false) }.also { seasonList.postDelayed(it, SEASON_PREVIEW_MS) }
                    },
                ) {
                    preview?.let { seasonList.removeCallbacks(it) }
                    open(index, true)
                }
            }, mark = first)
            seasonList.scrollToPosition(first)
            seasonList.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
                override fun onViewAttachedToWindow(view: View) = Unit
                override fun onViewDetachedFromWindow(view: View) {
                    preview?.let { seasonList.removeCallbacks(it) }
                    loading?.cancel()
                }
            })
            open(first, false)
        }
    }

    private fun seasonName(season: Season) =
        season.title?.takeIf { it.isNotBlank() } ?: if (season.number == 0) "Specials" else "Season ${season.number}"

    private fun progress(episode: Episode, next: Boolean): String {
        val history = episode.watchHistory
        return when {
            episode.isWatched -> "✓ Watched"
            history != null && history.durationMillis > 0L ->
                "▶ ${(history.lastPlaybackPositionMillis * 100L / history.durationMillis).coerceIn(1L, 99L)}%"
            next -> "▶ Up next"
            else -> "▶"
        }
    }

    /** The season's episodes with what was watched, saved the same way the old season page saved them. */
    private suspend fun episodesOf(context: android.content.Context, show: TvShow, season: Season): List<Episode> {
        val provider = UserPreferences.currentProvider ?: return emptyList()
        val episodes = season.episodes.ifEmpty {
            withTimeoutOrNull(10_000L) { runCatching { provider.getEpisodesBySeason(season.id) }.getOrNull() }.orEmpty()
        }.sortedBy { it.number }
        if (episodes.isEmpty()) return episodes
        runCatching {
            val database = com.streamflixreborn.streamflix.database.AppDatabase.getInstance(context)
            val byId = episodes.associateBy { it.id }
            episodes.map { it.id }.chunked(400).forEach { chunk ->
                database.episodeDao().getByIds(chunk).forEach { saved -> byId[saved.id]?.merge(saved) }
            }
            val showRef = TvShow(show.id)
            val seasonRef = Season(season.id)
            episodes.forEach { it.tvShow = showRef; it.season = seasonRef }
            database.episodeDao().insertAll(episodes)
        }
        return episodes
    }
}
