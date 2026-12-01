package com.charmiptv.app
import expo.modules.splashscreen.SplashScreenManager

import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.FocusFinder
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.View
import android.view.ViewGroup
import android.graphics.Rect
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.content.Context

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.views.view.ReactViewGroup
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

import expo.modules.ReactActivityDelegateWrapper

class MainActivity : ReactActivity() {

  override fun onStart() {
    EpgImportCoordinator.appVisible = true
    super.onStart()
  }

  override fun onStop() {
    super.onStop()
    EpgImportCoordinator.appVisible = false
  }

  private var lastAcceptedDirectionalRepeatAt = 0L
  private var lastAcceptedDirectionalKeyCode = -1
  private var emittedLongPressKeyCode = -1
  private var shellBoundaryKeyDown = -1
  private var lastShellInteractionAt = 0L
  private var lastRailRevealAt = 0L
  private fun testId(view: View): String =
    view.getTag(com.facebook.react.R.id.react_test_id) as? String ?: ""

  private fun within(view: View?, ancestor: View): Boolean {
    var at = view
    while (at != null) {
      if (at === ancestor) return true
      at = at.parent as? View
    }
    return false
  }

  private fun visible(view: View?): Boolean {
    if (view == null || !view.isAttachedToWindow || !view.isShown || !view.getGlobalVisibleRect(Rect())) return false
    var ancestor: View? = view
    while (ancestor != null) {
      if (ancestor.alpha <= 0f) return false
      ancestor = ancestor.parent as? View
    }
    return true
  }

  private fun findTagged(view: View, id: String): View? {
    if (testId(view) == id && visible(view)) return view
    if (view is ViewGroup) for (index in 0 until view.childCount) {
      findTagged(view.getChildAt(index), id)?.let { return it }
    }
    return null
  }

  private fun focusContentFromRail(root: View, rail: View?, focus: View): Boolean {
    val page = findTagged(root, "phase9-guide-groups-drawer") ?: findTagged(root, "purple-tv-page")
      ?: findTagged(root, "purple-tv-guide-page") ?: return false
    val next = focus.focusSearch(View.FOCUS_RIGHT)
    fun usable(view: View?): Boolean = view != null && view !== page && visible(view) &&
      view.isEnabled && view.isFocusable && within(view, page) && (rail == null || !within(view, rail)) &&
      !(view is ReactViewGroup && view.isTVFocusGuide) &&
      view !is android.widget.ScrollView && view !is android.widget.HorizontalScrollView
    // RN TV autoFocus guides expose only themselves to getFocusables() when
    // focus is outside. Walk mounted children instead of accepting that sentinel
    // or restoring a clipped, previously focused descendant behind the viewport.
    val targets = TvFocusTraversal.targets(page, { view ->
      if (!visible(view) || (view is ViewGroup && view.descendantFocusability == ViewGroup.FOCUS_BLOCK_DESCENDANTS)) emptyList()
      else if (view is ViewGroup) (0 until view.childCount).map(view::getChildAt) else emptyList()
    }, ::usable)
    return TvFocusTraversal.transfer(
      listOfNotNull(next?.takeIf(::usable)) + targets,
      { it.requestFocus(View.FOCUS_RIGHT) },
      { usable(currentFocus) },
      { focus.requestFocus() },
    )
  }

  private fun sharesRow(a: View, b: View): Boolean {
    val first = IntArray(2).also(a::getLocationOnScreen)
    val second = IntArray(2).also(b::getLocationOnScreen)
    return first[1] < second[1] + b.height && second[1] < first[1] + a.height
  }

  /** LEFT stays in the page only for a real neighbor on the same row, never a diagonal one. */
  private fun hasLeftNeighborInRow(focus: View, page: View): Boolean {
    val next = FocusFinder.getInstance().findNextFocus(page as? ViewGroup ?: return false, focus, View.FOCUS_LEFT)
    return next != null && next !== focus && visible(next) && sharesRow(focus, next)
  }

