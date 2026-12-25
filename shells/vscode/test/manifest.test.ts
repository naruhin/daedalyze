import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** What package.json promises: links, commands, context keys and pictures that exist. */
const file = (path: string) => new URL(`../${path}`, import.meta.url);
const manifest = JSON.parse(readFileSync(file("package.json"), "utf8"));
const { commands, viewsWelcome, walkthroughs, configuration, menus } = manifest.contributes;
const menuItems = Object.values(menus).flat() as { when?: string }[];
const source = readFileSync(file("src/extension.ts"), "utf8");

interface Step {
  id: string;
  description: string;
  media: { svg: string; altText: string };
  completionEvents: string[];
  when?: string;
}
const steps: Step[] = walkthroughs[0].steps;
const own = new Set(commands.map((c: { command: string }) => c.command));
const settings = new Set(Object.keys(configuration.properties));

describe("manifest", () => {
  it("links only to commands, settings and pages that exist", () => {
    const texts = [...steps.map((s) => s.description), ...viewsWelcome.map(contents)];
    const links = texts.flatMap((text) => [...text.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]));
    expect(links.length).toBeGreaterThan(8);
    for (const link of links) {
      if (link === "https://nodejs.org/en/download") continue;
      const [, command = "", args] = /^command:([^?]+)(?:\?(.*))?$/.exec(link ?? "") ?? [];
      if (command === "workbench.action.openSettings") {
        expect(settings).toContain(JSON.parse(decodeURIComponent(args ?? ""))[0]);
      } else if (command !== "vscode.openFolder") {
        expect(own).toContain(command);
      }
    }
  });

  it("registers every command it lists", () => {
    for (const command of own) expect(source).toContain(`registerCommand("${command}"`);
  });

  it("ships the pictures of the walkthrough, in the colours of the theme", () => {
    for (const { media } of steps) {
      expect(existsSync(file(media.svg)), media.svg).toBe(true);
      expect(media.altText).not.toBe("");
      const svg = readFileSync(file(media.svg), "utf8");
      // The page of the walkthrough allows no style attributes, scripts or files.
      expect(svg).not.toMatch(/style=|<style|<script|href=/);
      expect(svg).toContain("var(--vscode-foreground");
    }
  });

  it("uses context keys the extension sets, and ticks steps by real events", () => {
    const whens = [...viewsWelcome, ...steps, ...menuItems].map(
      (x: { when?: string }) => x.when ?? "",
    );
    const events = steps.flatMap((s) => s.completionEvents);
    for (const [, key] of [...whens, ...events]
      .join(" ")
      .matchAll(/daedalyze\.(noNode|ready|fixed|autoImport)\b/g)) {
      expect(source).toContain(`setContext("${key}"`);
    }
    for (const event of events) {
      const [kind, name = ""] = event.split(":");
      if (kind === "onCommand") expect(own).toContain(name);
      if (kind === "onSettingChanged") expect(settings).toContain(name);
    }
  });
});

function contents(entry: { contents: string }): string {
  return entry.contents;
}
