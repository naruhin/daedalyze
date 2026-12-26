package io.github.naruhin.daedalyze

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.intellij.codeInsight.daemon.DaemonCodeAnalyzer
import com.intellij.ide.BrowserUtil
import com.intellij.ide.projectView.ProjectView
import com.intellij.notification.Notification
import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.options.ShowSettingsUtil
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.ProgressManager
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.text.StringUtil
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.openapi.vfs.VirtualFileManager
import com.intellij.openapi.vfs.newvfs.BulkFileListener
import com.intellij.openapi.vfs.newvfs.events.VFileEvent
import com.intellij.openapi.vfs.newvfs.events.VFileMoveEvent
import com.intellij.openapi.vfs.newvfs.events.VFilePropertyChangeEvent
import com.intellij.openapi.wm.ToolWindowManager
import com.intellij.util.Alarm
import com.intellij.util.EnvironmentUtil
import com.intellij.util.concurrency.AppExecutorUtil
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.CompletionException
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

const val TOOL_WINDOW = "Daedalyze"

/** The files of the plugin next to `lib/`: `server/daedalyze.mjs` and `ui/`. */
internal object PluginFiles {
    private val root: Path by lazy {
        val jar = PathManager.getJarForClass(PluginFiles::class.java) ?: error("the plugin jar is not found")
        jar.parent.parent
    }
    val server: Path get() = root.resolve("server/daedalyze.mjs")
    val ui: Path get() = root.resolve("ui")
}

/** The analysis server of one project and what the IDE shows from it. */
@Service(Service.Level.PROJECT)
class HarnessService(private val project: Project) : Disposable {
    private val log = logger<HarnessService>()
    private val root: Path? = project.basePath?.let(Path::of)
    private val reload = Alarm(Alarm.ThreadToUse.POOLED_THREAD, this)
    private val importing = AtomicInteger()
    private val findingsRun = AtomicInteger()

    /** The opening of the project was dealt with: a restart of the server is none. */
    private val opened = AtomicBoolean()

    @Volatile
    private var findings: Map<String, List<FileFinding>> = emptyMap()

    @Volatile
    private var lastFailure: String? = null

    @Volatile
    private var disposed = false

    val server = ServerClient(
        launch = ::launch,
        log = { log.info(it) },
        background = AppExecutorUtil.getAppExecutorService(),
        scheduler = AppExecutorUtil.getAppScheduledExecutorService(),
    )

    init {
        server.stateListeners += ::stateChanged
        server.notificationListeners += { method, _ -> if (method == "workspace/changed") refreshFindings() }
        val bus = project.messageBus.connect(this)
        bus.subscribe(DaedalyzeSettings.TOPIC, DaedalyzeSettings.Listener { if (it) restartIfUsed() })
        bus.subscribe(VirtualFileManager.VFS_CHANGES, object : BulkFileListener {
            override fun after(events: List<VFileEvent>) {
                if (events.any(::touchesHarness)) scheduleReload()
            }
        })
    }

    private fun launch(): Launch {
        val directory = root?.takeIf(Files::isDirectory)
            ?: throw ServerException(FailureCause.LAUNCH, "Daedalyze analyses projects with a directory on disk only.")
        val values = DaedalyzeSettings.values
        val node = NodeRuntime.find(values.nodePath.orEmpty())
        val command = buildList {
            add(node.toString())
            add(PluginFiles.server.toString())
            add("serve")
            add(directory.toString())
            add("--stdio")
            if (values.userLayer) add("--user")
        }
        return Launch(command, directory, EnvironmentUtil.getEnvironmentMap())
    }

    // ---------- state ----------

    private fun stateChanged(state: ServerState) {
        if (disposed) return
        when (state) {
            is ServerState.Running -> {
                lastFailure = null
                refreshFindings()
                introduce()
                if (opened.compareAndSet(false, true) && AutoImport.isOn(project)) importOnOpening()
            }
            is ServerState.Failed -> {
                // What the last server reported may be fixed already: show nothing stale.
                showFindings(findingsRun.incrementAndGet(), emptyMap())
                if (state.message != lastFailure) {
                    lastFailure = state.message
                    showFailure(state)
                }
            }
            else -> Unit
        }
    }

    /** Once per installation, in the first project with a harness: what the plugin is for and where it is. */
    private fun introduce() {
        val values = DaedalyzeSettings.values
        if (values.introduced) return
        values.introduced = true
        notification("See what your coding agents load in this project, and what of it they use.", NotificationType.INFORMATION)
            .addAction(NotificationAction.createSimpleExpiring("Open Daedalyze") { showPanel() })
            .addAction(NotificationAction.createSimpleExpiring("Import sessions") { importLogs() })
            .notify(project)
    }

