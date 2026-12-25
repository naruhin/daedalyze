package io.github.naruhin.daedalyze

import com.google.gson.JsonElement
import com.google.gson.JsonObject

/** Something the page wants to tell of a running session while the user looks elsewhere. */
data class LiveNotice(val text: String, val vendor: String, val sessionId: String) {
    /** The message that opens the session on the Live screen of the page. */
    fun focus(): JsonObject = JsonObject().apply {
        addProperty("type", "focus")
        addProperty("route", "live")
        add("session", JsonObject().apply {
            addProperty("vendor", vendor)
            addProperty("sessionId", sessionId)
        })
    }

    companion object {
        /** From the `notice` of a message of the page; `null` for anything malformed. */
        fun parse(notice: JsonElement?): LiveNotice? {
            val fields = notice as? JsonObject ?: return null
            val session = fields.get("session") as? JsonObject ?: return null
            return LiveNotice(
                text(fields, "text") ?: return null,
                text(session, "vendor") ?: return null,
                text(session, "sessionId") ?: return null,
            )
        }

        private fun text(fields: JsonObject, name: String): String? =
            fields.get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString
    }
}
