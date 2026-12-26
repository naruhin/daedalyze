package io.github.naruhin.daedalyze

import com.google.gson.JsonElement
import java.io.IOException
import java.nio.file.Path
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executor
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** How to start the server process. */
class Launch(val command: List<String>, val directory: Path, val environment: Map<String, String>? = null)

/** Why the server is not running; the same cases as in shells/vscode/src/server.ts. */
enum class FailureCause {
    /** No usable Node.js. */
    NODE,

    /** Cannot be launched for another reason. */
    LAUNCH,

    /** Exited at start-up or with a configuration error: restarting helps only after a change. */
    EXIT,

    /** Crashed [MAX_CRASHES] times in a row. */
    CRASH,
}

class ServerException(val failure: FailureCause, message: String) : Exception(message)

sealed interface ServerState {
    data object Stopped : ServerState
    data object Starting : ServerState

    /** [restarted]: this process replaced an earlier one, whose answers may be cached. */
    data class Running(val restarted: Boolean) : ServerState
    data class Failed(val message: String, val cause: FailureCause) : ServerState
}

const val MAX_CRASHES = 6
private const val EXIT_CONFIG = 3
private const val EARLY_EXIT_MS = 2000L
private const val HEALTHY_MS = 60_000L
private const val STDERR_LINES = 20

/** Restart delays after consecutive crashes: 0.5 s, 1 s, 2 s … up to 30 s. */
internal fun backoff(attempt: Int): Long = minOf(500L shl attempt.coerceIn(0, 6), 30_000L)

/** An exit that a restart will not fix. Codes from 128 are signals on Unix: a crash. */
internal fun isLaunchFailure(code: Int, ranMs: Long): Boolean =
    code == EXIT_CONFIG || (code in 1..127 && ranMs < EARLY_EXIT_MS)

internal fun exitMessage(code: Int, stderr: List<String>): String {
    val reason = stderr.map(String::trim).filter(String::isNotEmpty).takeLast(3).joinToString(" ").takeLast(600)
    val fix = if (code == EXIT_CONFIG) "Fix the configuration and save it; the server restarts by itself."
    else "See the IDE log, then save a harness file or run Daedalyze: Reload."
    return if (reason.isEmpty()) "The analysis server could not start (exit code $code). $fix"
    else "The analysis server could not start: $reason $fix"
}

/**
 * The `daedalyze serve --stdio` process and its connection. Starts lazily,
 * restarts after a crash with backoff and stops with the `exit` notification.
 */