    private fun showFailure(state: ServerState.Failed) {
        val notification = notification(state.message, NotificationType.ERROR)
        when (state.cause) {
            FailureCause.NODE -> {
                if (NodeRuntime.canDownload) {
                    notification.addAction(NotificationAction.createSimpleExpiring("Download Node.js ${NodeRuntime.VERSION}") { downloadNode() })
                }
                notification.addAction(NotificationAction.createSimple("Open settings") { openSettings() })
                notification.addAction(NotificationAction.createSimple("Get Node.js") { BrowserUtil.browse("https://nodejs.org/en/download") })
            }
            FailureCause.LAUNCH -> Unit
            FailureCause.EXIT, FailureCause.CRASH ->
                notification.addAction(NotificationAction.createSimpleExpiring("Reload") { server.restart() })
        }
        notification.notify(project)
    }

    private fun downloadNode() {
        object : Task.Backgroundable(project, "Downloading Node.js ${NodeRuntime.VERSION}", true) {
            override fun run(indicator: ProgressIndicator) {
                NodeRuntime.download(indicator)
            }
            override fun onSuccess() = server.restart()
            override fun onThrowable(error: Throwable) {
                log.info("Node.js download failed", error)
                notification("Node.js was not downloaded: ${error.message}", NotificationType.ERROR).notify(project)
            }
        }.queue()
    }

    private fun notification(text: String, type: NotificationType): Notification =
        NotificationGroupManager.getInstance().getNotificationGroup("Daedalyze").createNotification("Daedalyze", text, type)

    fun openSettings() {
        onEdt { ShowSettingsUtil.getInstance().showSettingsDialog(project, DaedalyzeConfigurable::class.java) }
    }

    // ---------- findings ----------

    private fun refreshFindings() {
        val run = findingsRun.incrementAndGet()
        server.request("findings/list").result.whenComplete { result, error ->
            if (error != null) log.info("Cannot list findings: ${error.message}")
            else showFindings(run, findingsByFile(result))
        }
    }

    private fun showFindings(run: Int, next: Map<String, List<FileFinding>>) {
        if (run != findingsRun.get() || findings == next) return
        findings = next
        onEdt { DaemonCodeAnalyzer.getInstance(project).restart("Daedalyze findings changed") }
    }

    /** Replaced in tests. */
    internal var findingsProvider: (VirtualFile) -> List<FileFinding> = { file -> relative(file.path)?.let { findings[it] }.orEmpty() }

    fun findingsOf(file: VirtualFile): List<FileFinding> = findingsProvider(file)

    /** `path` relative to the project directory, with `/`; `null` outside it. */
    private fun relative(path: String): String? {
        val base = project.basePath ?: return null
        return path.takeIf { it.startsWith("$base/") }?.substring(base.length + 1)
    }

    // ---------- reload ----------

    private fun touchesHarness(event: VFileEvent): Boolean {
        val paths = when {
            event is VFileMoveEvent -> listOf(event.oldPath, event.newPath)
            event is VFilePropertyChangeEvent && event.propertyName == VirtualFile.PROP_NAME -> listOf(event.oldPath, event.newPath)
            else -> listOf(event.path)
        }
        return paths.any { path -> relative(path)?.let(HarnessFiles::isHarnessFile) ?: false }
    }

    private fun scheduleReload() {
        reload.cancelAllRequests()
        reload.addRequest({
            when (val state = server.state) {
                is ServerState.Running -> server.request("workspace/reload").result.whenComplete { _, error ->
                    if (error != null) log.info("Reload failed: ${error.message}")
                }
                // A broken file stopped it: the change may have fixed that. A missing Node.js it has not.
                is ServerState.Failed -> if (state.cause == FailureCause.EXIT || state.cause == FailureCause.CRASH) server.restart()
                // Not used yet: a first harness file starts it.
                ServerState.Stopped -> startIfHarness()
                ServerState.Starting -> Unit
            }
        }, 500)
    }

    fun startIfHarness() {
        val directory = root ?: return
        if (HarnessFiles.MARKERS.any { Files.exists(directory.resolve(it)) }) server.start()
    }

    private fun restartIfUsed() {
        if (server.state != ServerState.Stopped) server.restart()
    }

    fun reloadNow() {
        if (server.state !is ServerState.Running) {
            server.restart()
            return
        }
        server.request("workspace/reload").result.whenComplete { _, error ->
            if (error != null) notification("Reload failed: ${error.message}", NotificationType.ERROR).notify(project)
        }
    }

    // ---------- import ----------

    fun importLogs() {
        if (importing.getAndIncrement() > 0) {
            importing.decrementAndGet()
            return
        }
        object : Task.Backgroundable(project, "Importing sessions", true) {
            override fun run(indicator: ProgressIndicator) = runImport(indicator)
            override fun onFinished() {
                importing.decrementAndGet()
            }
        }.queue()
    }

    /** In the background, and quiet unless it brings something or fails as a whole. */
    private fun importOnOpening() {
        server.request("trace/import").result.whenComplete { result, error ->
            if (disposed) return@whenComplete
            if (error != null) {
                val cause = rpcError(error)
                if (AutoImport.isNews(cause)) notification("Import failed: ${cause.message}", NotificationType.ERROR).notify(project)
                return@whenComplete
            }
            val answer = result.asJsonObject
            logFailed(answer.getAsJsonArray("failed"))
            AutoImport.message(answer.get("imported").asInt)?.let { text ->
                notification(text, NotificationType.INFORMATION).addAction(openSessions()).notify(project)
            }
        }
    }

