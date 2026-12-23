// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { KIND_COLOR, kindColor, useThemeKey } from "../src/components.tsx";
import { plural } from "../src/format.ts";
import { kindLabel, nodeDisplayName } from "../src/labels.ts";
import { formatPlace, parsePlace } from "../src/location.ts";
import { type Place, useUi } from "../src/store.ts";
import { initialTheme, saveTheme, storedTheme, THEME_KEY } from "../src/theme.ts";
import { StatTile } from "../src/ui/index.ts";
import { openSettings, renderWith } from "./fake.tsx";

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  useUi.setState({
    route: "context",
    nodeId: undefined,
    context: undefined,
    session: undefined,
    event: undefined,
    history: [],
    theme: "ide",
  });
});
afterEach(() => cleanup());

let themeKey = -1;
function ThemeKeyProbe() {
  themeKey = useThemeKey();
  return null;
}

describe("initialTheme", () => {
  it("takes ?theme first, then the shell's attribute in VS Code, else the saved choice", () => {
    expect(initialTheme({ host: "browser" })).toBe("daedalyze");
    expect(initialTheme({ host: "browser", stored: "ide" })).toBe("ide");
    expect(initialTheme({ host: "vscode" })).toBe("ide");
    expect(initialTheme({ host: "browser", query: "dark", stored: "daedalyze" })).toBe("dark");
    expect(initialTheme({ host: "browser", stored: "light", attribute: "daedalyze" })).toBe(
      "light",
    );
    expect(initialTheme({ host: "vscode", stored: "daedalyze", attribute: "ide" })).toBe("ide");
    expect(initialTheme({ host: "vscode", attribute: "neon" })).toBe("ide");
    expect(initialTheme({ host: "test", stored: "bogus", attribute: "daedalyze" })).toBe(
      "daedalyze",
    );
  });

  it("treats a JetBrains IDE like VS Code", () => {
    expect(initialTheme({ host: "jetbrains", stored: "light", attribute: "dark" })).toBe("dark");
    saveTheme("light", "jetbrains");
    expect(storedTheme()).toBeNull();
  });

  it("reads the old name of the brand theme", () => {
    expect(initialTheme({ host: "browser", stored: "redline" })).toBe("daedalyze");
    expect(initialTheme({ host: "browser", query: "redline" })).toBe("daedalyze");
  });

  it("saves the choice outside VS Code only", () => {
    saveTheme("ide", "vscode");
    expect(storedTheme()).toBeNull();
    saveTheme("ide", "browser");
    expect(localStorage.getItem(THEME_KEY)).toBe("ide");
  });
});

