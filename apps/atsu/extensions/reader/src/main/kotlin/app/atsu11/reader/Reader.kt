@file:JvmName("Reader")

package app.atsu11.reader

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.SystemClock
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.Toast
import app.reseam.runtime.Export
import moe.atsu.novel.NovelChapter
import moe.atsu.novel.NovelReaderActivity
import moe.atsu.novel.NovelSettings
import moe.atsu.novel.NovelTts
import moe.atsu.novel.NovelTts.Status
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.WeakHashMap

private const val ORIGIN = "https://elevenreader.io"
private const val LIBRARY = "$ORIGIN/reader/library"
private const val FOLLOW = "follow"
private val players = WeakHashMap<NovelTts, WeakReference<Player>>()
private val taps = WeakHashMap<WebView, Taps>()

private fun settings(context: Context) = context.getSharedPreferences("atsu11.settings", Context.MODE_PRIVATE)

@Export
fun listen(activity: NovelReaderActivity, paragraph: Int, offset: Int, chapter: String) {
    val novel = activity.intent.getStringExtra("mangaId")
    val tts = activity.model.tts(activity)
    if (novel != null && tts != null) {
        val player = players[tts]?.get() ?: Player(activity, tts, novel).also { players[tts] = WeakReference(it) }
        player.selecting = true
    }
    activity.listen(paragraph, offset, chapter)
    if (!settings(activity).getBoolean(FOLLOW, true)) tts?.`following$delegate`?.setValue(false)
}

@Export
fun restart(tts: NovelTts, paragraph: Int, offset: Int, chapter: String) {
    val player = players[tts]?.get() ?: return tts.restart(paragraph, offset, chapter)
    if (!player.selecting && tts.status == Status.Paused) return player.resume()
    player.selecting = false
    val source = tts.store.peek(chapter) ?: return player.failure("Atsu hasn't loaded this chapter.")
    player.start(source, paragraph, offset)
}

@Export
fun queue(tts: NovelTts, chapter: NovelChapter, paragraph: Int, offset: Int): Boolean {
    val player = players[tts]?.get() ?: return tts.queue(chapter, paragraph, offset)
    player.start(chapter, paragraph, offset, true)
    return true
}

@Export
fun fail(tts: NovelTts, reason: String) {
    players[tts]?.get()?.pause()
    tts.fail(reason)
}

@Export
fun pause(tts: NovelTts) {
    players[tts]?.get()?.pause()
    tts.pause()
}

@Export
fun end(tts: NovelTts) {
    players[tts]?.get()?.close() ?: tts.end()
}

@Export
fun settings(tts: NovelTts, value: NovelSettings) {
    val player = players[tts]?.get() ?: return tts.apply(value)
    tts.settings = value
    player.speed(value.ttsRate)
}

@Export
fun setSheet(activity: NovelReaderActivity, sheet: NovelReaderActivity.Sheet?) {
    if (sheet == NovelReaderActivity.Sheet.Listen) {
        players[activity.model.tts]?.get()?.let { return it.options() }
    }
    activity.setSheet(sheet)
}

@Export
fun touch(page: WebView, event: MotionEvent): Boolean = taps.getOrPut(page) { Taps(page) }.consume(event)

private class Taps(private val page: WebView) : GestureDetector.SimpleOnGestureListener() {
    private val detector = GestureDetector(page.context, this)
    private var spot: String? = null
    private var doubled = false

