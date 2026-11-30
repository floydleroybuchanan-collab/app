package com.streamflixreborn.streamflix.fragments.search

import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.KeyEvent
import android.view.animation.AlphaAnimation
import android.view.animation.Animation
import android.view.inputmethod.EditorInfo
import android.widget.Toast
import androidx.fragment.app.Fragment
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.flowWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.leanback.widget.OnChildViewHolderSelectedListener
import androidx.recyclerview.widget.RecyclerView
import com.streamflixreborn.streamflix.R
import com.streamflixreborn.streamflix.adapters.AppAdapter
import com.streamflixreborn.streamflix.database.AppDatabase
import com.streamflixreborn.streamflix.databinding.FragmentSearchTvBinding
import com.streamflixreborn.streamflix.models.Category
import com.streamflixreborn.streamflix.models.Movie
import com.streamflixreborn.streamflix.models.TvShow
import com.streamflixreborn.streamflix.utils.CacheUtils
import com.streamflixreborn.streamflix.utils.LoggingUtils
import com.streamflixreborn.streamflix.utils.UserPreferences
import com.streamflixreborn.streamflix.utils.VoiceRecognitionHelper
import com.streamflixreborn.streamflix.utils.hideKeyboard
import com.streamflixreborn.streamflix.utils.viewModelsFactory
import kotlinx.coroutines.launch
import androidx.navigation.fragment.findNavController
import com.streamflixreborn.streamflix.providers.Provider
import com.streamflixreborn.streamflix.providers.IptvProvider

class SearchTvFragment : Fragment() {

    private companion object {
        const val LIVE_PAUSE_MS = 380L
        const val LIVE_MIN_LETTERS = 2
    }

    private var hasAutoCleared409: Boolean = false
    private var _binding: FragmentSearchTvBinding? = null
    private val binding get() = _binding!!

    private val database by lazy { AppDatabase.getInstance(requireContext()) }
    private val viewModel by viewModelsFactory { SearchViewModel(database, browseWhenEmpty = false) }
    private var isGlobalSearchChecked: Boolean = false
    private var currentGridColumns: Int = 1
    /** 0 = everything, 1 = movies only, 2 = series only. */
    private var resultFilter: Int = 0
    private var lastResults: List<AppAdapter.Item> = emptyList()
    private var lastHasMore: Boolean = false
    /** Posters in the grid right now; chips only point Down at a grid that has some. */
    private var shownCount: Int = 0
    /** Query and filter last put in the grid: a new one starts again at the first poster. */
    private var shownKey: String? = null
    /** A recent chip or voice search was used: land on the first poster once results arrive. */
    private var focusResultsWhenReady = false

    private val appAdapter by lazy {
        AppAdapter().apply {
            onMovieClickListener = { movie ->
                com.streamflixreborn.streamflix.charm.VodSearchRecents.add(requireContext(), viewModel.query)
                switchProviderIfNeeded(movie.providerName)
                findNavController().navigate(
                    SearchTvFragmentDirections.actionSearchToMovie(id = movie.id)
                )
            }
            onTvShowClickListener = { tvShow ->
                com.streamflixreborn.streamflix.charm.VodSearchRecents.add(requireContext(), viewModel.query)
                switchProviderIfNeeded(tvShow.providerName)
                findNavController().navigate(
                    SearchTvFragmentDirections.actionSearchToTvShow(
                        id = tvShow.id,
                        poster = tvShow.poster,
                        banner = tvShow.banner,
                    )
                )
            }
        }
    }

    private lateinit var voiceHelper: VoiceRecognitionHelper

    private fun switchProviderIfNeeded(providerName: String?) {
        val targetName = providerName?.takeIf { it.isNotBlank() } ?: return
        if (targetName == UserPreferences.currentProvider?.name) return

        val targetProvider = Provider.providers.keys.find { it.name == targetName } ?: return
        UserPreferences.currentProvider = targetProvider
        Toast.makeText(
            requireContext(),
            getString(R.string.switching_to_provider, targetName),
            Toast.LENGTH_SHORT,
        ).show()
    }

