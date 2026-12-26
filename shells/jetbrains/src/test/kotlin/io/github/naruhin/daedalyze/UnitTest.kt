package io.github.naruhin.daedalyze

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNoException
import org.junit.Test
import java.io.EOFException
import java.io.IOException
import java.nio.file.Files

class FramingTest {
    private fun read(text: String) = readMessage(text.toByteArray().inputStream())

    @Test
    fun `reads a message by its length in bytes`() {
        assertEquals("{\"a\":\"≈\"}", read("Content-Length: 11\r\nContent-Type: x\r\n\r\n{\"a\":\"≈\"}rest"))
    }

    @Test
    fun `ends quietly between messages only`() {
        assertNull(read(""))
        assertTrue(runCatching { read("Content-Length: 5\r\n\r\nab") }.exceptionOrNull() is EOFException)
        assertTrue(runCatching { read("Oops\r\n\r\n") }.exceptionOrNull() is IOException)
    }
}

class LiveNoticeTest {
    private fun parse(json: String) = LiveNotice.parse(JsonParser.parseString(json))

    @Test
    fun `reads a notice of the page and leads back to its session`() {
        val notice = parse("""{"text":"It waits.","session":{"vendor":"codex","sessionId":"L1"}}""")!!
        assertEquals("It waits.", notice.text)
        assertEquals(
            JsonParser.parseString("""{"type":"focus","route":"live","session":{"vendor":"codex","sessionId":"L1"}}"""),
            notice.focus(),
        )
    }

    @Test
    fun `drops a malformed notice`() {
        assertNull(LiveNotice.parse(null))
        for (bad in listOf(
            "[]", "{}", """{"text":"x"}""", """{"text":"x","session":"L1"}""",
            """{"text":"x","session":{"vendor":"codex"}}""", """{"text":1,"session":{"vendor":"codex","sessionId":"L1"}}""",
        )) assertNull(bad, parse(bad))
    }
}

class NodeVersionTest {
    @Test
    fun `accepts 22_15 and later`() {
        assertEquals(listOf(22, 15, 1), parseNodeVersion("v22.15.1\n"))
        assertNull(parseNodeVersion("not node"))
        for (good in listOf("22.15.0", "22.21.0", "24.0.0")) assertTrue(good, isSupportedNode(parseNodeVersion(good)!!))
        for (bad in listOf("22.14.9", "20.19.0", "0.10.0")) assertFalse(bad, isSupportedNode(parseNodeVersion(bad)!!))
    }
}

class FindOnPathTest {
    @Test
    fun `takes the first absolute entry that has the file`() {
        val base = Files.createTempDirectory("dz-path")
        try {
            val file = Files.writeString(Files.createDirectory(base.resolve("bin")).resolve("node.exe"), "")
            file.toFile().setExecutable(true)
            val separator = java.io.File.pathSeparator
            assertEquals(file, NodeRuntime.findOnPath("node.exe", listOf("", ".", "$base", "\"${file.parent}\"").joinToString(separator)))
            assertNull(NodeRuntime.findOnPath("node.exe", ".$separator$base"))
        } finally {
            base.toFile().deleteRecursively()
        }
    }
}

class HarnessFilesTest {
    @Test
    fun `knows the files of the harness`() {
        for (yes in listOf("CLAUDE.md", "a/AGENTS.md", ".mcp.json", ".claude", "a/.claude/skills/x/SKILL.md", ".codex/config.toml", ".daedalyze/config.yaml",
            ".cursorrules", ".cursor/rules/a.mdc", "a/.cursor/mcp.json", ".github/copilot-instructions.md", ".github/skills/x/SKILL.md"))
            assertTrue(yes, HarnessFiles.isHarnessFile(yes))
        for (no in listOf("", "README.md", "a/.mcp.json", "node_modules/x/CLAUDE.md", ".git/AGENTS.md", ".daedalyze/cache/t.db", "../CLAUDE.md",
            ".cursor/environment.json", ".github/workflows/ci.yml"))
            assertFalse(no, HarnessFiles.isHarnessFile(no))
    }

