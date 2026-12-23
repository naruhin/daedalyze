package io.github.naruhin.daedalyze

/** The `index.html` of the UI bundle, prepared for the JCEF panel. */
internal object Page {
    /** Never resolved: every request for it is answered from the plugin's files. */
    const val ORIGIN = "https://daedalyze.invalid"
    const val URL = "$ORIGIN/index.html"

    /** Only our own scripts run, and the page reaches no network. */
    fun contentSecurityPolicy(nonce: String): String = listOf(
        "default-src 'none'",
        "script-src 'self' 'nonce-$nonce'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
    ).joinToString("; ")

    /**
     * Sets the theme and adds the bridge ahead of the bundle's script.
     * [post] is a JS statement that sends the string `message` to the plugin.
     */
    fun html(index: String, nonce: String, theme: UiTheme, post: String, themeScript: String): String {
        val bridge = """
            <script nonce="$nonce">
            window.acquireJetBrainsApi = () => ({ postMessage(data) { const message = JSON.stringify(data); $post } });
            document.addEventListener("DOMContentLoaded", () => { $themeScript });
            </script>
        """.trimIndent()
        return index
            .replaceFirst(Regex("""<html\b[^>]*>"""), """<html lang="en" data-theme="${theme.id}">""")
            .replaceFirst("<head>", "<head>\n$bridge")
    }

    /** The bundle-relative path of a URL of the page, or `null` when it is not one. */
    fun path(url: String): String? {
        if (!url.startsWith("$ORIGIN/")) return null
        val path = url.removePrefix("$ORIGIN/").substringBefore('?').substringBefore('#')
        return path.takeIf { it.isNotEmpty() && Regex("[A-Za-z0-9._/-]+").matches(it) && ".." !in it }
    }

    fun mimeType(path: String): String = when (path.substringAfterLast('.')) {
        "html" -> "text/html"
        "js" -> "text/javascript"
        "css" -> "text/css"
        "svg" -> "image/svg+xml"
        "ico" -> "image/x-icon"
        "woff2" -> "font/woff2"
        else -> "application/octet-stream"
    }
}