    private fun logFailed(failed: JsonArray) =
        failed.map { it.asJsonObject }.forEach { log.info("Import of ${it.get("session")} failed: ${it.get("error")}") }

    private fun openSessions() = NotificationAction.createSimpleExpiring("Open sessions") { showPanel("sessions") }

    private fun runImport(indicator: ProgressIndicator) {
        val progress = { method: String, params: JsonElement? ->
            if (method == "trace/progress" && params is JsonObject) {
                val done = params.get("done").asInt
                val total = params.get("total").asInt
                indicator.isIndeterminate = false
                indicator.text = "${params.get("vendor").asString}: $done of $total"
                indicator.fraction = if (total > 0) done.toDouble() / total else 0.0
            }
        }
        server.notificationListeners += progress
        val call = server.request("trace/import")
        try {
            val result = await(call, indicator).asJsonObject
            val failed = result.getAsJsonArray("failed")
            logFailed(failed)
            val text = "Sessions: ${result.get("imported").asInt} imported, ${result.get("unchanged").asInt} unchanged" +
                if (failed.isEmpty) "." else ", ${failed.size()} failed (see the IDE log)."
            val done = notification(text, NotificationType.INFORMATION).addAction(openSessions())
            if (!AutoImport.isOn(project)) {
                done.addAction(NotificationAction.createSimpleExpiring("Import new ones on opening") { AutoImport.set(project, true) })
            }
            done.notify(project)
        } catch (error: RpcException) {
            if (error.code == RpcCodes.CANCELLED) return
            val text = if (error.code == RpcCodes.BUSY) "An import is already running." else "Import failed: ${error.message}"
            notification(text, NotificationType.ERROR).notify(project)
        } finally {
            server.notificationListeners -= progress
        }
    }

    private fun await(call: RpcCall, indicator: ProgressIndicator): JsonElement {
        var cancelled = false
        while (true) {
            try {
                return call.result.get(100, TimeUnit.MILLISECONDS)
            } catch (_: TimeoutException) {
                if (indicator.isCanceled && !cancelled) {
                    cancelled = true
                    call.cancel()
                }
            } catch (error: ExecutionException) {
                throw rpcError(error)
            }
        }
    }

    // ---------- panel, files ----------

    /** Set by the open panel: receives messages for the page. */
    @Volatile
    var panel: HarnessPanel? = null

    fun showPanel(route: String? = null) = showPanelWith(route?.let {
        JsonObject().apply {
            addProperty("type", "focus")
            addProperty("route", it)
        }
    })

    private fun showPanelWith(message: JsonObject?) = onEdt {
        ToolWindowManager.getInstance(project).getToolWindow(TOOL_WINDOW)?.activate {
            if (message != null) panel?.send(message)
        }
    }

    /** Tells the user of a running session; the page has checked that this is wanted. */
    fun tell(notice: LiveNotice) {
        // The content of a notification is HTML.
        notification(StringUtil.escapeXmlEntities(notice.text), NotificationType.INFORMATION)
            .addAction(NotificationAction.createSimpleExpiring("Show session") { showPanelWith(notice.focus()) })
            .notify(project)
    }

    /** Opens a file the UI named, at a 1-based line. */
    fun open(file: String, line: Int) {
        AppExecutorUtil.getAppExecutorService().execute {
            val home = Path.of(System.getProperty("user.home")).takeIf { DaedalyzeSettings.values.userLayer }
            val target = root?.let { HarnessFiles.resolve(it, home, file, HarnessFiles.moved(EnvironmentUtil.getEnvironmentMap(), it)) }
            val virtual = target?.let { LocalFileSystem.getInstance().refreshAndFindFileByNioFile(it) }
            if (virtual == null) {
                notification("\"$file\" was not opened: it is not a file of this project.", NotificationType.WARNING).notify(project)
                return@execute
            }
            onEdt {
                if (virtual.isDirectory) ProjectView.getInstance(project).select(null, virtual, true)
                else OpenFileDescriptor(project, virtual, line - 1, 0).navigate(true)
            }
        }
    }

    private fun onEdt(action: () -> Unit) {
        ApplicationManager.getApplication().invokeLater(action) { disposed || project.isDisposed }
    }

    override fun dispose() {
        disposed = true
        server.stop()
    }

    companion object {
        fun of(project: Project): HarnessService = project.service()

        /** The error of a call, unwrapped from what `CompletableFuture` adds. */
        fun rpcError(error: Throwable): RpcException {
            val cause = if (error is CompletionException || error is ExecutionException) error.cause ?: error else error
            return cause as? RpcException ?: RpcException(RpcCodes.UNAVAILABLE, cause.message ?: "request failed")
        }
    }
}