    @Test
    fun `opens only files of the project and of the user layer`() {
        val home = Files.createTempDirectory("dz-home")
        try {
            val root = Files.createDirectories(home.resolve("work/repo"))
            Files.writeString(root.resolve("CLAUDE.md"), "x")
            Files.writeString(home.resolve("work/secret.txt"), "x")
            Files.createDirectories(home.resolve(".claude"))
            Files.writeString(home.resolve(".claude/CLAUDE.md"), "x")
            Files.writeString(home.resolve(".claude/.credentials.json"), "x")

            Files.createDirectories(home.resolve(".cursor"))
            Files.writeString(home.resolve(".cursor/mcp.json"), "{}")
            Files.writeString(home.resolve(".cursor/cli-config.json"), "{}")

            assertNotNull(HarnessFiles.resolve(root, null, "CLAUDE.md"))
            assertNotNull(HarnessFiles.resolve(root, home, "~/.cursor/mcp.json"))
            assertNotNull(HarnessFiles.resolve(root, home, "~/.claude/CLAUDE.md"))
            assertNull(HarnessFiles.resolve(root, null, "~/.claude/CLAUDE.md"))
            for (bad in listOf("", ".", "missing.md", "../secret.txt", "/etc/passwd", "C:\\x", "\\\\host\\x", "a\u0000b",
                "~/.claude/.credentials.json", "~/.claude/.CREDENTIALS.json", "~/.claude/../work/secret.txt", "~/work/secret.txt", "~",
                "~/.cursor/cli-config.json"))
                assertNull(bad, HarnessFiles.resolve(root, home, bad))

            // The usual place does not count where a variable names another one.
            val work = Files.createDirectories(home.resolve("elsewhere/claude"))
            Files.writeString(work.resolve("settings.json"), "{}")
            Files.writeString(work.resolve(".credentials.json"), "x")
            val moved = HarnessFiles.moved(mapOf("CLAUDE_CONFIG_DIR" to work.toString(), "CODEX_HOME" to ""), root)
            assertEquals(mapOf(".claude" to work), moved)
            assertEquals(work.resolve("settings.json"), HarnessFiles.resolve(root, home, "~/.claude/settings.json", moved))
            assertNull(HarnessFiles.resolve(root, home, "~/.claude/CLAUDE.md", moved))
            assertNull(HarnessFiles.resolve(root, home, "~/.claude/.credentials.json", moved))
        } finally {
            home.toFile().deleteRecursively()
        }
    }

    @Test
    fun `does not follow a link out of the project`() {
        val base = Files.createTempDirectory("dz-link")
        try {
            val root = Files.createDirectory(base.resolve("repo"))
            val outside = Files.writeString(base.resolve("secret.txt"), "x")
            try {
                Files.createSymbolicLink(root.resolve("CLAUDE.md"), outside)
            } catch (error: IOException) {
                assumeNoException("links need a privilege on Windows", error)
            }
            assertNull(HarnessFiles.resolve(root, null, "CLAUDE.md"))
        } finally {
            base.toFile().deleteRecursively()
        }
    }
}

class FindingsTest {
    @Test
    fun `groups findings by file with 0-based lines and drops copies`() {
        val one = """{"source":"lint","code":"a/b","level":"warn","message":"M","recommendation":"R","location":{"file":"CLAUDE.md","range":[3,9]}}"""
        val result = JsonParser.parseString("""{"findings":[$one,$one,{"code":"x","level":"info","message":"no file"}],"counts":{}}""")
        assertEquals(mapOf("CLAUDE.md" to listOf(FileFinding(2, Severity.WARNING, "a/b", "M\nR"))), findingsByFile(result))
    }
}

class PageTest {
    @Test
    fun `puts the bridge ahead of the bundle and sets the theme`() {
        val index = """<!doctype html><html lang="en" data-theme="daedalyze"><head><script type="module" src="./a.js"></script></head></html>"""
        val html = Page.html(index, "N", UiTheme.DARK, "send(message)", "color()")
        assertTrue(html.contains("""data-theme="dark""""))
        assertFalse(html.contains("""data-theme="daedalyze""""))
        assertTrue(html.indexOf("acquireJetBrainsApi") in 1 until html.indexOf("./a.js"))
        assertTrue(html.contains("send(message)") && html.contains("color()"))
    }

    @Test
    fun `serves only paths of the bundle`() {
        assertEquals("assets/a.js", Page.path("${Page.ORIGIN}/assets/a.js?x#y"))
        for (bad in listOf("https://example.com/a", "${Page.ORIGIN}/../x", "${Page.ORIGIN}/a%2e%2e/x", "${Page.ORIGIN}/", "${Page.ORIGIN}.evil/x"))
            assertNull(bad, Page.path(bad))
    }
}

class ServerRulesTest {
    @Test
    fun `tells a launch failure from a crash`() {
        assertTrue(isLaunchFailure(3, 100_000))
        assertTrue(isLaunchFailure(1, 100))
        assertFalse(isLaunchFailure(1, 5000))
        assertFalse(isLaunchFailure(137, 100))
        assertFalse(isLaunchFailure(0, 100))
        assertEquals(listOf(500L, 1000L, 2000L, 30_000L), listOf(0, 1, 2, 10).map(::backoff))
    }
}
