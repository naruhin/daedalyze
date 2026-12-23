package io.github.naruhin.daedalyze

import com.google.gson.JsonElement
import com.google.gson.JsonNull
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.BufferedInputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/** Error codes of the protocol (packages/server/src/protocol.ts) and of the shell. */
object RpcCodes {
    const val BUSY = -32003
    const val CANCELLED = -32800

    /** The server is not running: the UI shows it as unavailable (shells/vscode/src/relay.ts). */
    const val UNAVAILABLE = -32099
}

class RpcException(val code: Int, message: String, val data: JsonElement? = null) : Exception(message)

/** A request in flight. */
class RpcCall(val result: CompletableFuture<JsonElement>, private val onCancel: () -> Unit) {
    fun cancel() = onCancel()
}

/**
 * JSON-RPC 2.0 with LSP framing (`Content-Length` headers) over the stdio of
 * `daedalyze serve --stdio`. One reader thread; writes are serialised.
 */
class RpcConnection(
    input: InputStream,
    private val output: OutputStream,
    private val onNotification: (method: String, params: JsonElement?) -> Unit,
    private val onError: (String) -> Unit,
) {
    private val input = BufferedInputStream(input)
    private val ids = AtomicInteger()
    private val pending = ConcurrentHashMap<Int, CompletableFuture<JsonElement>>()

    @Volatile
    private var closed = false

    fun listen() {
        thread(name = "Daedalyze server reader", isDaemon = true) {
            try {
                while (true) receive(readMessage(input) ?: break)
            } catch (error: IOException) {
                if (!closed) onError("Connection error: ${error.message}")
            } finally {
                close()
            }
        }
    }

    fun request(method: String, params: JsonElement?): RpcCall {
        val id = ids.incrementAndGet()
        val future = CompletableFuture<JsonElement>()
        pending[id] = future
        // After `pending`: a close in between fails this call too.
        if (closed) fail(id)
        else {
            try {
                write(message(method, params).apply { addProperty("id", id) })
            } catch (_: IOException) {
                fail(id)
            }
        }
        return RpcCall(future) {
            if (!future.isDone) notify("$/cancelRequest", JsonObject().apply { addProperty("id", id) })
        }
    }

    /** Sends a notification; a server that went away is not an error here. */
    fun notify(method: String, params: JsonElement? = null) {
        try {
            write(message(method, params))
        } catch (_: IOException) {
            // The reader reports the closed connection.
        }
    }

    fun close() {
        closed = true
        pending.keys.toList().forEach(::fail)
    }

    private fun fail(id: Int) {
        pending.remove(id)?.completeExceptionally(RpcException(RpcCodes.UNAVAILABLE, "The analysis server stopped."))
    }

    private fun message(method: String, params: JsonElement?) = JsonObject().apply {
        addProperty("jsonrpc", "2.0")
        addProperty("method", method)
        if (params != null && !params.isJsonNull) add("params", params)
    }

    private fun write(message: JsonObject) {
        val body = message.toString().toByteArray()
        synchronized(output) {
            output.write("Content-Length: ${body.size}\r\n\r\n".toByteArray(Charsets.US_ASCII))
            output.write(body)
            output.flush()
        }
    }

    private fun receive(text: String) {
        val message = try {
            JsonParser.parseString(text).asJsonObject
        } catch (error: RuntimeException) {
            onError("Malformed message: ${error.message}")
            return
        }
        val method = message.get("method")
        if (method != null) {
            onNotification(method.asString, message.get("params"))
            return
        }
        val id = message.get("id")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber } ?: return
        val call = pending.remove(id.asInt) ?: return
        val error = message.get("error")?.takeIf { it.isJsonObject }?.asJsonObject
        if (error == null) call.complete(message.get("result") ?: JsonNull.INSTANCE)
        else call.completeExceptionally(
            RpcException(
                error.get("code")?.asInt ?: RpcCodes.UNAVAILABLE,
                error.get("message")?.asString ?: "request failed",
                error.get("data"),
            ),
        )
    }
}

/** Reads one framed message; `null` at the end of the stream. */
internal fun readMessage(input: InputStream): String? {
    var length = -1
    var first = true
    while (true) {
        val line = readHeader(input) ?: if (first) return null else throw EOFException("end of stream in the headers")
        first = false
        if (line.isEmpty()) break
        val (name, value) = line.split(':', limit = 2).takeIf { it.size == 2 } ?: throw IOException("bad header: $line")
        if (name.trim().equals("Content-Length", ignoreCase = true)) length = value.trim().toIntOrNull() ?: -1
    }
    if (length < 0) throw IOException("no Content-Length")
    val body = input.readNBytes(length)
    if (body.size < length) throw EOFException("end of stream in a message")
    return body.toString(Charsets.UTF_8)
}

private fun readHeader(input: InputStream): String? {
    val line = StringBuilder()
    while (true) {
        val byte = input.read()
        if (byte < 0) return if (line.isEmpty()) null else throw EOFException("end of stream in a header")
        if (byte == '\n'.code) return line.removeSuffix("\r").toString()
        if (line.length > 1000) throw IOException("header too long")
        line.append(byte.toChar())
    }
}
