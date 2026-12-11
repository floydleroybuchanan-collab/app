package com.charmiptv.app

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.provider.OpenableColumns
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.streamflixreborn.streamflix.charm.VodProfile
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.Executors

/**
 * Profiles, native side: tells VOD which profile is on screen (its own
 * database files and rules), removes a deleted profile's data, and picks a
 * profile picture from the device.
 *
 * Pictures are cropped square, scaled to 384 px and saved as JPEG no larger
 * than 100 KB in the app's private files, so a profile picture never costs
 * more than that on disk or more than a small bitmap while it is shown.
 */
class CharmProfileModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context) {

  override fun getName(): String = "CharmProfile"

  private var pending: Promise? = null
  private var pendingProfile: String = ""

  private val listener = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      onPicked(requestCode, resultCode, data)
    }
  }

  init {
    context.addActivityEventListener(listener)
  }

  override fun invalidate() {
    context.removeActivityEventListener(listener)
    pending?.reject("cancelled", "Closed")
    pending = null
    super.invalidate()
  }

  @ReactMethod
  fun activate(id: String, rulesJson: String, promise: Promise) {
    worker.execute {
      // VOD opens this profile's own database the next time it reads one.
      val changed = runCatching { VodProfile.activate(id, rulesJson) }.getOrDefault(false)
      promise.resolve(changed)
    }
  }

  /** A parent typed the PIN in Settings: VOD settings open for the rest of this profile's session. */
  @ReactMethod
  fun unlockSettings(unlocked: Boolean, promise: Promise) {
    VodProfile.settingsUnlocked = unlocked
    promise.resolve(true)
  }

  /**
   * A per-app device key (Android's ANDROID_ID, different for every app and
   * signing key) so one TV gets one free trial. The account service stores
   * only a hash of it.
   */
  @ReactMethod(isBlockingSynchronousMethod = true)
  fun trialDeviceIdSync(): String =
    runCatching { android.provider.Settings.Secure.getString(context.contentResolver, android.provider.Settings.Secure.ANDROID_ID) }.getOrNull().orEmpty()

  /** A parent PIN recovery code such as "K7QF-29XM" (no 0/O or 1/I), from the secure random source. */
  @ReactMethod
  fun recoveryCode(promise: Promise) {
    val letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    val random = java.security.SecureRandom()
    val code = (0 until 8).map { letters[random.nextInt(letters.length)] }.joinToString("")
    promise.resolve(code.substring(0, 4) + "-" + code.substring(4))
  }

  @ReactMethod
  fun deleteData(id: String, promise: Promise) {
    worker.execute {
      val ok = runCatching {
        val vod = VodProfile.deleteData(context, id)
        photosFor(id).forEach { it.delete() }
        vod
      }.getOrDefault(false)
      promise.resolve(ok)
    }
  }

  @ReactMethod
  fun pickPhoto(profileId: String, promise: Promise) {
    if (!SAFE_ID.matches(profileId)) { promise.reject("unreadable", "Bad profile"); return }
    val activity = context.currentActivity ?: run { promise.reject("no_picker", "No screen"); return }
    pending?.reject("cancelled", "Replaced")
    pending = promise
    pendingProfile = profileId
    val get = Intent(Intent.ACTION_GET_CONTENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE)
    val open = Intent(Intent.ACTION_OPEN_DOCUMENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE)
    // Many TV boxes have no document picker; try both, then report that there is none.
    for (intent in listOf(get, open)) {
      try {
        activity.startActivityForResult(intent, REQUEST)
        return
      } catch (_: ActivityNotFoundException) {
      } catch (_: SecurityException) {
      }
    }
    pending = null
    promise.reject("no_picker", "No picture picker on this device")
  }

  private fun onPicked(requestCode: Int, resultCode: Int, data: Intent?) {
    if (requestCode != REQUEST) return
    val promise = pending ?: return
    pending = null
    val uri = data?.data
    if (resultCode != Activity.RESULT_OK || uri == null) {
      promise.reject("cancelled", "No picture chosen")
      return
    }
    val profile = pendingProfile
    worker.execute {
      try {
        val file = savePhoto(uri, profile)
        promise.resolve(Arguments.createMap().apply {
          putString("uri", Uri.fromFile(file).toString())
          putDouble("bytes", file.length().toDouble())
        })
      } catch (e: TooLarge) {
        promise.reject("too_large", "Picture too large")
      } catch (e: Throwable) {
        promise.reject("unreadable", "Picture could not be read")
      }
    }
  }

  /** Keeps only [uri] among this profile's pictures (none when blank): old and unsaved ones are removed. */
  @ReactMethod
  fun keepPhoto(profileId: String, uri: String, promise: Promise) {
    worker.execute {
      val keep = fileFor(uri)?.absolutePath
      photosFor(profileId).filter { it.absolutePath != keep }.forEach { it.delete() }
      promise.resolve(true)
    }
  }

  /** Removes a picked picture that was not saved. */
  @ReactMethod
  fun discardPhoto(uri: String, promise: Promise) {
    worker.execute {
      promise.resolve(fileFor(uri)?.delete() == true)
    }
  }

  private fun photoDir() = File(context.filesDir, "profile-photos")

  private fun photosFor(profileId: String): List<File> {
    if (!SAFE_ID.matches(profileId)) return emptyList()
    return photoDir().listFiles()?.filter { it.name.startsWith("$profileId-") && it.name.endsWith(".jpg") }.orEmpty()
  }

  /** Only files inside this app's own picture folder are ever touched. */
  private fun fileFor(uri: String): File? {
    val path = runCatching { Uri.parse(uri).path }.getOrNull() ?: return null
    val file = File(path)
    val dir = photoDir().canonicalFile
    return file.canonicalFile.takeIf { it.parentFile == dir && it.name.endsWith(".jpg") }
  }

  private class TooLarge : Exception()

  private fun savePhoto(uri: Uri, profileId: String): File {
    val resolver = context.contentResolver
    val declared = runCatching {
      resolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
        if (c.moveToFirst() && !c.isNull(0)) c.getLong(0) else -1L
      }
    }.getOrNull() ?: -1L
    if (declared > MAX_SOURCE_BYTES) throw TooLarge()

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    val width = bounds.outWidth
    val height = bounds.outHeight
    if (width <= 0 || height <= 0) throw IllegalArgumentException("Not a picture")
    if (width.toLong() * height > MAX_SOURCE_PIXELS) throw TooLarge()

    // Decode at the smallest power-of-two size still at least TARGET px, so a
    // large photo never needs its full size in memory.
    var sample = 1
    while (minOf(width, height) / (sample * 2) >= TARGET) sample *= 2
    val decoded = resolver.openInputStream(uri)?.use {
      BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
    } ?: throw IllegalArgumentException("Not a picture")

    val rotation = runCatching {
      resolver.openInputStream(uri)?.use { stream ->
        when (ExifInterface(stream).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
          ExifInterface.ORIENTATION_ROTATE_90 -> 90f
          ExifInterface.ORIENTATION_ROTATE_180 -> 180f
          ExifInterface.ORIENTATION_ROTATE_270 -> 270f
          else -> 0f
        }
      }
    }.getOrNull() ?: 0f

    var square: Bitmap? = null
    try {
      val side = minOf(decoded.width, decoded.height)
      val scale = TARGET.toFloat() / side
      val matrix = Matrix().apply {
        postScale(minOf(1f, scale), minOf(1f, scale))
        if (rotation != 0f) postRotate(rotation)
      }
      square = Bitmap.createBitmap(decoded, (decoded.width - side) / 2, (decoded.height - side) / 2, side, side, matrix, true)
      var bytes = compress(square, MAX_OUTPUT_BYTES)
      if (bytes == null) {
        // Still too big at the lowest quality: use a smaller picture.
        val smaller = Bitmap.createScaledBitmap(square, SMALL, SMALL, true)
        if (smaller !== square) square.recycle()
        square = smaller
        bytes = compress(square, MAX_OUTPUT_BYTES) ?: throw TooLarge()
      }
      val dir = photoDir().apply { mkdirs() }
      val file = File(dir, "$profileId-${System.currentTimeMillis()}.jpg")
      file.writeBytes(bytes)
      return file
    } finally {
      if (square != null && square !== decoded) square.recycle()
      decoded.recycle()
    }
  }

  private fun compress(bitmap: Bitmap, limit: Int): ByteArray? {
    var quality = 88
    while (quality >= 40) {
      val out = ByteArrayOutputStream()
      bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
      if (out.size() <= limit) return out.toByteArray()
      quality -= 8
    }
    return null
  }

  private companion object {
    const val REQUEST = 0x5052 // "PR"
    const val TARGET = 384
    const val SMALL = 256
    const val MAX_OUTPUT_BYTES = 100 * 1024
    const val MAX_SOURCE_BYTES = 20L * 1024 * 1024
    const val MAX_SOURCE_PIXELS = 100_000_000L
    val SAFE_ID = Regex("^[a-z0-9]{1,24}$")
    val worker = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "CharmProfile").apply { isDaemon = true }
    }
  }
}