describe("theme menu", () => {
  it("lists the four themes in the settings menu, sets data-theme and keeps the choice", async () => {
    renderWith(<App />);
    await openSettings();
    const names = screen
      .getAllByRole("menuitemradio")
      .map((item) => item.textContent?.replace("✓", "").trim());
    expect(names).toEqual(["Follow system", "Light", "Dark", "Daedalyze"]);
    expect(
      screen.getByRole("menuitemradio", { name: "Follow system" }).getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(useUi.getState().theme).toBe("dark");
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
  });

  it("changes the key canvas charts redraw on", async () => {
    render(<ThemeKeyProbe />);
    const before = themeKey;
    await act(async () => {
      useUi.getState().setTheme("daedalyze");
      await Promise.resolve();
    });
    expect(themeKey).toBeGreaterThan(before);
  });
});

describe("history", () => {
  it("goes back to the screen and item left, with a button and Alt+Left", async () => {
    renderWith(<App />);
    await screen.findByText("/w/basic");
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
    act(() => useUi.getState().showSession({ vendor: "claude-code", sessionId: "S1" }));
    act(() => useUi.getState().showNode("claude-code:agent:project:code-reviewer"));
    fireEvent.click(screen.getByRole("button", { name: "Back to Session" }));
    expect(useUi.getState()).toMatchObject({
      route: "session",
      session: { vendor: "claude-code", sessionId: "S1" },
    });
    fireEvent.keyDown(window, { key: "ArrowLeft", code: "ArrowLeft", altKey: true });
    expect(useUi.getState().route).toBe("context");
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
  });

  it("opens screens with Alt+1…7", async () => {
    renderWith(<App />);
    await screen.findByText("/w/basic");
    act(() => {
      fireEvent.keyDown(window, { key: "4", code: "Digit4", altKey: true });
    });
    expect(useUi.getState().route).toBe("vendors");
    expect(screen.getByRole("link", { name: "Vendors" }).getAttribute("title")).toBe(
      "Vendors (Alt+4)",
    );
  });

  it("does not record a move within one screen", () => {
    useUi.getState().showContext({ vendor: "codex", agent: null });
    useUi.getState().showContext({ vendor: "codex", agent: "reviewer" });
    useUi.getState().showSession({ vendor: "codex", sessionId: "019a" });
    useUi.getState().selectEvent(4);
    useUi.getState().showSession({ vendor: "codex", sessionId: "019a" }, 7);
    expect(useUi.getState().history.map((p) => p.route)).toEqual(["context"]);
    expect(useUi.getState().event).toBe(7);
  });
});

describe("location", () => {
  it("round-trips the place of each screen", () => {
    const places: Place[] = [
      { route: "context" },
      { route: "item", nodeId: "codex:hook:project:PreToolUse:^Bash$:0.0" },
      { route: "sessions" },
      { route: "session", session: { vendor: "codex", sessionId: "019a" } },
      { route: "session", session: { vendor: "codex", sessionId: "019a" }, event: 12 },
      { route: "context", context: { vendor: "codex", agent: "reviewer" } },
      { route: "context", context: { vendor: "codex", agent: null } },
      { route: "vendors" },
      { route: "map" },
      { route: "firstrun" },
    ];
    for (const place of places) expect(parsePlace(`#${formatPlace(place)}`)).toEqual(place);
    expect(parsePlace("#/nope")).toEqual({ route: "notfound", missing: "/nope" });
    expect(parsePlace("#/item")).toMatchObject({ route: "notfound" });
    expect(parsePlace("?x=1")).toBeUndefined();
  });

  it("opens the links of the old four tabs on the new screens", () => {
    expect(parsePlace("?tab=overview")).toEqual({ route: "context" });
    expect(parsePlace("?tab=graph&node=n1")).toEqual({ route: "item", nodeId: "n1" });
    expect(parsePlace("?tab=graph")).toEqual({ route: "structure" });
    expect(parsePlace("?tab=sessions&vendor=codex&session=s")).toEqual({
      route: "session",
      session: { vendor: "codex", sessionId: "s" },
    });
    expect(parsePlace("?tab=nope")).toEqual({ route: "notfound", missing: "nope" });
  });
});

describe("labels", () => {
  it("names kinds, hooks and counts the same everywhere", () => {
    expect(kindLabel("mcpServer")).toBe("MCP server");
    expect(kindLabel("skill", { plural: true })).toBe("Skills");
    expect(kindLabel("custom")).toBe("custom");
    expect(
      nodeDisplayName({
        kind: "hook",
        name: "PreToolUse:^Bash$:0.0",
        rawEvent: "PreToolUse",
        matcher: "^Bash$",
      }),
    ).toBe("PreToolUse · ^Bash$");
    expect(nodeDisplayName({ kind: "hook", name: "Stop:0.0", rawEvent: "Stop" })).toBe(
      "Stop · any tool",
    );
    expect(plural(1, "use")).toBe("1 use");
    expect(plural(1234, "session")).toBe("1,234 sessions");
    expect(KIND_COLOR.mcpServer).toBe("--dz-kind-mcpServer");
    expect(kindColor("tool")).toBe("var(--dz-muted)");
  });
});

describe("StatTile", () => {
  it("shows its origin and is a button when it does something", () => {
    let clicked = false;
    render(
      <StatTile
        label="Findings"
        value="6"
        origin="config"
        tone="warn"
        onClick={() => {
          clicked = true;
        }}
      />,
    );
    const tile = screen.getByRole("button");
    expect(tile.textContent).toContain("◆ config");
    expect(tile.textContent).toContain("Open ›");
    expect(tile.dataset.tone).toBe("warn");
    fireEvent.click(tile);
    expect(clicked).toBe(true);
  });
});