    fun consume(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) doubled = false
        detector.onTouchEvent(event)
        return doubled
    }

    // The first tap can turn the page, so the text under it is looked up before the second tap lands.
    override fun onSingleTapUp(event: MotionEvent): Boolean {
        spot = null
        page.evaluateJavascript("""
            (function(){var g=document.caretRangeFromPoint(${event.x / page.width}*innerWidth,${event.y / page.height}*innerHeight),
            n=g&&g.startContainer,e=n&&(n.nodeType===1?n:n.parentElement),
            p=e&&!e.closest('a')&&e.closest('section[data-ch] p[id]');if(!p)return null;
            var r=document.createRange();r.setStart(p,0);r.setEnd(n,g.startOffset);
            return p.closest('section').dataset.ch+'|'+p.id.slice(1)+'|'+r.toString().length})()
        """.trimIndent()) {
            spot = it
            if (doubled) play()
        }
        return false
    }

    override fun onDoubleTap(event: MotionEvent): Boolean {
        doubled = true
        play()
        return true
    }

    // Atsu keeps following the narration until a drag has taken its word off the screen.
    override fun onScroll(down: MotionEvent?, event: MotionEvent, x: Float, y: Float): Boolean {
        activity()?.model?.tts?.`following$delegate`?.setValue(false)
        return false
    }

    private fun activity(): NovelReaderActivity? {
        var context = page.context
        while (context is ContextWrapper && context !is NovelReaderActivity) context = context.baseContext
        return context as? NovelReaderActivity
    }

    private fun play() {
        val place = spot?.trim('"')?.split('|')?.takeIf { it.size == 3 } ?: return
        spot = null
        listen(activity() ?: return, place[1].toIntOrNull() ?: return, place[2].toIntOrNull() ?: return, place[0])
    }
}