  /**
   * Move LEFT to the same-row neighbour found INSIDE the page. Android's own
   * window-wide search measures layout boxes, and the closed drawer still lies
   * under the rail (0-257px), so it beat real neighbours such as the page's own
   * Drawer button and focus was lost on an invisible list.
   */
  /**
   * A page can come back with no focused view (returning from the player while
   * its preferred-focus request raced the closing screen, a drawer row removed
   * while focused) and then every key seems dead. The first D-pad/OK press
   * re-enters the visible page: its focus guide restores the last-focused
   * control, or the first one. Never while the player or a modal owns the remote.
   */
  private fun restoreLostFocus(event: android.view.KeyEvent): Boolean {
    if (event.action != android.view.KeyEvent.ACTION_DOWN || currentFocus != null) return false
    if (vodImmersive || TvRemoteModule.pointerActive) return false
    val context = TvRemoteModule.remoteContext
    if (context == "player" || context == "modal") return false
    when (event.keyCode) {
      android.view.KeyEvent.KEYCODE_DPAD_UP, android.view.KeyEvent.KEYCODE_DPAD_DOWN,
      android.view.KeyEvent.KEYCODE_DPAD_LEFT, android.view.KeyEvent.KEYCODE_DPAD_RIGHT,
      android.view.KeyEvent.KEYCODE_DPAD_CENTER, android.view.KeyEvent.KEYCODE_ENTER -> Unit
      else -> return false
    }
    val decor = window?.decorView ?: return false
    val shell = findTagged(decor, "purple-tv-shell")
    // Multiview renders its own full-screen canvas instead of the shell, so it
    // never had this safety net: once a recycled picker row took focus with it,
    // every key was dead and nothing could recover. Its overlays opt in with
    // the tag below and are tried before the page beneath them.
    val containers = if (shell == null) {
      listOfNotNull(findTagged(decor, "charm-overlay-root"))
    } else listOfNotNull(
      findTagged(shell, "purple-main-drawer"),
      findTagged(shell, "purple-tv-guide-page") ?: findTagged(shell, "purple-tv-page"),
    )
    if (containers.isEmpty()) return false
    for (container in containers) {
      // Same physical walk as focusContentFromRail: never ask a focus guide to
      // restore a remembered row that may be clipped behind the viewport.
      fun usable(view: View?): Boolean = view != null && view !== container && visible(view) &&
        view.isEnabled && view.isFocusable && within(view, container) &&
        !(view is ReactViewGroup && view.isTVFocusGuide) &&
        view !is android.widget.ScrollView && view !is android.widget.HorizontalScrollView
      val targets = TvFocusTraversal.targets(container, { view ->
        if (!visible(view) || (view is ViewGroup && view.descendantFocusability == ViewGroup.FOCUS_BLOCK_DESCENDANTS)) emptyList()
        else if (view is ViewGroup) (0 until view.childCount).map(view::getChildAt) else emptyList()
      }, ::usable)
      if (TvFocusTraversal.transfer(targets.take(3), { it.requestFocus() }, { usable(currentFocus) }, {})) return true
    }
    return false
  }

  private fun focusLeftNeighborInRow(focus: View, page: View): Boolean {
    if (nativeVodOwnsFocus()) return false
    val next = FocusFinder.getInstance().findNextFocus(page as? ViewGroup ?: return false, focus, View.FOCUS_LEFT)
      ?: return false
    if (next === focus || !visible(next) || !sharesRow(focus, next)) return false
    return next.requestFocus(View.FOCUS_LEFT)
  }

  private fun hasTaggedAncestor(view: View?, id: String): Boolean {
    var at = view
    while (at != null) {
      if (testId(at) == id) return true
      at = at.parent as? View
    }
    return false
  }

  /**
   * A rail or edge control that was removed while focused never reports blur, so
   * its remote claim can outlive it. Such a stale claim must not swallow keys.
   */
  private fun ownerMatchesFocus(context: String, key: String): Boolean {
    val focus = currentFocus ?: return true
    return when (context) {
      "icon_rail" -> hasTaggedAncestor(focus, "purple-icon-rail")
      "drawer_edge" -> key != "LEFT" || run {
        var page: View? = focus
        while (page != null && testId(page) != "purple-tv-page") page = page.parent as? View
        page == null || !hasLeftNeighborInRow(focus, page)
      }
      else -> true
    }
  }

  private fun selectedRailItem(view: View): View? {
    if (view.getTag(com.facebook.react.R.id.view_tag_native_id) == "purple-icon-rail-selected") return view
    if (view is ViewGroup) for (index in 0 until view.childCount) {
      selectedRailItem(view.getChildAt(index))?.let { return it }
    }
    return null
  }

  /** UI-thread precondition for removing a rail: it cannot retain focus. */
  fun prepareIconRailHide(shellTag: Int): Boolean {
    val root = window.decorView.findViewById<View>(shellTag) ?: return true
    if (testId(root) != "purple-tv-shell") return false
    val rail = findTagged(root, "purple-icon-rail") ?: return true
    val focus = currentFocus ?: return true
    if (!within(focus, rail)) return true
    return focusContentFromRail(root, rail, focus)
  }

