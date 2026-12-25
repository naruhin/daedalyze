import type { Method } from "@daedalyze/server/protocol";
import { QueryClientProvider } from "@tanstack/react-query";
import { configure, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { createQueryClient, TransportContext } from "../src/api.ts";
import { useUi } from "../src/store.ts";
import { type FileLocation, RpcError, type Transport } from "../src/transport.ts";
import data from "./data/basic.json" with { type: "json" };

// As in vitest.config.ts: on a slow machine of CI a screen may need more than the usual second.
if (process.env.CI) configure({ asyncUtilTimeout: 5_000 });

interface Recorded {
  method: string;
  params?: unknown;
  result: unknown;
}

const calls = (data as { calls: Recorded[] }).calls;

/** The recorded response of a call: same method and params, else the first of the method. */
export function recorded<T = unknown>(method: Method, params?: unknown): T {
  const exact = calls.find(
    (c) =>
      c.method === method && JSON.stringify(c.params ?? null) === JSON.stringify(params ?? null),
  );
  const any = exact ?? calls.find((c) => c.method === method);
  if (!any) throw new Error(`no recorded ${method}`);
  return structuredClone(any.result) as T;
}

export interface FakeTransport extends Transport {
  requests: { method: string; params?: unknown }[];
  opened: FileLocation[];
  notify(method: string, params: unknown): void;
}

/**
 * A transport that answers from `test/data/basic.json`, recorded from the real
 * server on fixtures/basic. `overrides` replace answers per method.
 */
export function fakeTransport(
  overrides: Partial<Record<Method, (params: unknown) => unknown>> = {},
): FakeTransport {
  const listeners = new Set<(m: string, p: unknown) => void>();
  const fake: FakeTransport = {
    host: "test",
    requests: [],
    opened: [],
    async request(method, params) {
      fake.requests.push({ method, ...(params !== undefined ? { params } : {}) });
      const override = overrides[method];
      if (override) return override(params) as never;
      try {
        return recorded(method, params) as never;
      } catch {
        throw new RpcError(-32002, `no recorded answer for ${method}`);
      }
    },
    onNotification(listener) {
      const l = listener as (m: string, p: unknown) => void;
      listeners.add(l);
      return () => listeners.delete(l);
    },
    open(location) {
      fake.opened.push(location);
    },
    notify(method, params) {
      for (const l of listeners) l(method, params);
    },
  };
  return fake;
}

export function renderWith(ui: ReactElement, transport: Transport = fakeTransport()) {
  const client = createQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return {
    transport,
    ...render(
      <TransportContext.Provider value={transport}>
        <QueryClientProvider client={client}>{ui}</QueryClientProvider>
      </TransportContext.Provider>,
    ),
  };
}

/** Puts the UI store back to its start: Context, no history, nothing open. For `afterEach`. */
export function resetUi(): void {
  useUi.setState({
    route: "context",
    nodeId: undefined,
    context: undefined,
    session: undefined,
    live: undefined,
    event: undefined,
    missing: undefined,
    history: [],
    importProgress: undefined,
    palette: { open: false, query: "" },
    queueOpen: false,
    railOpen: false,
    shortcuts: true,
    liveCommands: false,
    liveNotices: false,
    autoImport: false,
    editor: "none",
    placed: false,
  });
}

/** Opens the settings menu of the top bar (Radix opens on pointer down). */
export async function openSettings(): Promise<HTMLElement> {
  const trigger = await screen.findByRole("button", { name: "Settings" });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  return screen.findByRole("menu");
}
