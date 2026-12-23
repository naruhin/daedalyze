import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire() {}
  },
}));

const { ComponentsProvider } = await import("../src/components.ts");
const { recorded } = await import("./recorded.ts");

describe("ComponentsProvider", () => {
  /** A provider whose loads end when the test says so. */
  function setup() {
    const loads: { resolve(ir: unknown): void; reject(error: Error): void }[] = [];
    const provider = new ComponentsProvider(
      () => new Promise((resolve, reject) => loads.push({ resolve, reject })),
    );
    return { provider, loads };
  }

  it("drops an answer that comes after the server went away", async () => {
    const { provider, loads } = setup();
    const late = provider.refresh();
    provider.clear("Node.js was not found");
    loads[0]?.resolve(recorded("workspace/ir"));
    await late;
    expect(provider.getChildren()).toEqual([]);
    expect(provider.message).toBe("Node.js was not found");

    const failing = provider.refresh();
    provider.clear("It crashed");
    loads[1]?.reject(new Error("connection closed"));
    await failing;
    expect(provider.message).toBe("It crashed");
  });

  it("loads again after a clear without waiting for the old load", async () => {
    const { provider, loads } = setup();
    const late = provider.refresh();
    provider.clear("It crashed");
    const next = provider.refresh();
    expect(loads).toHaveLength(2);
    // The old answer must not end the new load: a call now still shares it.
    loads[0]?.resolve(recorded("workspace/ir"));
    await late;
    expect(provider.getChildren()).toEqual([]);
    void provider.refresh();
    expect(loads).toHaveLength(2);
    loads[1]?.resolve(recorded("workspace/ir"));
    await next;
    expect(provider.getChildren().length).toBeGreaterThan(0);
    expect(provider.message).toBeUndefined();
  });
});
