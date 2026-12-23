package io.github.naruhin.daedalyze

import java.io.IOException
import java.nio.file.InvalidPathException
import java.nio.file.Path

/** Which files belong to the harness, and which reported files may be opened: as in shells/vscode/src/{watch,paths}.ts. */
object HarnessFiles {
    /** Entries of a project root that show it has a harness. */
    val MARKERS = listOf("CLAUDE.md", "AGENTS.md", ".claude", ".codex", ".mcp.json")

    private val EXCLUDED = Regex("""(^|/)(node_modules|\.git)(/|$)""")
    private val INSTRUCTION = Regex("""(^|/)(CLAUDE\.md|CLAUDE\.local\.md|AGENTS\.md|AGENTS\.override\.md)$""")
    private val DIRECTORY = Regex("""(^|/)(\.claude|\.codex|\.agents)(/|$)""")
    private val CACHE = Regex("""^\.daedalyze/cache(/|$)""")

    /** Whether a change of this project-relative path (with `/`) can change the harness. */
    fun isHarnessFile(path: String): Boolean = when {
        path.isEmpty() || path.startsWith("../") || EXCLUDED.containsMatchIn(path) || CACHE.containsMatchIn(path) -> false
        path == ".mcp.json" || path == ".daedalyze" || path.startsWith(".daedalyze/") -> true
        else -> INSTRUCTION.containsMatchIn(path) || DIRECTORY.containsMatchIn(path)
    }

    private val USER_DIRS = setOf(".claude", ".codex", ".agents")

    /** Never opened. */
    private val SECRETS = setOf(".claude/.credentials.json", ".codex/auth.json")

    /**
     * An existing file the server or the UI named: project-relative and inside
     * [root], or `~/…` inside the user layer when [home] is given (credentials
     * excepted). Symlinks may not lead out. `null` for anything else.
     */
    fun resolve(root: Path, home: Path?, file: String): Path? {
        if (!file.startsWith("~")) return inside(root, file)
        if (home == null || !(file.startsWith("~/") || file.startsWith("~\\"))) return null
        val parts = file.drop(2).split('/', '\\')
        if (parts.size < 2 || parts[0] !in USER_DIRS) return null
        val directory = home.resolve(parts[0])
        val target = inside(directory, parts.drop(1).joinToString("/")) ?: return null
        val real = directory.toRealPath().relativize(target.toRealPath()).joinToString("/").lowercase()
        return target.takeIf { "${parts[0]}/$real" !in SECRETS }
    }

    private fun inside(root: Path, file: String): Path? = try {
        val absolute = file.startsWith("/") || file.startsWith("\\") || Regex("^[a-zA-Z]:").containsMatchIn(file)
        val base = root.toAbsolutePath().normalize()
        val target = base.resolve(file).normalize()
        target.takeIf {
            !absolute && it != base && it.startsWith(base) && it.toRealPath().startsWith(base.toRealPath())
        }
    } catch (_: InvalidPathException) {
        null
    } catch (_: IOException) {
        null
    }
}
