package io.github.naruhin.daedalyze

import java.io.IOException
import java.nio.file.InvalidPathException
import java.nio.file.Path

/** Which files belong to the harness, and which reported files may be opened: as in shells/vscode/src/{watch,paths}.ts. */
object HarnessFiles {
    /** Entries of a project root that show it has a harness. */
    val MARKERS = listOf("CLAUDE.md", "AGENTS.md", ".claude", ".codex", ".mcp.json", ".cursor", ".cursorrules", ".github/copilot-instructions.md")

    private val EXCLUDED = Regex("""(^|/)(node_modules|\.git)(/|$)""")
    private val INSTRUCTION = Regex("""(^|/)(CLAUDE\.md|CLAUDE\.local\.md|AGENTS\.md|AGENTS\.override\.md|GEMINI\.md)$""")
    private val DIRECTORY = Regex("""(^|/)(\.claude|\.codex|\.agents)(/|$)""")

    /** Directories that hold more than the harness: only the places the adapters of Cursor and Copilot CLI read. */
    private val SHARED = Regex(
        """(^|/)(\.cursor|\.github|\.cursor/(rules|skills|agents|commands)(/.*)?|\.cursor/(hooks|mcp)\.json|""" +
            """\.grok/(skills|agents)(/.*)?|\.github/(instructions|agents|skills|hooks|copilot)(/.*)?|""" +
            """\.github/(copilot-instructions\.md|mcp\.json))$""",
    )
    private val CACHE = Regex("""^\.daedalyze/cache(/|$)""")

    /** Whether a change of this project-relative path (with `/`) can change the harness. */
    fun isHarnessFile(path: String): Boolean = when {
        path.isEmpty() || path.startsWith("../") || EXCLUDED.containsMatchIn(path) || CACHE.containsMatchIn(path) -> false
        path == ".mcp.json" || path == ".cursorrules" || path == ".daedalyze" || path.startsWith(".daedalyze/") -> true
        else -> INSTRUCTION.containsMatchIn(path) || DIRECTORY.containsMatchIn(path) || SHARED.containsMatchIn(path)
    }

    private val USER_DIRS = setOf(".claude", ".codex", ".agents", ".copilot", ".cursor")

    /** Variables that move one of them out of the home, as the adapters declare them. */
    private val VARIABLES = mapOf(".claude" to "CLAUDE_CONFIG_DIR", ".codex" to "CODEX_HOME", ".copilot" to "COPILOT_HOME")

    /** Where those variables lead; a relative path starts at [directory], where the server runs. */
    fun moved(environment: Map<String, String>, directory: Path): Map<String, Path> = VARIABLES.mapNotNull { (dir, name) ->
        try {
            environment[name]?.takeIf { it.isNotEmpty() }?.let { dir to directory.resolve(it) }
        } catch (_: InvalidPathException) {
            null
        }
    }.toMap()

    /** Never opened. */
    private val SECRETS = setOf(".claude/.credentials.json", ".codex/auth.json")

    /** In these the account and the sessions are next to the harness: only what the adapters read is opened. */
    private val ONLY = mapOf(
        ".copilot" to Regex(
            """^\.copilot/(copilot-instructions\.md$|(settings|mcp-config)\.json$|(instructions|skills|agents|hooks|installed-plugins)/)""",
        ),
        ".cursor" to Regex("""^\.cursor/((mcp|hooks)\.json$|(rules|skills|agents|commands|plugins/local)/)"""),
    )

    private fun isSecret(path: String): Boolean =
        path in SECRETS || ONLY[path.substringBefore('/')]?.containsMatchIn(path) == false

    /**
     * An existing file the server or the UI named: project-relative and inside
     * [root], or `~/…` inside the user layer when [home] is given (credentials
     * excepted), where [moved] names the directories that are not in it. Symlinks may not lead out. `null` for anything else.
     */
    fun resolve(root: Path, home: Path?, file: String, moved: Map<String, Path> = emptyMap()): Path? {
        if (!file.startsWith("~")) return inside(root, file)
        if (home == null || !(file.startsWith("~/") || file.startsWith("~\\"))) return null
        val parts = file.drop(2).split('/', '\\')
        if (parts.size < 2 || parts[0] !in USER_DIRS) return null
        val directory = moved[parts[0]] ?: home.resolve(parts[0])
        val target = inside(directory, parts.drop(1).joinToString("/")) ?: return null
        val real = directory.toRealPath().relativize(target.toRealPath()).joinToString("/").lowercase()
        return target.takeIf { !isSecret("${parts[0]}/$real") }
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
