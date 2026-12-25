package io.github.naruhin.daedalyze

import com.google.gson.JsonElement
import com.google.gson.JsonNull
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.ide.BrowserUtil
import com.intellij.ide.ui.LafManagerListener
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.CustomShortcutSet
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.util.SystemInfo
import com.intellij.ui.ColorUtil
import com.intellij.ui.jcef.JBCefBrowser
import com.intellij.ui.jcef.JBCefBrowserBase
import com.intellij.ui.jcef.JBCefJSQuery
import com.intellij.util.ui.UIUtil
import org.cef.browser.CefBrowser
import org.cef.browser.CefFrame
import org.cef.callback.CefCallback
import org.cef.handler.CefLifeSpanHandlerAdapter
import org.cef.handler.CefRequestHandlerAdapter
import org.cef.handler.CefResourceHandler
import org.cef.handler.CefResourceHandlerAdapter
import org.cef.handler.CefResourceRequestHandler
import org.cef.handler.CefResourceRequestHandlerAdapter
import org.cef.misc.BoolRef
import org.cef.misc.IntRef
import org.cef.misc.StringRef
import org.cef.network.CefRequest
import org.cef.network.CefResponse
import java.nio.file.Files
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import javax.swing.JComponent

/**
 * The web UI in the tool window. The page talks to the plugin in the messages
 * of packages/ui/src/transport.ts; requests go on to the server of the project.
 */
class HarnessPanel(private val service: HarnessService) : Disposable {
    private val browser = JBCefBrowser.createBuilder().setCreateImmediately(false).build()
    private val query = JBCefJSQuery.create(browser as JBCefBrowserBase)
    private val calls = ConcurrentHashMap<Int, RpcCall>()

    /** Messages for the page before it listens; `null` once it does. */
    private var queued: MutableList<JsonObject>? = mutableListOf()

    @Volatile
    private var theme = DaedalyzeSettings.values.theme

    @Volatile
    private var disposed = false

    val component: JComponent get() = browser.component

    private val onNotification = { method: String, params: JsonElement? -> notifyPage(method, params) }
    private val onState = { state: ServerState ->
        // The page drops what it cached from the previous process.
        if (state is ServerState.Running && state.restarted) {
            notifyPage("workspace/changed", JsonObject().apply { addProperty("reason", "reload") })
        }
    }

    init {
        Disposer.register(this, browser)
        Disposer.register(this, query)
        query.addHandler { text ->
            receive(text)
            null
        }
        browser.setProperty(JBCefBrowserBase.Properties.NO_CONTEXT_MENU, true)
        browser.setPageBackgroundColor(ColorUtil.toHtmlColor(UIUtil.getPanelBackground()))
        browser.jbCefClient.addRequestHandler(Requests(), browser.cefBrowser)
        browser.jbCefClient.addLifeSpanHandler(object : CefLifeSpanHandlerAdapter() {
            override fun onBeforePopup(browser: CefBrowser?, frame: CefFrame?, url: String?, name: String?): Boolean {
                external(url)
                return true
            }
        }, browser.cefBrowser)

        service.panel = this
        DaedalyzeSettings.values.introduced = true
        service.server.notificationListeners += onNotification
        service.server.stateListeners += onState
        val bus = ApplicationManager.getApplication().messageBus.connect(this)
        bus.subscribe(LafManagerListener.TOPIC, LafManagerListener { applyIdeColors() })
        bus.subscribe(DaedalyzeSettings.TOPIC, DaedalyzeSettings.Listener { applyTheme() })

        // The IDE's own Ctrl+K would win otherwise: here it opens the palette of the page.
        DumbAwareAction.create { send(JsonObject().apply { addProperty("type", "palette") }) }.registerCustomShortcutSet(
            CustomShortcutSet.fromString(if (SystemInfo.isMac) "meta K" else "control K"),
            component,
            this,
        )
        browser.loadURL(Page.URL)
    }

    // ---------- to the page ----------

    /** Posts a `WebviewMessage` to the page, once it listens. */
    fun send(message: JsonObject) {
        synchronized(this) {
            queued?.let {
                it += message
                return
            }
        }
        post(message)
    }

    private fun post(message: JsonObject) {
        // JSON is a JS literal; `</` cannot end a script here.
        run("window.dispatchEvent(new MessageEvent('message', { data: $message }));")
    }

    private fun run(script: String) {
        if (!disposed) browser.cefBrowser.executeJavaScript(script, Page.URL, 0)
    }

    private fun rpc(fill: JsonObject.() -> Unit) = send(JsonObject().apply {
        addProperty("type", "rpc")
        add("message", JsonObject().apply {
            addProperty("jsonrpc", "2.0")
            fill()
        })
    })

    private fun notifyPage(method: String, params: JsonElement?) = rpc {
        addProperty("method", method)
        if (params != null) add("params", params)
    }

    private fun applyIdeColors() {
        browser.setPageBackgroundColor(ColorUtil.toHtmlColor(UIUtil.getPanelBackground()))
        run(IdeColors.script())
    }

