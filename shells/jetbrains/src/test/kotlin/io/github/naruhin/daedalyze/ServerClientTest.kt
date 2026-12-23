package io.github.naruhin.daedalyze

import com.google.gson.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** The client against the real server bundle, run by the `node` on the PATH. */
class ServerClientTest {
    private val fixture = Path.of(System.getProperty("daedalyze.fixture"))
    private val temp = Files.createTempDirectory("dz-client")
    private val background = Executors.newCachedThreadPool()
    private val scheduler = Executors.newSingleThreadScheduledExecutor()
    private val clients = mutableListOf<ServerClient>()

    private fun client(directory: Path, vararg command: String) = ServerClient(
        {
            val args = command.toList().ifEmpty {
                listOf(System.getProperty("daedalyze.server"), "serve", directory.toString(), "--stdio", "--store", temp.resolve("store.db").toString())
            }
            Launch(listOf("node") + args, directory)
        },
        {}, background, scheduler, { 20 },
    ).also(clients::add)

    @After
    fun stop() {
        clients.forEach { it.stop() }
        background.shutdown()
        background.awaitTermination(5, TimeUnit.SECONDS)
        scheduler.shutdown()
        scheduler.awaitTermination(5, TimeUnit.SECONDS)
        temp.toFile().deleteRecursively()
    }

    private fun RpcCall.get() = result.get(30, TimeUnit.SECONDS)

    private fun waitFor(what: String, condition: () -> Boolean) {
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(20)
        while (!condition()) {
            if (System.nanoTime() > end) fail("timed out: $what")
            Thread.sleep(20)
        }
    }

    @Test
    fun `answers requests and reports errors of the server`() {
        val skill = Files.createDirectories(temp.resolve("lint/.claude/skills/a")).resolve("SKILL.md")
        Files.writeString(skill, "---\nname: a\n---\n\nHi\n")
        val client = client(temp.resolve("lint"))
        assertEquals(1, client.request("initialize").get().asJsonObject.get("protocolVersion").asInt)
        val finding = findingsByFile(client.request("findings/list").get()).getValue(".claude/skills/a/SKILL.md").single()
        assertEquals("triggers/missing-description", finding.code)
        val error = runCatching { client.request("nope").get() }.exceptionOrNull() as ExecutionException
        assertEquals(-32601, (error.cause as RpcException).code)
    }

    @Test
    fun `passes notifications on`() {
        val client = client(fixture)
        val seen = mutableListOf<String>()
        client.notificationListeners += { method, params -> synchronized(seen) { seen += "$method ${(params as JsonObject).get("reason")}" } }
        client.request("workspace/reload").get()
        waitFor("workspace/changed") { synchronized(seen) { "workspace/changed \"reload\"" in seen } }
    }

    @Test
    fun `restarts after the process dies`() {
        val client = client(fixture)
        val states = mutableListOf<ServerState>()
        client.stateListeners += { synchronized(states) { states += it } }
        client.request("initialize").get()
        ProcessHandle.current().children().filter { "node" in it.info().command().orElse("") }.forEach { it.destroyForcibly() }
        // An exit within two seconds of the start may count as a failed launch (Windows has no signals).
        waitFor("a state after the kill") { synchronized(states) { states.size >= 3 } }
        if (client.state is ServerState.Failed) client.restart()
        assertEquals(1, client.request("initialize").get().asJsonObject.get("protocolVersion").asInt)
        assertTrue(client.state is ServerState.Running)
    }

    @Test
    fun `a broken config is a failure with its reason, fixed by a restart`() {
        val repo = Files.createDirectories(temp.resolve("repo/.daedalyze")).parent
        Files.writeString(repo.resolve("CLAUDE.md"), "# x\n")
        val config = Files.writeString(repo.resolve(".daedalyze/config.yaml"), ": [\n")
        val client = client(repo)
        runCatching { client.request("initialize").get() }
        waitFor("failure") { client.state is ServerState.Failed }
        val failed = client.state as ServerState.Failed
        assertEquals(FailureCause.EXIT, failed.cause)
        assertTrue(failed.message, "config.yaml" in failed.message)
        Files.delete(config)
        client.restart()
        client.request("initialize").get()
    }

    @Test
    fun `gives up after repeated crashes`() {
        // Exit code 0 without being asked is a crash, not a failed launch.
        val client = client(fixture, "-e", "process.exit(0)")
        client.start()
        waitFor("giving up") { (client.state as? ServerState.Failed)?.cause == FailureCause.CRASH }
    }

    @Test
    fun `stop ends the process`() {
        val client = client(fixture)
        client.request("initialize").get()
        client.stop()
        assertEquals(ServerState.Stopped, client.state)
        waitFor("exit") { ProcessHandle.current().children().noneMatch { it.isAlive && "node" in it.info().command().orElse("") } }
    }
}