  /** Resolve physical page/rail boundaries against this window's live views. */
  private fun routeShellBoundary(event: android.view.KeyEvent): Boolean {
    if (event.action != android.view.KeyEvent.ACTION_DOWN || TvRemoteModule.pointerActive) return false
    // The full-screen VOD player owns Left/Right for seeking and its controls.
    if (vodImmersive) return false
    val focus = currentFocus ?: return false
    var shell: View? = focus
    while (shell != null && testId(shell) != "purple-tv-shell") shell = shell.parent as? View
    val root = shell ?: return false
    val now = android.os.SystemClock.elapsedRealtime()
    if (now - lastShellInteractionAt >= 500L) {
      lastShellInteractionAt = now
      emitRemoteEvent("CharmShellInteraction", root.id.toString())
    }
    val key = event.keyCode
    if (key != android.view.KeyEvent.KEYCODE_DPAD_LEFT &&
        key != android.view.KeyEvent.KEYCODE_DPAD_RIGHT && key != android.view.KeyEvent.KEYCODE_BACK) return false
    val openDrawer = findTagged(root, "purple-main-drawer")
    if (openDrawer != null && within(focus, openDrawer) && key != android.view.KeyEvent.KEYCODE_BACK &&
        TvRemoteModule.remoteContext != "main_drawer") {
      // Focus is plainly in the drawer even though its remote owner was reset elsewhere.
      if (event.repeatCount == 0) {
        val right = key == android.view.KeyEvent.KEYCODE_DPAD_RIGHT
        emitRemoteEvent("CharmDrawerEdge", if (right) "RIGHT" else "LEFT")
        if (right) moveFocusOntoPageAfterDrawer()
      }
      return true
    }
    val rail = findTagged(root, "purple-icon-rail")
    if (rail == null) {
      // NativeGuideView handles its own timeline/channel-column boundary.
      // Preview action controls use the same groups destination at their edge.
      if (key != android.view.KeyEvent.KEYCODE_DPAD_LEFT || focus is NativeGuideView ||
          focus is EditText || TvRemoteModule.remoteContext == "modal" || TvRemoteModule.remoteContext == "main_drawer") return false
      val guidePage = findTagged(root, "purple-tv-guide-page")
      val page = guidePage ?: findTagged(root, "purple-tv-page") ?: return false
      if (!within(focus, page)) return false
      if (hasLeftNeighborInRow(focus, page)) return focusLeftNeighborInRow(focus, page)
      if (guidePage != null) {
        if (event.repeatCount == 0) emitRemoteEvent("CharmGuideGroupsRequestOpen", "")
      } else if (now - lastRailRevealAt >= 400L) {
        // A held Left carries straight on to the rail, so a repeat may reveal it too.
        lastRailRevealAt = now
        emitRemoteEvent("CharmIconRailReveal", root.id.toString())
      }
      return true
    }
    val groupsDrawer = findTagged(root, "phase9-guide-groups-drawer")
    if (key == android.view.KeyEvent.KEYCODE_DPAD_LEFT && event.repeatCount > 0 &&
        groupsDrawer != null && within(focus, groupsDrawer)) {
      // Holding Left from the Guide stops in the playlist drawer. Android's own
      // search would otherwise carry on onto the rail beside it.
      return true
    }
    val onRail = within(focus, rail)
    if (onRail && (key == android.view.KeyEvent.KEYCODE_DPAD_LEFT || key == android.view.KeyEvent.KEYCODE_BACK)) {
      // Address the shell that actually owns native focus. A generic key event
      // also reaches an open groups drawer and can start a competing handoff.
      if (event.repeatCount == 0) emitRemoteEvent("CharmIconRailOpenMain", root.id.toString())
      return true
    }
    if (onRail && key == android.view.KeyEvent.KEYCODE_DPAD_RIGHT) {
      // Native VOD buttons are not React focusables. Transfer focus directly
      // into the existing VOD Fragment instead of relying on an RN guide's
      // stale nextFocusRight tag or looking only at React children.
      val vod = vodInputOwner as? CharmVodSurfaceManager.Surface
      if (vod != null && visible(vod) && vod.restoreNativeFocus()) return true
      focusContentFromRail(root, rail, focus)
      // Failure leaves focus on the rail, never on a hidden/stale node.
      return true
    }
    if (key != android.view.KeyEvent.KEYCODE_DPAD_LEFT || focus is EditText || focus is NativeGuideView) return false
    if (TvRemoteModule.remoteContext == "modal" || TvRemoteModule.remoteContext == "guide_groups") return false
    val page = findTagged(root, "purple-tv-page") ?: return false
    if (!within(focus, page)) return false
    if (hasLeftNeighborInRow(focus, page)) return focusLeftNeighborInRow(focus, page)
    // Direct native handoff to the current route's icon: it needs no React
    // state, so it works from the first frame after startup. A page with no icon
    // of its own (a route outside the rail) enters at the rail's first item.
    val destination = selectedRailItem(rail)
      ?: rail.getFocusables(View.FOCUS_FORWARD).firstOrNull { it !== rail && visible(it) && it.isEnabled }
    destination?.requestFocus()
    return true
  }

