// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { GLOSSARY, GLOSSARY_IDS } from "../src/glossary.ts";
import { useHelp } from "../src/help.ts";
import { useUi } from "../src/store.ts";
import { Term } from "../src/ui/Term.tsx";
import { fakeTransport, renderWith, resetUi } from "./fake.tsx";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  resetUi();
  useUi.setState({ guide: true });
  useHelp.setState({ open: undefined, term: undefined, asked: false });
});

const openHelp = async () => {
  const trigger = await screen.findByRole("button", { name: "Help" });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  return screen.findByRole("menu");
};
const pick = async (name: RegExp) =>
  fireEvent.click(within(await openHelp()).getByRole("menuitem", { name }));

describe("Glossary", () => {
  it("explains each term in one or two sentences, with an example", () => {
    for (const id of GLOSSARY_IDS) {
      const { term, text, example } = GLOSSARY[id];
      expect(term).toBeTruthy();
      expect(text.length, id).toBeLessThan(260);
      expect(example.length, id).toBeGreaterThan(20);
    }
  });

  it("explains a word where it stands, and leads to the others", async () => {
    renderWith(
      <p>
        Your <Term id="dead-weight">dead weight</Term>
      </p>,
    );
    fireEvent.click(screen.getByRole("button", { name: "dead weight" }));
    const box = await screen.findByRole("dialog", { name: "Dead weight" });
    expect(within(box).getByText(GLOSSARY["dead-weight"].text)).toBeTruthy();
    fireEvent.click(within(box).getByRole("button", { name: "All terms" }));
    expect(useHelp.getState()).toMatchObject({ open: "glossary", term: "dead-weight" });
  });

  it("opens from the help menu with every term", async () => {
    renderWith(<App />);
    await pick(/^Glossary/);
    const dialog = await screen.findByRole("dialog", { name: "Glossary" });
    expect(within(dialog).getAllByRole("term")).toHaveLength(GLOSSARY_IDS.length);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("Help menu", () => {
  it("lists the keys, also on ?, and switches the single ones off", async () => {
    renderWith(<App />);
    await screen.findByText("/w/basic");
    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(dialog).getByText("Go to a screen")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Use the single keys/ }));
    expect(useUi.getState().shortcuts).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    expect(useHelp.getState().open).toBeUndefined();
    useUi.getState().setShortcuts(true);
  });

  it("brings the hidden steps back, and links to the documentation", async () => {
    useUi.setState({ guide: false });
    renderWith(<App />);
    const docs = within(await openHelp()).getByRole("menuitem", { name: /^Documentation/ });
    expect(docs.getAttribute("href")).toMatch(/^https:\/\/github\.com\/naruhin\/daedalyze/);
    fireEvent.click(screen.getByRole("menuitem", { name: "Getting started" }));
    expect(await screen.findByRole("region", { name: "Getting started" })).toBeTruthy();
    expect(useUi.getState()).toMatchObject({ route: "context", guide: true });
  });

  it("starts with the import while no session is there", async () => {
    useUi.setState({ route: "map", placed: true });
    renderWith(<App />, fakeTransport({ "sessions/list": () => ({ total: 0, sessions: [] }) }));
    await pick(/^Getting started/);
    expect(useUi.getState().route).toBe("firstrun");
  });
});