class ServerClient(
    /** Resolves how to start the server; throws [ServerException] when it cannot. Runs on [background]. */
    private val launch: () -> Launch,
    private val log: (String) -> Unit,
    private val background: Executor,
    private val scheduler: ScheduledExecutorService,
    private val delay: (Int) -> Long = ::backoff,
) {
    private class Session(val process: Process, val connection: RpcConnection, val stderr: ArrayDeque<String>, val reader: Thread) {
        val started = System.nanoTime()
    }

    val stateListeners = CopyOnWriteArrayList<(ServerState) -> Unit>()
    val notificationListeners = CopyOnWriteArrayList<(String, JsonElement?) -> Unit>()

    @Volatile
    var state: ServerState = ServerState.Stopped
        private set

    private val lock = Any()
    private var session: CompletableFuture<Session>? = null
    private var timer: ScheduledFuture<*>? = null
    private var crashes = 0
    private var everStarted = false

    /** Bumped by every start and stop: late events of an old process are ignored. */
    private var generation = 0

    /** Sends a request, starting the server first if needed. */
    fun request(method: String, params: JsonElement? = null): RpcCall {
        val result = CompletableFuture<JsonElement>()
        var cancelled = false
        var call: RpcCall? = null
        ensure().whenComplete { session, error ->
            if (error != null) {
                result.completeExceptionally(unavailable(error))
                return@whenComplete
            }
            val sent = synchronized(result) {
                if (cancelled) null else session.connection.request(method, params).also { call = it }
            }
            if (sent == null) result.completeExceptionally(RpcException(RpcCodes.CANCELLED, "request cancelled"))
            else sent.result.whenComplete { value, failure ->
                if (failure == null) result.complete(value) else result.completeExceptionally(failure)
            }
        }
        return RpcCall(result) {
            synchronized(result) {
                cancelled = true
                call
            }?.cancel()
        }
    }

    fun start() {
        ensure()
    }

    /** Stops the server and starts a fresh one. */
    fun restart() {
        stop()
        synchronized(lock) { crashes = 0 }
        start()
    }

    /** Asks the process to exit and kills it if it is still alive after [graceMs]: scenario runs need a moment to stop. Does not block. */
    fun stop(graceMs: Long = 5000) {
        val old = synchronized(lock) {
            generation++
            timer?.cancel(false)
            timer = null
            session.also { session = null }
        }
        setState(ServerState.Stopped)
        old?.thenAcceptAsync({ end(it, graceMs) }, background)
    }

    private fun end(session: Session, graceMs: Long) {
        session.connection.notify("exit")
        val kill = scheduler.schedule({ session.process.destroyForcibly() }, graceMs, TimeUnit.MILLISECONDS)
        session.process.onExit().thenRun { kill.cancel(false) }
    }

    private fun ensure(): CompletableFuture<Session> {
        val future: CompletableFuture<Session>
        val current: Int
        synchronized(lock) {
            session?.let { return it }
            val failed = state as? ServerState.Failed
            if (failed != null) return CompletableFuture.failedFuture(ServerException(failed.cause, failed.message))
            // A scheduled restart: start now instead.
            timer?.cancel(false)
            timer = null
            current = ++generation
            future = CompletableFuture()
            session = future
        }
        setState(ServerState.Starting)
        background.execute { open(current, future) }
        return future
    }

    private fun open(current: Int, future: CompletableFuture<Session>) {
        val opened = try {
            spawn(launch())
        } catch (error: Exception) {
            val failure = error as? ServerException ?: ServerException(FailureCause.LAUNCH, "The analysis server could not start: ${error.message}")
            val live = synchronized(lock) {
                (current == generation).also {
                    if (it) {
                        session = null
                        state = ServerState.Failed(failure.message.orEmpty(), failure.failure)
                    }
                }
            }
            if (live) setState(state)
            future.completeExceptionally(failure)
            return
        }
        val live = synchronized(lock) { current == generation }
        if (live) {
            val restarted = everStarted
            everStarted = true
            setState(ServerState.Running(restarted))
        }
        // Completed when stale as well: `stop` waits for it to end the process.
        future.complete(opened)
        opened.process.onExit().thenAcceptAsync({ exited(current, opened) }, background)
    }

    private fun spawn(launch: Launch): Session {
        log("Starting: ${launch.command.joinToString(" ")}")
        val builder = ProcessBuilder(launch.command).directory(launch.directory.toFile())
        launch.environment?.let {
            builder.environment().clear()
            builder.environment().putAll(it)
        }
        val process = try {
            builder.start()
        } catch (error: IOException) {
            throw ServerException(FailureCause.NODE, "Cannot start ${launch.command.first()}: ${error.message}")
        }
        val stderr = ArrayDeque<String>()
        val reader = thread(name = "Daedalyze server stderr", isDaemon = true) {
            try {
                process.errorStream.bufferedReader().forEachLine { line ->
                    log(line)
                    synchronized(stderr) {
                        stderr.addLast(line)
                        if (stderr.size > STDERR_LINES) stderr.removeFirst()
                    }
                }
            } catch (_: IOException) {
                // Closed with the process.
            }
        }
        val connection = RpcConnection(
            process.inputStream,
            process.outputStream,
            { method, params -> notificationListeners.forEach { it(method, params) } },
            log,
        )
        connection.listen()
        return Session(process, connection, stderr, reader)
    }

    private fun exited(current: Int, ended: Session) {
        ended.reader.join(1000)
        ended.connection.close()
        val code = ended.process.exitValue()
        val ran = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - ended.started)
        val next: ServerState = synchronized(lock) {
            if (current != generation) return
            session = null
            log("Server exited (code $code).")
            if (isLaunchFailure(code, ran)) {
                ServerState.Failed(exitMessage(code, synchronized(ended.stderr) { ended.stderr.toList() }), FailureCause.EXIT)
            } else {
                if (ran > HEALTHY_MS) crashes = 0
                crashes++
                if (crashes >= MAX_CRASHES) {
                    ServerState.Failed(
                        "The analysis server stopped $crashes times in a row. See the IDE log for its errors, then run Daedalyze: Reload.",
                        FailureCause.CRASH,
                    )
                } else {
                    timer = scheduler.schedule({ if (synchronized(lock) { current == generation }) start() }, delay(crashes - 1), TimeUnit.MILLISECONDS)
                    ServerState.Starting
                }
            }.also { state = it }
        }
        setState(next)
    }

    private fun setState(next: ServerState) {
        state = next
        stateListeners.forEach { it(next) }
    }

    private fun unavailable(error: Throwable): RpcException {
        val cause = if (error is CompletionException) error.cause ?: error else error
        return RpcException(RpcCodes.UNAVAILABLE, cause.message ?: "The analysis server is not running.")
    }
}
