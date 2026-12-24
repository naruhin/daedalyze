package io.github.naruhin.daedalyze

import com.intellij.openapi.application.PathManager
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.util.SystemInfo
import com.intellij.openapi.util.io.NioFiles
import com.intellij.util.EnvironmentUtil
import com.intellij.util.io.Decompressor
import com.intellij.util.io.HttpRequests
import com.intellij.util.system.CpuArch
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.HexFormat
import java.util.concurrent.TimeUnit

/** `node:sqlite` works without a flag since 22.13, `node:zlib` has zstd since 22.15. */
private val MIN_NODE = listOf(22, 15, 0)

/** Parses the output of `node -p process.versions.node`. */
internal fun parseNodeVersion(text: String): List<Int>? =
    Regex("""^\s*v?(\d+)\.(\d+)\.(\d+)""").find(text)?.destructured?.toList()?.map(String::toInt)

internal fun isSupportedNode(version: List<Int>): Boolean =
    version.zip(MIN_NODE).firstOrNull { (a, b) -> a != b }?.let { (a, b) -> a > b } ?: true

/**
 * The Node.js that runs the analysis server: the one from the settings, else
 * `node` on the PATH, else a copy the user agreed to download.
 */
object NodeRuntime {
    /** Pinned with its checksums from https://nodejs.org/dist/v24.24.0/SHASUMS256.txt. */
    const val VERSION = "24.24.0"
    internal val CHECKSUMS = mapOf(
        "win-x64" to "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
        "win-arm64" to "e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f",
        "darwin-x64" to "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
        "darwin-arm64" to "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
        "linux-x64" to "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
        "linux-arm64" to "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
    )

    private val platform: String? = run {
        val os = when {
            SystemInfo.isWindows -> "win"
            SystemInfo.isMac -> "darwin"
            SystemInfo.isLinux -> "linux"
            else -> return@run null
        }
        val arch = when (CpuArch.CURRENT) {
            CpuArch.X86_64 -> "x64"
            CpuArch.ARM64 -> "arm64"
            else -> return@run null
        }
        "$os-$arch"
    }

    val canDownload: Boolean get() = platform != null

    /** Only the executable is kept from the archive: the server needs no npm. */
    private val downloaded: Path
        get() = PathManager.getSystemDir().resolve("daedalyze").resolve("node-v$VERSION-$platform")
            .resolve(if (SystemInfo.isWindows) "node.exe" else "node")

    /** The executable to use. Throws [ServerException] when there is none. */
    fun find(configured: String): Path {
        if (configured.isNotBlank()) {
            val path = try {
                Path.of(configured.trim())
            } catch (_: IllegalArgumentException) {
                throw ServerException(FailureCause.NODE, "The Node.js path in the Daedalyze settings is not a valid path.")
            }
            check(path)?.let {
                throw ServerException(FailureCause.NODE, "Daedalyze cannot use the Node.js from its settings ($path): $it.")
            }
            return path
        }
        // Resolved here: Windows would look for a bare `node` in the working directory first.
        val name = if (SystemInfo.isWindows) "node.exe" else "node"
        val onPath = findOnPath(name, EnvironmentUtil.getValue("PATH").orEmpty())
        val problem = if (onPath == null) "it was not found on the PATH" else check(onPath)
        if (onPath != null && problem == null) return onPath
        if (canDownload && Files.isRegularFile(downloaded) && check(downloaded) == null) return downloaded
        throw ServerException(
            FailureCause.NODE,
            "Daedalyze needs Node.js ${MIN_NODE[0]}.${MIN_NODE[1]} or newer to run its analysis server, but $problem.",
        )
    }

    internal fun findOnPath(name: String, path: String): Path? = path.split(File.pathSeparatorChar)
        .map { it.trim('"') }
        .mapNotNull { directory -> runCatching { Path.of(directory) }.getOrNull() }
        // A relative entry would depend on the working directory.
        .filter(Path::isAbsolute)
        .map { it.resolve(name) }
        .firstOrNull { Files.isRegularFile(it) && Files.isExecutable(it) }

    /** What is wrong with this executable, or `null` when the server can run on it. */
    private fun check(node: Path): String? {
        val process = try {
            ProcessBuilder(node.toString(), "-p", "process.versions.node").redirectErrorStream(true).start()
        } catch (error: IOException) {
            return "it cannot be run (${error.message})"
        }
        process.outputStream.close()
        if (!process.waitFor(15, TimeUnit.SECONDS)) {
            process.destroyForcibly()
            return "it did not answer"
        }
        val output = process.inputStream.bufferedReader().readText()
        val version = parseNodeVersion(output) ?: return "it did not print its version"
        return if (isSupportedNode(version)) null else "$node is v${version.joinToString(".")}"
    }

    /** Downloads the pinned Node.js from nodejs.org, checks its SHA-256 and keeps the executable. */
    fun download(indicator: ProgressIndicator): Path {
        val platform = platform ?: throw IOException("nodejs.org has no build for this platform")
        val name = "node-v$VERSION-$platform"
        val windows = platform.startsWith("win")
        val target = downloaded
        Files.createDirectories(target.parent)
        val work = Files.createTempDirectory(target.parent, "download")
        try {
            val archive = work.resolve("node.archive")
            val url = "https://nodejs.org/dist/v$VERSION/$name.${if (windows) "zip" else "tar.gz"}"
            HttpRequests.request(url).productNameAsUserAgent().saveToFile(archive, indicator)
            val sum = sha256(archive)
            if (sum != CHECKSUMS.getValue(platform)) throw IOException("the checksum of $url does not match: $sum")
            indicator.checkCanceled()
            val entry = if (windows) "$name/node.exe" else "$name/bin/node"
            val out = work.resolve("out")
            val decompressor = if (windows) Decompressor.Zip(archive) else Decompressor.Tar(archive)
            decompressor.filter { it.removePrefix("./") == entry }.extract(out)
            val node = out.resolve(entry)
            if (!windows) NioFiles.setExecutable(node)
            return Files.move(node, target, StandardCopyOption.REPLACE_EXISTING)
        } finally {
            NioFiles.deleteRecursively(work)
        }
    }

    internal fun sha256(file: Path): String {
        val digest = MessageDigest.getInstance("SHA-256")
        Files.newInputStream(file).use { input ->
            val buffer = ByteArray(1 shl 16)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return HexFormat.of().formatHex(digest.digest())
    }
}
