import type {
  ChangedNotification,
  ImportProgressNotification,
  InitializeResult,
  Method,
  ParamsOf,
  ResultOf,
  WatchState,
} from "@daedalyze/server/protocol";
import {
  type MutationState,
  QueryClient,
  type UseQueryResult,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useRef } from "react";
import { editorUrl, followLink } from "./editor.ts";
import { useUi } from "./store.ts";
import { type FileLocation, RpcError, type Transport } from "./transport.ts";

export const TransportContext = createContext<Transport | null>(null);

export function useTransport(): Transport {
  const transport = useContext(TransportContext);
  if (!transport) throw new Error("no transport: wrap the app in <TransportContext.Provider>");
  return transport;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Results change only on `workspace/changed`, which invalidates everything.
        staleTime: Number.POSITIVE_INFINITY,
        retry: (count, error) => count < 2 && !(error instanceof Error && "code" in error),
        refetchOnWindowFocus: false,
      },
    },
  });
}

/** Query key of a method call; every key starts with the method name. */
export const keyOf = <M extends Method>(method: M, params?: ParamsOf<M>) =>
  params === undefined ? [method] : [method, params];

/** Calls a read-only method and caches the result until the workspace changes. */
export function useRpc<M extends Method>(
  method: M,
  params?: ParamsOf<M>,
  options: { enabled?: boolean } = {},
): UseQueryResult<ResultOf<M>, Error> {
  const transport = useTransport();
  return useQuery({
    queryKey: keyOf(method, params),
    queryFn: ({ signal }) => transport.request(method, params as ParamsOf<M>, signal),
    enabled: options.enabled ?? true,
  });
}

/** Refetches what shows own names and pins of sessions. */
export const refreshLabels = (client: QueryClient): Promise<unknown> =>
  Promise.all(
    ["sessions/list", "sessions/get", "live/list"].map((method) =>
      client.invalidateQueries({ queryKey: [method] }),
    ),
  );

/** Refetches what shows scenario runs; nothing else depends on them. */
export const refreshRuns = (client: QueryClient): Promise<unknown> =>
  Promise.all(
    ["runs/state", "runs/plan", "tests/get", "rules/get"].map((method) =>
      client.invalidateQueries({ queryKey: [method] }),
    ),
  );

/**
 * Refetches every query when the server reports a change of config or logs,
 * and keeps the progress of an import (`trace/progress`) in the store.
 */
export function useWorkspaceChanges(): void {
  const transport = useTransport();
  const client = useQueryClient();
  useEffect(
    () =>
      transport.onNotification((method, params) => {
        if (method === "workspace/changed") {
          const { reason } = (params ?? {}) as Partial<ChangedNotification>;
          if (reason === "files") {
            const change = params as ChangedNotification;
            useUi.setState({ filesChanged: { change, at: Date.now() } });
          }
          void (reason === "label"
            ? refreshLabels(client)
            : reason === "runs"
              ? refreshRuns(client)
              : client.invalidateQueries());
        }
        if (method === "workspace/watch") {
          client.setQueryData<InitializeResult>(
            keyOf("initialize"),
            (init) => init && { ...init, watch: params as WatchState },
          );
        }
        if (method === "trace/progress") {
          useUi.setState({ importProgress: params as ImportProgressNotification });
        }
      }),
    [transport, client],
  );
}

export const IMPORT_KEY = ["trace/import"] as const;
export const RELOAD_KEY = ["workspace/reload"] as const;

/**
 * `trace/import`; the server's change notification refreshes the screens. All
 * callers share one mutation key, so `useActivity` shows the import started by
 * any button.
 */
export function useImport() {
  const transport = useTransport();
  return useMutation({
    mutationKey: IMPORT_KEY,
    mutationFn: (vendor?: string) => {
      useUi.setState({ importProgress: undefined });
      return transport.request("trace/import", vendor ? { vendor } : undefined);
    },
    onSettled: () => useUi.setState({ importProgress: undefined }),
  });
}

