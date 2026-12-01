package com.charmiptv.app

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableArray
import com.streamflixreborn.streamflix.charm.VodRecentForHost
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

/**
 * Lets the Live TV and Search screens list VOD titles: recently watched,
 * stopped part way (Continue Watching), and search matches.
 * Small daemon worker threads; never blocks the UI thread. Any failure
 * (no VOD provider chosen yet, database busy, network down) resolves to an
 * empty list so the screen simply hides that row or section.
 */
class CharmVodHistoryModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "CharmVodHistory"

  private fun rows(list: List<VodRecentForHost.Entry>): WritableArray {
    val rows = Arguments.createArray()
    for (entry in list) {
      rows.pushMap(Arguments.createMap().apply {
        putString("id", entry.id)
        putString("kind", entry.kind)
        putString("title", entry.title)
        if (entry.image.isNullOrBlank()) putNull("image") else putString("image", entry.image)
        putDouble("playedAt", entry.playedAt.toDouble())
        putInt("progress", entry.progress)
        if (entry.detail.isNullOrBlank()) putNull("detail") else putString("detail", entry.detail)
      })
    }
    return rows
  }

  @ReactMethod
  fun recent(limit: Double, promise: Promise) {
    val max = limit.toInt().coerceIn(1, 20)
    worker.execute {
      promise.resolve(rows(runCatching { VodRecentForHost.read(reactApplicationContext, max) }.getOrDefault(emptyList())))
    }
  }

  @ReactMethod
  fun continueWatching(limit: Double, promise: Promise) {
    val max = limit.toInt().coerceIn(1, 20)
    worker.execute {
      promise.resolve(rows(runCatching { VodRecentForHost.continueWatching(reactApplicationContext, max) }.getOrDefault(emptyList())))
    }
  }

  /** Movies and series from the chosen VOD provider. Only the newest request does network work. */
  @ReactMethod
  fun search(query: String, limit: Double, promise: Promise) {
    val max = limit.toInt().coerceIn(1, 40)
    val text = query.trim().take(80)
    val request = latestSearch.incrementAndGet()
    searchWorker.execute {
      // A newer search was typed while this one waited: skip it.
      if (text.length < 2 || request != latestSearch.get()) {
        promise.resolve(Arguments.createArray())
        return@execute
      }
      promise.resolve(rows(runCatching { VodRecentForHost.search(text, max, SEARCH_TIMEOUT_MS) }.getOrDefault(emptyList())))
    }
  }

  private companion object {
    const val SEARCH_TIMEOUT_MS = 12_000L
    val latestSearch = AtomicLong(0)
    val worker = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "CharmVodHistory").apply { isDaemon = true }
    }
    // Separate, so a slow provider search never delays the Live TV rows.
    val searchWorker = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "CharmVodSearch").apply { isDaemon = true }
    }
  }
}
