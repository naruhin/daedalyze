import {
  createMessageConnection,
  type MessageConnection,
  ResponseError,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";
import { dispatch, toRpcError } from "./rpc.ts";
import type { HarnessService } from "./service.ts";

export interface StdioServer {
  connection: MessageConnection;
  /** Resolves when the client closes the streams or calls `exit`. */
  closed: Promise<void>;
  /** Stops serving, as if the client had called `exit`. */
  close(): void;
}

/**
 * JSON-RPC 2.0 over stdio with LSP framing (`Content-Length` headers), for IDE
 * shells. Nothing else may write to `output`: logs go to stderr.
 */
export function serveStdio(
  service: HarnessService,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): StdioServer {
  const connection = createMessageConnection(
    new StreamMessageReader(input),
    new StreamMessageWriter(output),
  );
  // A notification to a client that went away must not crash the server.
  const notify = (method: string, params: unknown) => {
    try {
      connection.sendNotification(method, params).catch(() => {});
    } catch {
      // Disposed or closed connection.
    }
  };
  connection.onRequest(async (method, params, token) => {
    const abort = new AbortController();
    const subscription = token.onCancellationRequested(() => abort.abort());
    try {
      return await dispatch(service, method, params, {
        signal: abort.signal,
        notify,
      });
    } catch (error) {
      const rpc = toRpcError(error);
      throw new ResponseError(rpc.code, rpc.message, rpc.data);
    } finally {
      subscription.dispose();
    }
  });
  const stops = [
    service.onChanged((change) => notify("workspace/changed", change)),
    service.onWatch((state) => notify("workspace/watch", state)),
  ];
  let close = () => {};
  const closed = new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      for (const stop of stops) stop();
      connection.dispose();
      // Stop reading: an open stdin would keep the process alive after `exit`.
      const stream = input as NodeJS.ReadableStream & { destroy?: () => void };
      stream.pause();
      if (input === process.stdin) stream.destroy?.();
      resolve();
    };
    close = finish;
    connection.onClose(finish);
    connection.onNotification("exit", finish);
  });
  connection.listen();
  return { connection, closed, close: () => close() };
}