/** Where the page itself keeps the choice of the automatic import; an IDE has a setting for it. */
export const useHasAutoImport = (): boolean => useTransport().host === "browser";

/** JSON-RPC code of an import while another one runs (`ErrorCodes.Busy`). */
const BUSY = -32003;

/**
 * Imports new session logs once, when the page has opened, if the user has agreed to it.
 * Switching it on later waits for the next opening. It is an import like any other for the
 * busy buttons; the status line keeps quiet when it brings nothing (`Activity.auto`).
 */
export function useAutoImport(): void {
  const transport = useTransport();
  const here = useHasAutoImport();
  const vendors = useRpc("initialize").data?.vendors;
  const opened = useRef(false);
  const { mutate } = useMutation({
    mutationKey: IMPORT_KEY,
    meta: { auto: true },
    mutationFn: async () => {
      try {
        return await transport.request("trace/import", undefined);
      } catch (error) {
        // Another window does it already, and its result comes to this one too.
        if (error instanceof RpcError && error.code === BUSY)
          return { imported: 0, unchanged: 0, failed: [] };
        throw error;
      }
    },
    onSettled: () => useUi.setState({ importProgress: undefined }),
  });
  useEffect(() => {
    if (!vendors || opened.current) return;
    opened.current = true;
    if (here && useUi.getState().autoImport && vendors.some((v) => v.traces)) mutate();
  }, [vendors, here, mutate]);
}

/**
 * Whether importing sessions can tell the use of the vendor's components. Those of
 * a custom source are used in the sessions of other vendors. True until the server has said.
 */
export function useLogsRead(vendor: string): boolean {
  const info = useRpc("initialize").data?.vendors.find((v) => v.vendors.includes(vendor));
  return !info || info.traces || info.adapter === "custom";
}

/** `workspace/reload`: reads the harness files again. */
export function useReload() {
  const transport = useTransport();
  return useMutation({
    mutationKey: RELOAD_KEY,
    mutationFn: () => transport.request("workspace/reload", undefined),
  });
}

/** The latest import or reload, wherever it was started: for status lines and busy buttons. */
export interface Activity {
  kind: "import" | "reload";
  status: MutationState["status"];
  /** `ImportResultMessage` of a finished import. */
  data: MutationState["data"];
  error: Error | null;
  submittedAt: number;
  /** Started by the page, not by a button. */
  auto: boolean;
}

export function useActivity(): Activity | undefined {
  const pick =
    (kind: Activity["kind"]) => (m: { state: MutationState; meta?: Record<string, unknown> }) => ({
      kind,
      status: m.state.status,
      data: m.state.data,
      error: m.state.error as Error | null,
      submittedAt: m.state.submittedAt,
      auto: m.meta?.auto === true,
    });
  const imports = useMutationState({
    filters: { mutationKey: IMPORT_KEY },
    select: pick("import"),
  });
  const reloads = useMutationState({
    filters: { mutationKey: RELOAD_KEY },
    select: pick("reload"),
  });
  return [...imports, ...reloads].sort((a, b) => a.submittedAt - b.submittedAt).at(-1);
}

/** An import is running, started from any button. */
export function useImporting(): boolean {
  return (
    useMutationState({
      filters: { mutationKey: IMPORT_KEY, status: "pending" },
      select: (m) => m.state.status,
    }).length > 0
  );
}

/**
 * How to open a place here: through the IDE shell, or in the browser through a
 * link of the chosen editor. `undefined` where it cannot be opened.
 */
export function useOpener(): (location: FileLocation) => (() => void) | undefined {
  const transport = useTransport();
  const editor = useUi((s) => s.editor);
  const linked = !transport.open && editor !== "none";
  const root = useRpc("initialize", undefined, { enabled: linked }).data?.root;
  return useCallback(
    (location) => {
      if (transport.open) return () => transport.open?.(location);
      const url = linked && root ? editorUrl(editor, root, location) : undefined;
      return url ? () => followLink(url) : undefined;
    },
    [transport, linked, editor, root],
  );
}