    override fun onCreateView(
        inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?
    ): View {
        _binding = FragmentSearchTvBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)

        initializeSearch()

        viewLifecycleOwner.lifecycleScope.launch {
            viewModel.state.flowWithLifecycle(lifecycle, Lifecycle.State.STARTED).collect { state ->

                when (state) {
                    is State.Searching, is State.GlobalSearching -> {
                        // A new global search: its first answer starts at the top again.
                        if (state is State.GlobalSearching) shownKey = null
                        binding.isLoading.apply {
                            root.visibility = View.VISIBLE
                            pbIsLoading.visibility = View.VISIBLE
                            gIsLoadingRetry.visibility = View.GONE
                        }
                        appAdapter.isLoading = false
                        appAdapter.setOnLoadMoreListener(null)
                    }
                    is State.SearchingMore -> appAdapter.isLoading = true
                    is State.SuccessSearching -> {
                        displaySearch(state.results, state.hasMore)
                        appAdapter.isLoading = false
                        binding.vgvSearch.visibility = View.VISIBLE
                        binding.isLoading.root.visibility = View.GONE
                        if (focusResultsWhenReady && viewModel.query.isNotBlank()) {
                            focusResultsWhenReady = false
                            if (shownCount > 0) binding.vgvSearch.post { _binding?.vgvSearch?.requestFocus() }
                        }
                    }
                    is State.SuccessGlobalSearching -> {
                        displayGlobalSearch(state.providerResults)
                        appAdapter.isLoading = false
                        binding.vgvSearch.visibility = View.VISIBLE
                        binding.isLoading.root.visibility = View.GONE
                    }
                    is State.FailedSearching -> {
                        focusResultsWhenReady = false
                        val code = (state.error as? retrofit2.HttpException)?.code()
                        if (code == 409 && !hasAutoCleared409) {
                            hasAutoCleared409 = true
                            CacheUtils.clearAppCache(requireContext())
                            Toast.makeText(requireContext(), getString(R.string.clear_cache_done_409), Toast.LENGTH_SHORT).show()
                            if (appAdapter.isLoading) appAdapter.isLoading = false
                            viewModel.search(viewModel.query)
                            return@collect
                        }
                        Toast.makeText(requireContext(), state.error.message ?: "", Toast.LENGTH_SHORT).show()
                        if (appAdapter.isLoading) {
                            appAdapter.isLoading = false
                        } else {
                            binding.isLoading.apply {
                                pbIsLoading.visibility = View.GONE
                                gIsLoadingRetry.visibility = View.VISIBLE
                                btnIsLoadingRetry.setOnClickListener { viewModel.search(viewModel.query) }
                                btnIsLoadingClearCache.setOnClickListener {
                                    CacheUtils.clearAppCache(requireContext())
                                    Toast.makeText(requireContext(), getString(R.string.clear_cache_done), Toast.LENGTH_SHORT).show()
                                    viewModel.search(viewModel.query)
                                }
                                btnIsLoadingErrorDetails.setOnClickListener {
                                    LoggingUtils.showErrorDialog(requireContext(), state.error)
                                }
                                binding.vgvSearch.visibility = View.INVISIBLE
                                binding.etSearch.nextFocusDownId = binding.isLoading.btnIsLoadingRetry.id
                                binding.isLoading.btnIsLoadingRetry.nextFocusUpId = binding.etSearch.id
                            }
                        }
                    }
                }
            }
        }
    }

    override fun onDestroyView() {
        super.onDestroyView()
        binding.etSearch.removeCallbacks(liveSearch)
        voiceHelper.stopRecognition()
        _binding = null
    }

    /** Results appear while typing: a short pause after two letters searches. */
    private val liveSearch = Runnable {
        val current = _binding ?: return@Runnable
        if (isGlobalSearchChecked) return@Runnable
        val typed = current.etSearch.text?.toString().orEmpty().trim()
        if (typed == viewModel.query.trim()) return@Runnable
        if (typed.isEmpty() || typed.length >= LIVE_MIN_LETTERS) viewModel.search(typed)
    }

    private fun showRecents() {
        val current = _binding ?: return
        val empty = current.etSearch.text.isNullOrBlank()
        com.streamflixreborn.streamflix.charm.VodSearchRecents.show(current.llSearchRecents, empty) { query ->
            // Filling the box hides the chip row, and with it the focused chip.
            // Park focus on the Global search switch right above, then hand it
            // to the first poster when the results come in.
            current.llGlobalSearch.requestFocus()
            focusResultsWhenReady = true
            current.etSearch.setText(query)
            current.etSearch.setSelection(query.length)
            current.etSearch.removeCallbacks(liveSearch)
            viewModel.search(query)
        }
        val recents = current.llSearchRecents.visibility == View.VISIBLE
        current.tvSearchHint.visibility = if (empty) View.VISIBLE else View.GONE
        current.tvSearchHint.text = if (recents) "Recent searches" else "Type two letters or more. Movies and series show up as you type."
        wireFocus()
    }

    /**
     * Explicit D-pad links between the search box, the Global search switch,
     * the chip rows and the results. The chip rows are plain containers that
     * cannot take focus themselves, so pointing Down at a row went nowhere and
     * the recent-search chips could not be reached. Down from a chip goes to
     * the results only when there are some, so focus never drops into an
     * empty grid and sticks there.
     */
    private fun wireFocus() {
        val current = _binding ?: return
        fun chips(row: android.widget.LinearLayout): List<View> =
            if (row.visibility != View.VISIBLE) emptyList()
            else (0 until row.childCount).map { row.getChildAt(it) }
        val recents = chips(current.llSearchRecents)
        val filters = chips(current.llSearchFilter)
        (recents + filters).forEach { chip ->
            if (chip.id == View.NO_ID) chip.id = View.generateViewId()
            chip.isFocusableInTouchMode = true
        }
        val hasResults = shownCount > 0 && current.vgvSearch.visibility == View.VISIBLE
        val chosenFilter = filters.getOrNull(resultFilter) ?: filters.firstOrNull()
        // A failed search pointed Down at Retry; once it is hidden that link went nowhere.
        current.etSearch.nextFocusDownId = current.llGlobalSearch.id
        current.llGlobalSearch.nextFocusDownId = when {
            recents.isNotEmpty() -> recents.first().id
            chosenFilter != null -> chosenFilter.id
            hasResults -> current.vgvSearch.id
            else -> current.llGlobalSearch.id
        }
        (recents + filters).forEach { chip ->
            chip.nextFocusUpId = current.llGlobalSearch.id
            chip.nextFocusDownId = if (hasResults) current.vgvSearch.id else chip.id
        }
        current.vgvSearch.nextFocusUpId = aboveResultsId()
    }

    /** Where Up from the top line of results goes: the chosen filter chip, else the Global search switch. */
    private fun aboveResultsId(): Int {
        val current = _binding ?: return View.NO_ID
        val row = current.llSearchFilter
        if (row.visibility == View.VISIBLE && row.childCount > 0) {
            val chip = row.getChildAt(resultFilter.coerceIn(0, row.childCount - 1))
            if (chip.id != View.NO_ID) return chip.id
        }
        return current.llGlobalSearch.id
    }

    private fun submitSearch(): Boolean {
        val query = binding.etSearch.text?.toString().orEmpty()
        binding.etSearch.removeCallbacks(liveSearch)
        com.streamflixreborn.streamflix.charm.VodSearchRecents.add(requireContext(), query)
        hideKeyboard()

        if (isGlobalSearchChecked) {
            if (query.isBlank()) {
                Toast.makeText(requireContext(), getString(R.string.search_empty_query), Toast.LENGTH_SHORT).show()
                return true
            }
            val currentLanguage = UserPreferences.currentProvider?.language ?: "es"
            viewModel.searchGlobal(query, currentLanguage)
        } else {
            viewModel.search(query)
        }
        return true
    }

    private fun initializeSearch() {
        val isIptv = UserPreferences.currentProvider is IptvProvider
        val hintStringRes = if (isIptv) R.string.search_input_hint_iptv else R.string.search_input_hint
        binding.etSearch.hint = getString(hintStringRes)

        binding.llGlobalSearch.nextFocusUpId = binding.etSearch.id
        binding.vgvSearch.nextFocusUpId = binding.llGlobalSearch.id

        binding.llGlobalSearch.setOnClickListener {
            isGlobalSearchChecked = !isGlobalSearchChecked
            binding.ivGlobalSearchSwitch.setImageResource(
                if (isGlobalSearchChecked) R.drawable.ic_switch_on else R.drawable.ic_switch_off
            )
        }

        binding.etSearch.apply {
            setOnEditorActionListener { _, actionId, event ->
                val isSubmitAction =
                    actionId == EditorInfo.IME_ACTION_SEARCH ||
                        actionId == EditorInfo.IME_ACTION_DONE ||
                        actionId == EditorInfo.IME_NULL
                val isSubmitKey =
                    event?.action == KeyEvent.ACTION_DOWN &&
                        (event.keyCode == KeyEvent.KEYCODE_ENTER ||
                            event.keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER)

                if (isSubmitAction || isSubmitKey) {
                    return@setOnEditorActionListener submitSearch()
                }
                return@setOnEditorActionListener false
            }

            setOnKeyListener { _, keyCode, event ->
                if (event.action != KeyEvent.ACTION_DOWN) {
                    return@setOnKeyListener false
                }

                if (keyCode == KeyEvent.KEYCODE_BACK) {
                    return@setOnKeyListener focusSearchContent()
                }

                if (
                    keyCode == KeyEvent.KEYCODE_ENTER ||
                    keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER ||
                    keyCode == KeyEvent.KEYCODE_SEARCH
                ) {
                    return@setOnKeyListener submitSearch()
                }

                false
            }

            addTextChangedListener(object : TextWatcher {
                override fun afterTextChanged(s: Editable?) {
                    binding.etSearch.removeCallbacks(liveSearch)
                    binding.etSearch.postDelayed(liveSearch, if (s.isNullOrBlank()) 0L else LIVE_PAUSE_MS)
                    showRecents()
                    if (s.isNullOrBlank()) {
                                val isIptv = UserPreferences.currentProvider is IptvProvider
        val hintStringRes = if (isIptv) R.string.search_input_hint_iptv else R.string.search_input_hint
        binding.etSearch.hint = getString(hintStringRes)
                    }
                }
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            })
        }

        val blink = AlphaAnimation(1f, 0.3f).apply {
            duration = 500
            repeatCount = Animation.INFINITE
            repeatMode = Animation.REVERSE
        }

        fun restoreHint(current: com.streamflixreborn.streamflix.databinding.FragmentSearchTvBinding) {
            val isIptv = UserPreferences.currentProvider is IptvProvider
            current.etSearch.hint = getString(if (isIptv) R.string.search_input_hint_iptv else R.string.search_input_hint)
        }

        // The voice screen answers after this page comes back, so every
        // callback re-reads the binding: the page may have closed meanwhile.
        voiceHelper = VoiceRecognitionHelper(
            fragment = this,
            onResult = voiceResult@{ query ->
                val current = _binding ?: return@voiceResult
                current.etSearch.removeCallbacks(liveSearch)
                current.etSearch.setText(query)
                current.etSearch.setSelection(query.length)
                current.etSearch.removeCallbacks(liveSearch)
                focusResultsWhenReady = true
                com.streamflixreborn.streamflix.charm.VodSearchRecents.add(requireContext(), query)
                viewModel.search(query)
            },
            onError = voiceError@{ msg ->
                val current = _binding ?: return@voiceError
                context?.let { Toast.makeText(it, msg, Toast.LENGTH_SHORT).show() }
                current.btnSearchVoice.clearAnimation()
                restoreHint(current)
            },
            onListeningStateChanged = voiceState@{ listening ->
                val current = _binding ?: return@voiceState
                if (listening) {
                    current.btnSearchVoice.startAnimation(blink)
                    current.etSearch.hint = getString(R.string.voice_prompt)
                } else {
                    current.btnSearchVoice.clearAnimation()
                    restoreHint(current)
                }
            }
        )

        binding.btnSearchVoice.apply {
            requestFocus()
            visibility = if (voiceHelper.isAvailable()) View.VISIBLE else View.GONE
            setOnClickListener { if (!voiceHelper.isListening) voiceHelper.startWithPermissionCheck() }
        }

        listOf(binding.btnSearchClear, binding.btnSearchVoice, binding.llGlobalSearch).forEach { view ->
            view.setOnKeyListener { _, keyCode, event ->
                if (event.action == KeyEvent.ACTION_DOWN && keyCode == KeyEvent.KEYCODE_BACK) {
                    focusSearchContent()
                } else {
                    false
                }
            }
        }

        binding.btnSearchClear.setOnClickListener {
            binding.etSearch.setText("")
                    val isIptv = UserPreferences.currentProvider is IptvProvider
        val hintStringRes = if (isIptv) R.string.search_input_hint_iptv else R.string.search_input_hint
        binding.etSearch.hint = getString(hintStringRes)
            viewModel.search("")
        }

        // Focus that lands on the grid itself (its poster was replaced by a new
        // search, or nothing is laid out yet) is invisible and looks frozen.
        // Hand it to the selected poster, or back to the search controls.
        binding.vgvSearch.setOnFocusChangeListener { grid, hasFocus ->
            if (!hasFocus) return@setOnFocusChangeListener
            grid.post {
                val current = _binding ?: return@post
                val vgv = current.vgvSearch
                if (!vgv.isFocused) return@post
                val poster = vgv.findViewHolderForAdapterPosition(vgv.selectedPosition)?.itemView
                    ?: vgv.getChildAt(0)
                if (poster == null || !poster.requestFocus()) current.llGlobalSearch.requestFocus()
            }
        }

        binding.vgvSearch.apply {
            adapter = appAdapter.apply {
                stateRestorationPolicy = RecyclerView.Adapter.StateRestorationPolicy.PREVENT_WHEN_EMPTY
            }
            setItemSpacing(resources.getDimension(R.dimen.search_spacing).toInt())
            addOnChildViewHolderSelectedListener(object : OnChildViewHolderSelectedListener() {
                override fun onChildViewHolderSelected(
                    parent: RecyclerView,
                    child: RecyclerView.ViewHolder?,
                    position: Int,
                    subposition: Int,
                ) {
                    child?.itemView?.nextFocusUpId =
                        if (position in 0 until currentGridColumns) aboveResultsId()
                        else View.NO_ID
                }
            })
        }

        com.streamflixreborn.streamflix.charm.VodSearchRecents.glass(binding.clSearch, binding.etSearch)
        com.streamflixreborn.streamflix.charm.VodSearchRecents.glass(binding.llGlobalSearch, binding.llGlobalSearch)
        showRecents()

        binding.root.requestFocus()
    }

    private fun focusSearchContent(): Boolean {
        val hasResults = appAdapter.itemCount > 0 && binding.vgvSearch.visibility == View.VISIBLE
        return when {
            hasResults -> {
                binding.vgvSearch.requestFocus()
            }
            binding.llGlobalSearch.visibility == View.VISIBLE -> {
                binding.llGlobalSearch.requestFocus()
            }
            else -> false
        }
    }

    private fun displaySearch(list: List<AppAdapter.Item>, hasMore: Boolean) {
        lastResults = list
        lastHasMore = hasMore
        currentGridColumns = 6
        binding.vgvSearch.setNumColumns(currentGridColumns)

        // Posters only: movies and series. The grid wraps to a new line every six
        // posters and scrolls inside its own area, however many results there are.
        val movies = list.count { it is Movie }
        val series = list.count { it is TvShow }
        // The choice is offered only when both kinds were found.
        if (movies == 0 || series == 0) resultFilter = 0
        com.streamflixreborn.streamflix.charm.VodSearchRecents.filters(
            binding.llSearchFilter,
            if (movies > 0 && series > 0) listOf("All (${movies + series})", "Movies ($movies)", "Series ($series)") else emptyList(),
            resultFilter,
        ) { choice ->
            if (choice != resultFilter) {
                resultFilter = choice
                displaySearch(lastResults, lastHasMore)
            }
        }
        val shown = list.filter {
            when (resultFilter) {
                1 -> it is Movie
                2 -> it is TvShow
                else -> it is Movie || it is TvShow
            }
        }.onEach {
            when (it) {
                is Movie -> it.itemType = AppAdapter.Type.MOVIE_GRID_TV_ITEM
                is TvShow -> it.itemType = AppAdapter.Type.TV_SHOW_GRID_TV_ITEM
            }
        }
        shownCount = shown.size
        // A new search or filter starts at the first poster. Without this the
        // grid kept the old selection, which could be past the end of the new
        // list, so moving Down into it found no poster and focus stuck.
        val key = viewModel.query + "#" + resultFilter
        if (key != shownKey) {
            shownKey = key
            binding.vgvSearch.selectedPosition = 0
        }
        showRecents()

        appAdapter.submitList(shown)

        if (hasMore && viewModel.query != "") {
            appAdapter.setOnLoadMoreListener { viewModel.loadMore() }
        } else {
            appAdapter.setOnLoadMoreListener(null)
        }
    }

    private fun displayGlobalSearch(providerResults: List<ProviderResult>) {
        val categories = providerResults.map { providerResult ->
            val headerTitle = when (val state = providerResult.state) {
                is ProviderResult.State.Loading -> "${providerResult.provider.name} - ${getString(R.string.searching)}"
                is ProviderResult.State.Error -> "${providerResult.provider.name} - ${getString(R.string.search_error)}"
                is ProviderResult.State.Success -> {
                    val count = state.results.size
                    val resultText = if (count == 1) getString(R.string.result) else getString(R.string.results)
                    "${providerResult.provider.name} - $count $resultText"
                }
            }

            val items = (providerResult.state as? ProviderResult.State.Success)?.results?.onEach {
                when (it) {
                    is Movie -> it.itemType = AppAdapter.Type.MOVIE_TV_ITEM
                    is TvShow -> it.itemType = AppAdapter.Type.TV_SHOW_TV_ITEM
                }
            } ?: emptyList()

            Category(name = headerTitle, list = items).apply {
                itemType = AppAdapter.Type.CATEGORY_TV_ITEM
            }
        }

        com.streamflixreborn.streamflix.charm.VodSearchRecents.filters(binding.llSearchFilter, emptyList(), 0) {}
        shownCount = categories.size
        // Providers answer one by one; only a new global search goes back to the top.
        val key = "global"
        if (key != shownKey) {
            shownKey = key
            binding.vgvSearch.selectedPosition = 0
        }
        currentGridColumns = 1
        binding.vgvSearch.setNumColumns(currentGridColumns) // La lista de categorías es una sola columna vertical
        appAdapter.submitList(categories)
        appAdapter.setOnLoadMoreListener(null)
        showRecents()
    }
}