private class Player(
    private val activity: NovelReaderActivity,
    private val tts: NovelTts,
    private val novel: String
) : LinearLayout(activity) {
    private val content = activity.findViewById<FrameLayout>(android.R.id.content)
    private val prefs = activity.getSharedPreferences("atsu11.books", Context.MODE_PRIVATE)
    private val linked get() = prefs.getString(novel, null)
    private val browser = WebView(activity)
    private val timeout = Runnable { failure("ElevenReader is taking too long to load.") }
    private var port: WebMessagePort? = null
    private var sheet: BookSheet? = null
    private val listed = mutableSetOf<String>()
    private val highlight = script("highlight")
    private var marked: WebView? = null
    private var chapter: NovelChapter? = null
    private var paragraph = 0
    private var offset = 0
    private var request: String? = null
    private var book: String? = null
    private var matched = false
    private var paused = false
    private var ended = false
    private var interrupted = false
    private var playback: Playback? = null
    var selecting = false

    init {
        orientation = VERTICAL
        fitsSystemWindows = true
        setBackgroundColor(Color.rgb(31, 32, 34))
        addView(Button(activity).apply {
            text = "Back to Atsu"
            isAllCaps = false
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.TRANSPARENT)
            setOnClickListener { if (matched) showPage(false) else close() }
        }, MATCH_PARENT, WRAP_CONTENT)
        addView(browser, MATCH_PARENT, MATCH_PARENT)
        // Reader virtualizes its library and text, so the WebView needs a real viewport.
        content.addView(this, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        showPage(false)
        browser.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = false
        }
        browser.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                request.isForMainFrame && !request.url.toString().startsWith("$ORIGIN/")

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                port?.close()
                port = null
            }

            override fun onPageFinished(view: WebView, url: String) {
                // Single-page navigation can finish more than once for the same document.
                if (port == null && url.startsWith("$ORIGIN/") && isAttachedToWindow) connect()
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                close()
                Toast.makeText(activity, "ElevenReader closed. Tap Read aloud to reopen it.", Toast.LENGTH_LONG).show()
                return true
            }
        }
    }

    fun start(source: NovelChapter, paragraph: Int, offset: Int, continued: Boolean = false) {
        chapter = source
        this.paragraph = paragraph
        this.offset = offset
        ended = false
        paused = false
        request = JSONObject().put("id", source.id).put("title", source.heading)
            .put("paragraphs", JSONArray(source.paragraphs)).put("paragraph", paragraph).put("offset", offset)
            .put("continued", continued).toString()
        val target = linked ?: return library()
        if (book != target) return load(target)
        busy()
        port?.postMessage(WebMessage(request))
    }

    private fun busy() {
        matched = false
        if (book != null && playback == null) {
            playback = Playback(activity, prefs.getString("title:$novel", null), ::resume, { pause(tts) }, ::close)
        }
        show(Status.Loading)
        removeCallbacks(timeout)
        postDelayed(timeout, 60000)
    }

    private fun show(status: Status) {
        tts.status = status
        playback?.show(status, chapter?.heading)
    }

    private fun silence() {
        playback?.close()
        playback = null
    }

    private fun load(url: String?) {
        port?.close()
        port = null
        silence()
        book = url
        showPage(false)
        busy()
        browser.loadUrl(if (url == null) LIBRARY else "$LIBRARY/${Uri.encode(url.substringAfterLast('/'))}")
    }

    private fun connect() {
        val channel = browser.createWebMessageChannel()
        port = channel[0]
        channel[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(from: WebMessagePort, message: WebMessage) {
                if (port === from && isAttachedToWindow) receive(message.data ?: return)
            }
        })
        val target = book
        val call = if (target == null) "${script("library")}(port)"
            else "${script("elevenreader")}(${JSONObject.quote(target)}, port, ${tts.settings.ttsRate})"
        if (target != null) request?.let { channel[0].postMessage(WebMessage(it)) }
        browser.evaluateJavascript("""
            window.addEventListener('message', function receive(event) {
                if (event.data !== 'atsu11' || !event.ports[0]) return;
                window.removeEventListener('message', receive);
                const port = event.ports[0];
                $call;
            });
        """.trimIndent()) {
            if (port === channel[0]) browser.postWebMessage(WebMessage("atsu11", arrayOf(channel[1])), Uri.parse(ORIGIN))
        }
    }

    private fun receive(data: String) {
        when (data) {
            "login" -> {
                removeCallbacks(timeout)
                silence()
                sheet?.hide()
                showPage(true)
            }
            "loading" -> {
                showPage(false)
                if (book == null) sheet?.show()
                busy()
            }
            "matched" -> {
                removeCallbacks(timeout)
                matched = true
                if (paused) pause()
            }
            "playing" -> if (paused) pause() else show(Status.Playing)
            "paused" -> show(Status.Paused)
            "buffering" -> if (!paused) show(Status.Loading)
            "end" -> next()
            "ended" -> close()
            "manual" -> failure("This chapter wasn't found in the ElevenReader book. Choose another book.")
            "no-player" -> failure("ElevenReader's playback controls are unavailable.")
            "unavailable" -> failure("ElevenReader couldn't play this book.")
            else -> try {
                if (book == null && data.startsWith("[")) showBooks(JSONArray(data))
                else if (matched && data.startsWith("{")) progress(JSONObject(data))
            } catch (e: JSONException) {
                failure("ElevenReader sent something this patch doesn't understand.")
            }
        }
    }

    private fun progress(word: JSONObject) {
        val source = chapter ?: return
        val paragraph = word.getInt("p")
        val start = word.getInt("s")
        val end = word.getInt("e")
        // Reader narrates the heading as paragraph -1. Atsu's own narration skips it and has no place for it.
        val text = (if (paragraph < 0) source.heading else source.paragraphs.getOrNull(paragraph)) ?: return
        if (start < 0 || start >= end || end > text.length) return
        if (paragraph >= 0) {
            val before = tts.spoken
            tts.`spoken$delegate`.setValue(
                NovelTts.Spoken(source.id, paragraph, start, end, text.substring(start, end), source.paragraphs.size)
            )
            // Atsu saves the reading position as its own narration moves between paragraphs.
            if (before?.paragraph != paragraph && SystemClock.elapsedRealtime() - tts.recordedAt >= 30000) tts.flush()
        }
        mark("${JSONObject.quote(source.id)},$paragraph,$start,$end,${tts.`following$delegate`.value == true}")
    }

    private fun mark(word: String?) {
        val page = word?.let { activity.pageWebView() }
        if (page !== marked) marked?.evaluateJavascript("$highlight()", null)
        marked = page
        page?.evaluateJavascript("$highlight($word)", null)
    }

    private fun next() {
        val source = chapter ?: return
        val count = source.paragraphs.size
        ended = true
        // Atsu saves a chapter as read only when told it finished. Any other place in it is saved as 99% at most.
        if (matched) tts.record.invoke(NovelTts.Spoken(source.id, count - 1, 0, 0, "", count), true)
        tts.queueNext(0, source.id)
    }

    fun pause() {
        paused = true
        playback?.show(Status.Paused, chapter?.heading)
        port?.postMessage(WebMessage("""{"action":"pause"}"""))
    }

    fun resume() {
        paused = false
        val finished = chapter?.id?.takeIf { ended }
        if (finished != null) tts.queueNext(0, finished)
        else port?.postMessage(WebMessage("""{"action":"resume"}"""))
    }

    // Atsu's comments open in their own window, which takes the focus from this one until they close.
    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        if (hasWindowFocus) {
            if (interrupted) resume()
            interrupted = false
        } else if (!paused && (activity.`thread$delegate`.value ?: activity.`chapterComments$delegate`.value) != null) {
            interrupted = true
            pause()
        }
    }

    fun speed(rate: Double) {
        port?.postMessage(WebMessage("""{"action":"speed","rate":$rate}"""))
    }

    fun options() {
        val follow = settings(activity).getBoolean(FOLLOW, true)
        sheet = BookSheet(activity, "Read aloud") {}.apply {
            status(prefs.getString("title:$novel", "ElevenReader"))
            row("Choose an ElevenReader book") { library() }
            row("Voice and player") { showPage(true) }
            row("Atsu speed and chapter settings") { activity.setSheet(NovelReaderActivity.Sheet.Listen) }
            row("Scroll with the narration", follow) {
                settings(activity).edit().putBoolean(FOLLOW, !follow).apply()
                tts.`following$delegate`.setValue(!follow)
            }
            row("Unlink book") {
                prefs.edit().remove(novel).remove("title:$novel").apply()
                close()
            }
            show()
        }
    }

    private fun library() {
        listed.clear()
        sheet?.dismiss()
        sheet = BookSheet(activity, "ElevenReader books") { close() }.apply {
            status("Loading your uploads…")
            row("Android text-to-speech") {
                val source = chapter
                val place = tts.spoken
                close()
                if (source != null) activity.listen(place?.paragraph ?: paragraph, place?.start ?: offset, source.id)
            }
            show()
        }
        load(null)
    }

    private fun showBooks(rows: JSONArray) {
        removeCallbacks(timeout)
        sheet?.status(if (rows.length() == 0 && listed.isEmpty()) "No finished uploads found" else "Choose the matching book")
        for (i in 0 until rows.length()) {
            val row = rows.getJSONArray(i)
            val id = row.getString(0)
            if (!id.matches(Regex("[a-zA-Z0-9_:-]+")) || !listed.add(id)) continue
            val url = "$LIBRARY/$id"
            val name = row.getString(1)
            sheet?.row(name, url == linked) {
                prefs.edit().putString(novel, url).putString("title:$novel", name).apply()
                paused = false
                load(url)
            }
        }
    }

    fun failure(reason: String) {
        removeCallbacks(timeout)
        sheet?.dismiss()
        port?.close()
        port = null
        silence()
        book = null
        matched = false
        browser.loadUrl("about:blank")
        sheet = BookSheet(activity, "Read aloud") { close() }.apply {
            status(reason)
            row("Choose an ElevenReader book") { library() }
            row("Close") { close() }
            show()
        }
    }

    private fun showPage(show: Boolean) {
        translationZ = if (show) 24 * resources.displayMetrics.density else -1f
        importantForAccessibility = if (show) IMPORTANT_FOR_ACCESSIBILITY_AUTO else IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        descendantFocusability = if (show) FOCUS_AFTER_DESCENDANTS else FOCUS_BLOCK_DESCENDANTS
    }

    private fun script(name: String) =
        activity.assets.open("atsu11/$name.js").bufferedReader().use { it.readText() }

    fun close() {
        content.removeView(this)
    }

    override fun onDetachedFromWindow() {
        players.remove(tts)
        removeCallbacks(timeout)
        silence()
        sheet?.dismiss()
        port?.close()
        removeView(browser)
        browser.destroy()
        mark(null)
        tts.flush()
        tts.end()
        super.onDetachedFromWindow()
    }
}
