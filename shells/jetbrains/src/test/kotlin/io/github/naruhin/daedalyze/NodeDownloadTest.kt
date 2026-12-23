package io.github.naruhin.daedalyze

import com.intellij.openapi.progress.EmptyProgressIndicator
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import java.nio.file.Files

/** Downloads Node.js from nodejs.org: runs only with DAEDALYZE_TEST_DOWNLOAD=1 (CI sets it). */
class NodeDownloadTest : BasePlatformTestCase() {
    fun `test downloads a Node that runs`() {
        if (System.getenv("DAEDALYZE_TEST_DOWNLOAD") != "1") return
        val node = NodeRuntime.download(EmptyProgressIndicator())
        // `find` accepts a configured path only when it runs and is new enough.
        assertEquals(node, NodeRuntime.find(node.toString()))
        Files.list(node.parent.parent).use { assertEquals("no leftovers", 1L, it.count()) }
    }
}