    private fun applyTheme() {
        val next = DaedalyzeSettings.values.theme
        if (next == theme) return
        theme = next
        send(JsonObject().apply {
            addProperty("type", "theme")
            addProperty("theme", next.id)
        })
    }

    // ---------- from the page ----------

    private fun receive(text: String) {
        val message = try {
            JsonParser.parseString(text) as? JsonObject
        } catch (_: RuntimeException) {
            null
        } ?: return
        when (message.string("type")) {
            "rpc" -> request(message.int("id") ?: return, message.string("method") ?: return, message.get("params"))
            "cancel" -> calls[message.int("id") ?: return]?.cancel()
            "open" -> {
                val location = message.get("location") as? JsonObject ?: return
                service.open(location.string("file") ?: return, (location.int("line") ?: 1).coerceAtLeast(1))
            }
            "settings" -> service.openSettings()
            "notice" -> LiveNotice.parse(message.get("notice"))?.let(service::tell)
            "ready" -> {
                val waiting = synchronized(this) { queued.also { queued = null } }
                waiting?.forEach(::post)
            }
        }
    }

    private fun request(id: Int, method: String, params: JsonElement?) {
        val call = service.server.request(method, params)
        // A reused id (the page was reloaded) cancels the earlier call.
        calls.put(id, call)?.cancel()
        call.result.whenComplete { result, failure ->
            if (!calls.remove(id, call)) return@whenComplete
            rpc {
                addProperty("id", id)
                if (failure == null) add("result", result ?: JsonNull.INSTANCE)
                else add("error", JsonObject().apply {
                    val error = HarnessService.rpcError(failure)
                    addProperty("code", error.code)
                    addProperty("message", error.message)
                    error.data?.let { add("data", it) }
                })
            }
        }
    }

    private fun JsonObject.string(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun JsonObject.int(name: String): Int? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt

    override fun dispose() {
        disposed = true
        if (service.panel === this) service.panel = null
        service.server.notificationListeners -= onNotification
        service.server.stateListeners -= onState
        calls.values.forEach(RpcCall::cancel)
        calls.clear()
    }

    // ---------- the page's files ----------

    private fun external(url: String?) {
        if (url != null && Regex("^https?://").containsMatchIn(url)) BrowserUtil.browse(url)
    }

    /** Answers [Page.ORIGIN] from the plugin's files; anything else opens in the browser or is refused. */
    private inner class Requests : CefRequestHandlerAdapter() {
        override fun onBeforeBrowse(browser: CefBrowser?, frame: CefFrame?, request: CefRequest, gesture: Boolean, redirect: Boolean): Boolean {
            if (request.url.startsWith("${Page.ORIGIN}/")) return false
            if (gesture) external(request.url)
            return true
        }

        override fun getResourceRequestHandler(
            browser: CefBrowser?, frame: CefFrame?, request: CefRequest?, navigation: Boolean, download: Boolean,
            initiator: String?, disableDefault: BoolRef?,
        ): CefResourceRequestHandler = object : CefResourceRequestHandlerAdapter() {
            override fun getResourceHandler(browser: CefBrowser?, frame: CefFrame?, request: CefRequest): CefResourceHandler =
                Resource(Page.path(request.url))
        }
    }

    private inner class Resource(private val path: String?) : CefResourceHandlerAdapter() {
        private var body: ByteArray? = null
        private var offset = 0
        private val nonce = ByteArray(16).also(SecureRandom()::nextBytes).let(Base64.getEncoder()::encodeToString)

        override fun processRequest(request: CefRequest, callback: CefCallback): Boolean {
            body = path?.let(::load)
            callback.Continue()
            return true
        }

        private fun load(path: String): ByteArray? {
            val file = PluginFiles.ui.resolve(path)
            if (!Files.isRegularFile(file)) return null
            if (path != "index.html") return Files.readAllBytes(file)
            return Page.html(Files.readString(file), nonce, theme, query.inject("message"), IdeColors.script()).toByteArray()
        }

        override fun getResponseHeaders(response: CefResponse, length: IntRef, redirect: StringRef?) {
            response.setHeaderByName("Cache-Control", "no-store", true)
            response.setHeaderByName("Content-Security-Policy", Page.contentSecurityPolicy(nonce), true)
            val found = body
            response.status = if (found == null) 404 else 200
            response.mimeType = if (found == null) "text/plain" else Page.mimeType(path.orEmpty())
            length.set(found?.size ?: 0)
        }

        override fun readResponse(out: ByteArray, wanted: Int, read: IntRef, callback: CefCallback?): Boolean {
            val bytes = body ?: ByteArray(0)
            val count = minOf(wanted, bytes.size - offset)
            if (count <= 0) {
                read.set(0)
                return false
            }
            bytes.copyInto(out, 0, offset, offset + count)
            offset += count
            read.set(count)
            return true
        }
    }
}
