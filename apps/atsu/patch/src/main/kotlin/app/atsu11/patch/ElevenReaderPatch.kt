package app.atsu11.patch

import app.atsu11.reader.bindings.PlaybackService
import app.atsu11.reader.bindings.Reader
import app.reseam.patch.*

private val pageTouch = klass("org.readium.r2.navigator.R2WebView").method("onTouchEvent")
private val backToPlayback = klass("moe.atsu.novel.NovelReaderActivity").method("BackToPlayback-TDGSqEk")
private val chrome = klass("moe.atsu.novel.NovelReaderActivity").method("getChrome")

val elevenReader = patch(Strings.elevenReader) {
    description(Strings.elevenReaderDescription)
    compatibleWith("moe.atsu"("1.0.66"))

    execute {
        val activity = "moe.atsu.novel.NovelReaderActivity"
        val tts = "moe.atsu.novel.NovelTts"
        check(bytecode.redirectCalls(activity, "listen", Reader.listen) > 0)
        check(bytecode.redirectCalls(activity, "setSheet", Reader.setSheet) > 0)
        check(bytecode.redirectCalls(tts, "restart", Reader.restart) > 0)
        check(bytecode.redirectCalls(tts, "pause", Reader.pause) > 0)
        check(bytecode.redirectCalls(tts, "end", Reader.end) > 0)
        check(bytecode.redirectCalls(tts, "apply", Reader.settings) > 0)
        check(bytecode.redirectCalls(tts, "queue", Reader.queue) > 0)
        check(bytecode.redirectCalls(tts, "fail", Reader.fail) > 0)
        pageTouch.before {
            whenTrue(Reader.touch(thisObject, param(0))) { returnTrue() }
        }
        backToPlayback.before {
            whenFalse(thisObject.call(chrome)) { returnVoid() }
        }
        for (script in listOf("library.js", "elevenreader.js", "highlight.js")) {
            files.copy("resources/$script", "assets/atsu11/$script")
        }
        manifest.addPermission("android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK")
        manifest.edit {
            findByTag("application").single().appendChild(createElement("service").apply {
                this["android:name"] = PlaybackService.descriptor.removeSurrounding("L", ";").replace('/', '.')
                this["android:foregroundServiceType"] = "mediaPlayback"
                setBool("android:exported", false)
            })
        }
    }
}
