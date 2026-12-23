package io.github.naruhin.daedalyze

import com.google.gson.JsonElement
import com.google.gson.JsonObject

enum class Severity { ERROR, WARNING, INFO }

/** A finding at the first line of its range; [line] is 0-based. */
data class FileFinding(val line: Int, val severity: Severity, val code: String, val message: String)

/** Findings of `findings/list` by project-relative file. Those without a file stay in the panel. */
internal fun findingsByFile(result: JsonElement): Map<String, List<FileFinding>> {
    val findings = (result as? JsonObject)?.getAsJsonArray("findings") ?: return emptyMap()
    return findings.map { it.asJsonObject }.mapNotNull { finding ->
        val location = finding.getAsJsonObject("location") ?: return@mapNotNull null
        val file = location.get("file")?.asString?.takeIf(String::isNotEmpty) ?: return@mapNotNull null
        val line = location.getAsJsonArray("range")?.firstOrNull()?.asInt ?: 1
        val message = listOfNotNull(finding.get("message").asString, finding.get("recommendation")?.asString)
        file to FileFinding(
            (line - 1).coerceAtLeast(0),
            when (finding.get("level").asString) {
                "error" -> Severity.ERROR
                "warn" -> Severity.WARNING
                else -> Severity.INFO
            },
            finding.get("code").asString,
            message.joinToString("\n"),
        )
    }.distinct().groupBy({ it.first }, { it.second })
}
