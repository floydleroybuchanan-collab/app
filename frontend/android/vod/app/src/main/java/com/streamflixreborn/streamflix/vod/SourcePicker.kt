package com.streamflixreborn.streamflix.vod

import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.HorizontalScrollView
import android.text.TextUtils
import android.widget.BaseAdapter
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.fragment.app.Fragment
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import com.streamflixreborn.streamflix.fragments.player.PlayerViewModel
import com.streamflixreborn.streamflix.models.Video
import kotlinx.coroutines.launch

/** One selection starts resolution. The list follows the actual app window, including split screen. */
object SourcePicker {
    /**
     * [closed] runs when the viewer closes the list without choosing (Close or
     * Back), never when a source is chosen or the screen is left.
     */
    fun show(fragment: Fragment, model: PlayerViewModel, currentId: String?, closed: (() -> Unit)? = null, selected: (Video.Server) -> Unit) {
        if (!fragment.isAdded || fragment.isRemoving) return
        // A source picked on the title page plays straight away. It is carried
        // whole: a Real-Debrid row is not in this player's list until searched.
        com.streamflixreborn.streamflix.charm.VodSourceRequest.takeChosen(model.contentType)?.let { wanted ->
            (model.sources.value.firstOrNull { it.id == wanted.id } ?: wanted).let { selected(it); return }
        }
        val context = fragment.requireContext()
        val density = context.resources.displayMetrics.density
        fun dp(value: Int) = (value * density).toInt()
        fun surface(fill: Int, stroke: Int) = GradientDrawable().apply {
            setColor(fill); cornerRadius = dp(12).toFloat(); setStroke(dp(1), stroke)
        }
        val root = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(16), dp(20), dp(8))
        }
        val title = TextView(context).apply {
            text = "Sources"; textSize = 24f; setTextColor(Color.WHITE)
            setPadding(0, 0, 0, dp(8)); isAccessibilityHeadingCompat()
        }
        val status = TextView(context).apply {
            textSize = 14f; setTextColor(0xFFD0BCD9.toInt()); setPadding(0, 0, 0, dp(12))
        }
        val list = ListView(context).apply {
            divider = ColorDrawable(Color.TRANSPARENT); dividerHeight = dp(8)
            selector = StateListDrawable().apply {
                addState(intArrayOf(android.R.attr.state_pressed), surface(0xCCB446FF.toInt(), Color.WHITE))
                addState(intArrayOf(android.R.attr.state_focused), surface(0xCCB446FF.toInt(), Color.WHITE))
                addState(intArrayOf(android.R.attr.state_selected), surface(0xCCB446FF.toInt(), Color.WHITE))
                addState(intArrayOf(), surface(0x1FFFFFFF, 0x59E2BEFF))
            }
            setDrawSelectorOnTop(false)
        }
        val footer = TextView(context).apply {
            text = "Select a source to play. A selected torrent may need preparation in your Real-Debrid account."
            textSize = 13f; setTextColor(0xFFD0BCD9.toInt()); setPadding(0, dp(12), 0, 0)
        }
        root.addView(title)
        root.addView(status)
        val controls = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL }
        root.addView(HorizontalScrollView(context).apply { addView(controls) })
        root.addView(list, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        root.addView(footer)
        var allRows = model.sources.value
        // The source that played this title (or show) last is marked so it is easy to find again.
        val last = VodLastSource.saved(model.contentType)
        var kind = 0
        var resolution = 0
        var readyOnly = false
        fun filtered() = allRows.filter { row ->
            val d = row.details
            (kind == 0 || (kind == 1 && d?.isDebrid != true) || (kind == 2 && d?.isDebrid == true)) &&
                (resolution == 0 || d?.height == resolution) &&
                (!readyOnly || d?.availability == SourceDetails.Availability.READY)
        }
        var rows = filtered()
        var detailsDialog: AlertDialog? = null
        fun showDetails(index: Int) {
            val row = rows.getOrNull(index) ?: return
            detailsDialog?.dismiss()
            detailsDialog = AlertDialog.Builder(context).setTitle("Source details")
                .setMessage(listOfNotNull(row.name, row.details?.badges, DeviceCompatibility.badge(row.details)).joinToString("\n\n"))
                .setPositiveButton("Close", null).show()
        }
        val adapter = object : BaseAdapter() {
            override fun getCount() = rows.size
            override fun getItem(position: Int) = rows[position]
            override fun getItemId(position: Int) = rows[position].id.hashCode().toLong()
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
                val row = rows[position]
                val item = convertView as? LinearLayout ?: LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(dp(16), dp(14), dp(16), dp(14))
                    // Children must not steal D-pad focus from the ListView selection.
                    isFocusable = false
                    addView(TextView(context).apply { textSize = 18f; isFocusable = false })
                    addView(TextView(context).apply {
                        textSize = 14f; isFocusable = false
                        setTextColor(0xFFD5C7E0.toInt()); setPadding(0, dp(6), 0, 0)
                    })
                }
                val details = row.details
                (item.getChildAt(0) as TextView).apply {
                    text = (if (row.id == currentId) "◉  " else "○  ") +
                        (if (details?.kind == SourceDetails.Kind.REAL_DEBRID) "🧲 " else "") + row.name
                    setTextColor(if (details?.kind == SourceDetails.Kind.REAL_DEBRID) 0xFFFF989E.toInt() else Color.WHITE)
                    // Keep the list scannable; full release names remain available in Details.
                    maxLines = 2; ellipsize = TextUtils.TruncateAt.END
                }
                (item.getChildAt(1) as TextView).text = listOfNotNull(
                    details?.badges?.takeIf { it.isNotBlank() }, DeviceCompatibility.badge(details),
                    if (position == 0) "★ Best" else null, if (last?.matches(row) == true) "↺ Played last" else null,
                    if (row.id == currentId) "Currently playing" else null).joinToString("  ·  ")
                return item
            }
        }
        list.adapter = adapter
        // Until the viewer moves in the list, the cursor stays on the top row, so
        // Real-Debrid sources arriving above the free ones are seen, not scrolled
        // off. Once they have moved, the row they are on is kept.
        var followTop = true
        fun updateRows() {
            val focusedId = rows.getOrNull(list.selectedItemPosition)?.id
            rows = filtered()
            adapter.notifyDataSetChanged()
            val at = rows.indexOfFirst { it.id == focusedId }
            if (rows.isNotEmpty()) list.setSelection(if (!followTop && at >= 0) at else 0)
            footer.text = "${rows.size} of ${allRows.size} sources · Hold OK / long press for full details. Ready means verified in your cloud, not guaranteed device compatibility."
        }
        fun filterButton(label: String, change: (Button) -> Unit) = Button(context).apply {
            text = label; textSize = 16f; isAllCaps = false
            setTextColor(Color.WHITE)
            background = StateListDrawable().apply {
                addState(intArrayOf(android.R.attr.state_focused), surface(0xCCB446FF.toInt(), Color.WHITE))
                addState(intArrayOf(), surface(0x339A5CF0, 0x73E2BEFF))
            }
            setOnClickListener { change(this); updateRows() }
            controls.addView(this)
        }
        filterButton("Type: All") { button -> kind = (kind + 1) % 3; button.text = "Type: " + listOf("All", "Direct", "Real-Debrid")[kind] }
        filterButton("Resolution: All") { button -> val heights = listOf(0,720,1080,2160); resolution = heights[(heights.indexOf(resolution)+1)%heights.size]; button.text = "Resolution: " + if(resolution==0) "All" else "${resolution}p" }
        filterButton("Availability: All") { button -> readyOnly = !readyOnly; button.text = if(readyOnly) "Ready in cloud" else "Availability: All" }
        list.setOnItemLongClickListener { _,_,index,_ -> showDetails(index); true }
        val detailButton = Button(context).apply { text="Details for selected source"; textSize=16f; isAllCaps=false; setOnClickListener { showDetails(list.selectedItemPosition.coerceAtLeast(0)) } }
        root.addView(detailButton)
        val dialog = AlertDialog.Builder(context).setView(root).setNegativeButton("Close", null).create()
        var picked = false
        var leaving = false
        list.setOnItemClickListener { _, _, index, _ ->
            val server = rows.getOrNull(index) ?: return@setOnItemClickListener
            picked = true
            dialog.dismiss()
            selected(server)
        }
        // Moving in the list (remote or touch) ends following the top row.
        list.setOnKeyListener { _, code, event ->
            if (event.action == android.view.KeyEvent.ACTION_DOWN &&
                (code == android.view.KeyEvent.KEYCODE_DPAD_UP || code == android.view.KeyEvent.KEYCODE_DPAD_DOWN)) followTop = false
            false
        }
        list.setOnScrollListener(object : android.widget.AbsListView.OnScrollListener {
            override fun onScrollStateChanged(view: android.widget.AbsListView?, state: Int) {
                if (state == android.widget.AbsListView.OnScrollListener.SCROLL_STATE_TOUCH_SCROLL) followTop = false
            }
            override fun onScroll(view: android.widget.AbsListView?, first: Int, visible: Int, total: Int) = Unit
        })
        val job = fragment.lifecycleScope.launch {
            model.sources.collect {
                allRows = it
                updateRows()
            }
        }
        val statusJob = fragment.lifecycleScope.launch {
            model.sourceStatus.collect { status.text = it.ifBlank { "Choose a stream • ${rows.size} sources" } }
        }
        val activityDecor = fragment.requireActivity().window.decorView
        val visible = Rect()
        fun fitWindow() {
            activityDecor.getWindowVisibleDisplayFrame(visible)
            val width = (visible.width().takeIf { it > 0 } ?: activityDecor.width)
            val height = (visible.height().takeIf { it > 0 } ?: activityDecor.height)
            if (width <= 0 || height <= 0) return
            val targetWidth = (width * .94f).toInt()
            val targetHeight = (height * .92f).toInt()
            dialog.window?.let { window ->
                if (window.attributes.width != targetWidth || window.attributes.height != targetHeight)
                    window.setLayout(targetWidth, targetHeight)
            }
        }
        val layoutListener = View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> fitWindow() }
        val observer = object : DefaultLifecycleObserver {
            override fun onStop(owner: LifecycleOwner) { leaving = true; dialog.dismiss() }
        }
        fragment.lifecycle.addObserver(observer)
        dialog.setOnDismissListener {
            detailsDialog?.dismiss(); detailsDialog = null
            job.cancel(); statusJob.cancel()
            fragment.lifecycle.removeObserver(observer)
            activityDecor.removeOnLayoutChangeListener(layoutListener)
            if (!picked && !leaving && fragment.isAdded) closed?.invoke()
        }
        dialog.show()
        dialog.window?.apply {
            setBackgroundDrawable(surface(0xE61A0A3C.toInt(), 0xFFC64DFF.toInt()))
            setDimAmount(.18f)
        }
        fitWindow()
        activityDecor.addOnLayoutChangeListener(layoutListener)
        list.requestFocus()
        val active = rows.indexOfFirst { it.id == currentId }
        // Opened during playback: stay on the source that is playing.
        if (active >= 0) { followTop = false; list.setSelection(active) }
        model.discoverDebrid()
    }
    private fun TextView.isAccessibilityHeadingCompat() {
        androidx.core.view.ViewCompat.setAccessibilityHeading(this, true)
    }
}