  private val selectHoldHandler = Handler(Looper.getMainLooper())
  private var selectHoldKeyCode = -1
  private var selectHoldContext: String? = null
  private var selectLongTriggered = false
  private val selectLongPressRunnable = Runnable {
    val owner = selectHoldContext
    if (
      selectHoldKeyCode != -1 &&
        !selectLongTriggered &&
        (owner == "guide" || owner == "player") &&
        TvRemoteModule.remoteContext == owner
    ) {
      selectLongTriggered = true
      emitRemoteEvent("TvRemoteQuickActions", owner)
    }
  }

  // The only Android Activity owns native VOD and host remote input together.
  // The callback belongs to the mounted RN native view and is detached with it.
  private var vodInputOwner: Any? = null
  private var vodKeyHandler: ((android.view.KeyEvent) -> Boolean)? = null
  private var vodBackHandler: (() -> Boolean)? = null
  private var vodBackKeyDownConsumed = false
  private var vodImmersive = false

  private val drawerFocusWatcher = android.view.ViewTreeObserver.OnGlobalFocusChangeListener { _, now ->
    if (now != null && TvRemoteModule.remoteContext == "main_drawer") {
      val drawer = findTagged(window.decorView, "purple-main-drawer")
      if (drawer != null && !within(now, drawer)) emitRemoteEvent("CharmDrawerFocusLeft", "")
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    window.decorView.viewTreeObserver.addOnGlobalFocusChangeListener(drawerFocusWatcher)
  }

  override fun onDetachedFromWindow() {
    window.decorView.viewTreeObserver.removeOnGlobalFocusChangeListener(drawerFocusWatcher)
    super.onDetachedFromWindow()
  }

  fun setVodImmersive(playing: Boolean) { vodImmersive = playing }

  /** Runs once the drawer has released focus, so RIGHT lands on the visible page. */
  private fun moveFocusOntoPageAfterDrawer() {
    for (delay in longArrayOf(120L, 240L, 420L)) window.decorView.postDelayed({
      if (TvRemoteModule.remoteContext != "main_drawer") {
        val vod = vodInputOwner as? CharmVodSurfaceManager.Surface
        if (vod != null && visible(vod)) {
          if (!nativeVodOwnsFocus()) vod.restoreNativeFocus()
        } else {
          val shell = findTagged(window.decorView, "purple-tv-shell")
          val focus = currentFocus
          val page = shell?.let { findTagged(it, "purple-tv-page") }
          if (shell != null && focus != null && page != null && !within(focus, page)) {
            focusContentFromRail(shell, findTagged(shell, "purple-icon-rail"), focus)
          }
        }
      }
    }, delay)
  }

  fun attachVodInput(
    owner: Any,
    onKey: (android.view.KeyEvent) -> Boolean,
    onBack: () -> Boolean,
  ) {
    vodInputOwner = owner
    vodKeyHandler = onKey
    vodBackHandler = onBack
  }

  fun detachVodInput(owner: Any) {
    if (vodInputOwner !== owner) return
    vodInputOwner = null
    vodKeyHandler = null
    vodBackHandler = null
    vodBackKeyDownConsumed = false
    vodImmersive = false
  }

  /** Synchronous LEFT handoff from native VOD to the active rail control. */
  fun focusVodRailFromContent(): Boolean {
    // Use the shell containing the actual VOD Surface. Expo Tabs can keep
    // inactive shells in its view tree; window-wide search can focus a stale
    // invisible rail in a different tab.
    var shell: View? = vodInputOwner as? View
    while (shell != null && testId(shell) != "purple-tv-shell")
      shell = shell.parent as? View
    val activeShell = shell?.takeIf { visible(it) } ?: return false
    val rail = findTagged(activeShell, "purple-icon-rail") ?: return false
    val focused = findTagged(rail, "purple-icon-rail-video-ondemand")
    val candidate = focused ?: rail.getFocusables(View.FOCUS_FORWARD)
      .firstOrNull { it !== rail && visible(it) && it.isEnabled }
    return candidate?.requestFocus(View.FOCUS_LEFT) == true
  }

  private fun nativeVodOwnsFocus(): Boolean =
    (vodInputOwner as? View)?.let { container ->
      val focused = currentFocus
      focused != null && within(focused, container)
    } == true

  override fun onBackPressed() {
    // A touch phone has no focused VOD view, so ask the phone VOD directly: Back pops a title or genre page.
    val phoneVodHasBack = (vodInputOwner as? CharmVodSurfaceManager.Surface)?.phoneCanGoBack() == true
    if ((nativeVodOwnsFocus() || phoneVodHasBack) && vodBackHandler?.invoke() == true) return
    super.onBackPressed()
  }

  override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
    if (vodBackKeyDownConsumed && event.action == android.view.KeyEvent.ACTION_UP &&
        event.keyCode == android.view.KeyEvent.KEYCODE_BACK) {
      vodBackKeyDownConsumed = false
      return true
    }
    // Media3 hides its controls by clearing focus; the next key must still reach it.
    // Also ask the surface directly: after a few plays the immersive flag could
    // be stale, so keys went to the app instead and the controls never returned.
    val vodPlayerOnScreen = vodImmersive ||
      (vodInputOwner as? CharmVodSurfaceManager.Surface)?.playerShown() == true
    if (vodPlayerOnScreen && event.action == android.view.KeyEvent.ACTION_DOWN && !nativeVodOwnsFocus()) {
      (vodInputOwner as? CharmVodSurfaceManager.Surface)?.restoreNativeFocus()
    }
    if (nativeVodOwnsFocus() && vodKeyHandler?.invoke(event) == true) {
      if (event.action == android.view.KeyEvent.ACTION_DOWN && event.keyCode == android.view.KeyEvent.KEYCODE_BACK)
        vodBackKeyDownConsumed = true
      return true
    }
    if (event.action == android.view.KeyEvent.ACTION_UP && event.keyCode == shellBoundaryKeyDown) {
      shellBoundaryKeyDown = -1
      return true
    }
    if (restoreLostFocus(event)) {
      shellBoundaryKeyDown = event.keyCode
      return true
    }
    if (routeShellBoundary(event)) {
      shellBoundaryKeyDown = event.keyCode
      return true
    }
    // Android TV EditText consumes D-pad Up/Down as cursor movement. Settings
    // fields are single-line controls, so move focus to the adjacent control and
    // dismiss the keyboard instead of trapping the user inside the field.
    if (event.action == android.view.KeyEvent.ACTION_DOWN && event.repeatCount == 0 && currentFocus is EditText) {
      val direction = when (event.keyCode) {
        android.view.KeyEvent.KEYCODE_DPAD_UP -> View.FOCUS_UP
        android.view.KeyEvent.KEYCODE_DPAD_DOWN -> View.FOCUS_DOWN
        else -> 0
      }
      if (direction != 0) {
        val field = currentFocus as EditText
        val next = field.focusSearch(direction)
        (getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)?.hideSoftInputFromWindow(field.windowToken, 0)
        // Retain the field when no adjacent control can take focus.
        if (next != null && next !== field) next.requestFocus()
        return true
      }
    }
    // TiViMate-style central action router: hardware media/channel buttons are
    // semantic events only while the fullscreen player owns remote input.
    if (
      event.action == android.view.KeyEvent.ACTION_DOWN &&
        event.repeatCount == 0 &&
        TvRemoteModule.remoteContext == "player" &&
        !TvRemoteModule.pointerActive
    ) {
      val shortcut = when (event.keyCode) {
        android.view.KeyEvent.KEYCODE_CHANNEL_UP, android.view.KeyEvent.KEYCODE_PAGE_UP -> "CHANNEL_UP"
        android.view.KeyEvent.KEYCODE_CHANNEL_DOWN, android.view.KeyEvent.KEYCODE_PAGE_DOWN -> "CHANNEL_DOWN"
        android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, android.view.KeyEvent.KEYCODE_MEDIA_PLAY, android.view.KeyEvent.KEYCODE_MEDIA_PAUSE -> "MEDIA_PLAY_PAUSE"
        else -> null
      }
      if (shortcut != null) {
        emitRemoteEvent("TvRemoteShortcut", shortcut)
        return true
      }
    }

    // TiViMate-style window action router: classify OK/Select once per physical
    // hold at the Activity boundary. Fire TV remotes do not all emit repeatCount
    // events, so repeat-based long-press detection can fall through as a short
    // Guide click and open ProgramModal/Watch Now underneath Quick Actions.
    val selectKey =
      event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_CENTER ||
        event.keyCode == android.view.KeyEvent.KEYCODE_ENTER ||
        event.keyCode == android.view.KeyEvent.KEYCODE_NUMPAD_ENTER ||
        event.keyCode == android.view.KeyEvent.KEYCODE_BUTTON_A
    if (selectKey && !TvRemoteModule.pointerActive) {
      val context = TvRemoteModule.remoteContext
      if (
        event.action == android.view.KeyEvent.ACTION_DOWN &&
          selectHoldKeyCode == -1 &&
          (context == "guide" || context == "player")
      ) {
        selectHoldKeyCode = event.keyCode
        selectHoldContext = context
        selectLongTriggered = false
        selectHoldHandler.removeCallbacks(selectLongPressRunnable)
        selectHoldHandler.postDelayed(
          selectLongPressRunnable,
          ViewConfiguration.getLongPressTimeout().toLong(),
        )
        // Do not let the child view see the initial DOWN until the hold is
        // classified. That is what prevents Watch Now / normal click bleed.
        return true
      }
      if (selectHoldKeyCode == event.keyCode) {
        if (event.action == android.view.KeyEvent.ACTION_DOWN) {
          // Consume vendor repeat events too; the timer is the sole classifier.
          return true
        }
        if (event.action == android.view.KeyEvent.ACTION_UP) {
          selectHoldHandler.removeCallbacks(selectLongPressRunnable)
          val owner = selectHoldContext
          val wasLong = selectLongTriggered
          selectHoldKeyCode = -1
          selectHoldContext = null
          selectLongTriggered = false
          if (wasLong) return true
          // A route/modal transition during the hold owns the release. Never
          // replay a short click into a different surface.
          if (owner == null || TvRemoteModule.remoteContext != owner) return true

          if (owner == "player") emitRemoteEvent("TvRemoteKey", "SELECT")

          // Re-inject one clean short click below this Activity override. Guide
          // gets a normal NativeGuideView DOWN/UP pair; Player controls retain
          // normal Android Pressable activation while JS gets one semantic key.
          val down = android.view.KeyEvent(
            event.downTime,
            event.eventTime,
            android.view.KeyEvent.ACTION_DOWN,
            event.keyCode,
            0,
            event.metaState,
            event.deviceId,
            event.scanCode,
            event.flags,
            event.source,
          )
          val up = android.view.KeyEvent(
            event.downTime,
            event.eventTime,
            android.view.KeyEvent.ACTION_UP,
            event.keyCode,
            0,
            event.metaState,
            event.deviceId,
            event.scanCode,
            event.flags,
            event.source,
          )
          super.dispatchKeyEvent(down)
          super.dispatchKeyEvent(up)
          return true
        }
      }
    }

    // Generic long Down/Back remains repeat-driven because those actions are
    // repeat/navigation semantics, not click-vs-hold classification.
    if (
      event.action == android.view.KeyEvent.ACTION_DOWN &&
        event.repeatCount > 0 &&
        emittedLongPressKeyCode != event.keyCode
    ) {
      val longKey = when (event.keyCode) {
        android.view.KeyEvent.KEYCODE_DPAD_DOWN -> "DOWN"
        android.view.KeyEvent.KEYCODE_BACK -> "BACK"
        else -> null
      }
      if (longKey != null) {
        emittedLongPressKeyCode = event.keyCode
        emitRemoteEvent("TvRemoteLongPress", longKey)
      }
    } else if (
      event.action == android.view.KeyEvent.ACTION_UP &&
        event.keyCode == emittedLongPressKeyCode
    ) {
      emittedLongPressKeyCode = -1
    }

    // A held Left never runs on through a drawer or off the rail: each of those
    // steps (playlist drawer -> drawer 1 -> rail -> drawer 1) is its own press.
    if (event.action == android.view.KeyEvent.ACTION_DOWN && event.repeatCount > 0 &&
        event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_LEFT && !TvRemoteModule.pointerActive) {
      val holder = when (TvRemoteModule.remoteContext) {
        "guide_groups" -> "phase9-guide-groups-drawer"
        "main_drawer" -> "purple-main-drawer"
        "icon_rail" -> "purple-icon-rail"
        else -> null
      }
      // Only while focus really is there: a stale owner must never stop a page.
      if (holder != null && hasTaggedAncestor(currentFocus, holder)) return true
    }
    // Phase 9 remote ownership. Drawers own only their boundary transitions;
    // Up/Down/OK remain native focus events inside the active drawer.
    if (event.action == android.view.KeyEvent.ACTION_DOWN && event.repeatCount == 0 && !TvRemoteModule.pointerActive) {
      val context = TvRemoteModule.remoteContext
      val boundaryKey = when (event.keyCode) {
        android.view.KeyEvent.KEYCODE_DPAD_LEFT -> "LEFT"
        android.view.KeyEvent.KEYCODE_DPAD_RIGHT -> "RIGHT"
        android.view.KeyEvent.KEYCODE_BACK -> "BACK"
        else -> null
      }
      val owned =
        (context == "guide_groups" && (boundaryKey == "LEFT" || boundaryKey == "RIGHT" || boundaryKey == "BACK")) ||
          (context == "main_drawer" && (boundaryKey == "RIGHT" || boundaryKey == "LEFT")) ||
          // RIGHT is native focus traversal back into the visible page. Do not
          // round-trip it through JS: a screen transition can invalidate the
          // stored React node before the event arrives and make focus vanish.
          (context == "icon_rail" && (boundaryKey == "LEFT" || boundaryKey == "BACK")) ||
          (context == "drawer_edge" && boundaryKey == "LEFT")
      if (owned && boundaryKey != null && ownerMatchesFocus(context, boundaryKey)) {
        emitRemoteEvent("TvRemoteKey", boundaryKey)
        if (context == "main_drawer" && boundaryKey == "RIGHT") moveFocusOntoPageAfterDrawer()
        return true
      }
    }
    // Dedicated Channel/Page buttons provide safe one-page Guide jumps. They
    // never overload ordinary D-pad taps, so channel-by-channel focus remains
    // deterministic and a held arrow cannot accidentally trigger a page jump.
    if (
      event.action == android.view.KeyEvent.ACTION_DOWN &&
        event.repeatCount == 0 &&
        TvRemoteModule.guideNavigationActive &&
        !TvRemoteModule.pointerActive
    ) {
      val pageKey = when (event.keyCode) {
        android.view.KeyEvent.KEYCODE_CHANNEL_UP,
        android.view.KeyEvent.KEYCODE_PAGE_UP,
        android.view.KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "UP"
        android.view.KeyEvent.KEYCODE_CHANNEL_DOWN,
        android.view.KeyEvent.KEYCODE_PAGE_DOWN,
        android.view.KeyEvent.KEYCODE_MEDIA_NEXT -> "DOWN"
        else -> when (event.scanCode) {
          // ONN/vendor key layouts can leave the Android keyCode UNKNOWN while
          // retaining Linux channel / 10-channel scan codes.
          0x192, 0x1b8 -> "UP"
          0x193, 0x1b9 -> "DOWN"
          else -> null
        }
      }
      if (pageKey != null) {
        emitRemoteEvent("TvGuidePageKey", pageKey)
        return true
      }
    }

    val directional =
      event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_UP ||
        event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_DOWN ||
        event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_LEFT ||
        event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_RIGHT

    // Keep the first press and direction reversals instant. Held Guide repeats
    // use a bounded native cadence and never wait for a JS/paint acknowledgement;
    // that old cross-thread lock could release a repeat after a row was recycled.
    if (event.action == android.view.KeyEvent.ACTION_DOWN && directional) {
      val guideActive =
        TvRemoteModule.guideNavigationActive &&
          !TvRemoteModule.pointerActive
      if (event.repeatCount == 0) {
        lastAcceptedDirectionalKeyCode = event.keyCode
        lastAcceptedDirectionalRepeatAt = event.eventTime
      } else {
        val elapsed = event.eventTime - lastAcceptedDirectionalRepeatAt
        val sameDirection = event.keyCode == lastAcceptedDirectionalKeyCode
        if (sameDirection) {
          val repeatFloor = if (guideActive) TvRemoteModule.guideRepeatIntervalMs else MIN_DPAD_REPEAT_MS
          if (elapsed < repeatFloor) {
            return true
          }
        }
        lastAcceptedDirectionalKeyCode = event.keyCode
        lastAcceptedDirectionalRepeatAt = event.eventTime
      }
    } else if (event.action == android.view.KeyEvent.ACTION_UP && directional) {
      lastAcceptedDirectionalKeyCode = -1
      lastAcceptedDirectionalRepeatAt = 0L
    }

    val key: String? = if (event.action == android.view.KeyEvent.ACTION_DOWN) {
      when (event.keyCode) {
        android.view.KeyEvent.KEYCODE_DPAD_UP -> "UP"
        android.view.KeyEvent.KEYCODE_DPAD_DOWN -> "DOWN"
        android.view.KeyEvent.KEYCODE_DPAD_LEFT -> "LEFT"
        android.view.KeyEvent.KEYCODE_DPAD_RIGHT -> "RIGHT"
        android.view.KeyEvent.KEYCODE_DPAD_CENTER,
        android.view.KeyEvent.KEYCODE_ENTER,
        android.view.KeyEvent.KEYCODE_NUMPAD_ENTER,
        android.view.KeyEvent.KEYCODE_BUTTON_A -> "SELECT"
        android.view.KeyEvent.KEYCODE_BACK -> "BACK"
        else -> null
      }
    } else null
    val mirrorToJs = TvRemoteModule.pointerActive || TvRemoteModule.remoteContext == "player"
    if (key != null && mirrorToJs) {
      emitRemoteEvent("TvRemoteKey", key)
      // Pointer mode owns the D-pad entirely. Ordinary TV pages use Android's
      // native focus engine and must not receive a duplicate JS copy of the
      // same physical arrow; that duplicate was a source of focus drift.
      if (TvRemoteModule.pointerActive) return true
    }
    return super.dispatchKeyEvent(event)
  }

  private fun emitRemoteEvent(name: String, value: String) {
    try {
      val app = application as com.facebook.react.ReactApplication
      val rc = try { app.reactHost?.currentReactContext } catch (e: Throwable) { null }
        ?: try { app.reactNativeHost.reactInstanceManager.currentReactContext } catch (e: Throwable) { null }
      rc?.getJSModule(com.facebook.react.modules.core.DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        ?.emit(name, value)
    } catch (_: Throwable) {}
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // Prevent the Onn box / Android TV from dimming or launching a screensaver
    // while Charming MediaLab is active.
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

    // Set the theme to AppTheme BEFORE onCreate to support
    // coloring the background, status bar, and navigation bar.
    // This is required for expo-splash-screen.
    // setTheme(R.style.AppTheme);
    // @generated begin expo-splashscreen - expo prebuild (DO NOT MODIFY) sync-f3ff59a738c56c9a6119210cb55f0b613eb8b6af
    SplashScreenManager.registerOnActivity(this)
    // @generated end expo-splashscreen
    super.onCreate(null)
    enterImmersiveMode()
    (findViewById<android.view.ViewGroup>(android.R.id.content))?.let { content ->
      content.clipChildren = false
      content.clipToPadding = false
    }
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) enterImmersiveMode()
  }

  private fun enterImmersiveMode() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      window.insetsController?.let { controller ->
        controller.hide(
          android.view.WindowInsets.Type.statusBars() or
            android.view.WindowInsets.Type.navigationBars(),
        )
        controller.systemBarsBehavior =
          android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      }
      return
    }
    @Suppress("DEPRECATION")
    window.decorView.systemUiVisibility =
      View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
        View.SYSTEM_UI_FLAG_FULLSCREEN or
        View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
        View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
        View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
        View.SYSTEM_UI_FLAG_LAYOUT_STABLE
  }

  override fun getMainComponentName(): String = "main"

  override fun onDestroy() {
    selectHoldHandler.removeCallbacks(selectLongPressRunnable)
    selectHoldKeyCode = -1
    selectHoldContext = null
    selectLongTriggered = false
    // Static remote flags must never survive an Activity/bridge teardown.
    // A stale pointer flag consumes every D-pad key before Android focus sees it.
    TvRemoteModule.pointerActive = false
    TvRemoteModule.guideNavigationActive = false
    TvRemoteModule.remoteContext = "default"
    vodInputOwner = null
    vodKeyHandler = null
    vodBackHandler = null
    vodBackKeyDownConsumed = false
    super.onDestroy()
  }

  override fun createReactActivityDelegate(): ReactActivityDelegate {
    return ReactActivityDelegateWrapper(
          this,
          BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,
          object : DefaultReactActivityDelegate(
              this,
              mainComponentName,
              fabricEnabled
          ){})
  }

  override fun invokeDefaultOnBackPressed() {
      if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.R) {
          if (!moveTaskToBack(false)) {
              super.invokeDefaultOnBackPressed()
          }
          return
      }
      super.invokeDefaultOnBackPressed()
  }

  companion object {
    // Non-Guide screens retain the existing cap. Guide repeats use the
    // configurable device-profile cadence (72 ms Normal by default).
    private const val MIN_DPAD_REPEAT_MS = 48L
  }
}
