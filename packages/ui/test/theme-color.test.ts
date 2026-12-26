// @vitest-environment happy-dom
/** A canvas gets colours it can take, however the theme writes them. */
import { afterEach, expect, it, vi } from "vitest";
import { colorIn, themeReader } from "../src/themeColor.ts";

afterEach(() => vi.restoreAllMocks());

/** A browser that has worked the colour out: this DOM does not know `light-dark()`. */
function browser(raw: string, worked: string) {
  return vi.spyOn(globalThis, "getComputedStyle").mockImplementation((el) => {
    const own = el.tagName === "SPAN" ? { color: worked } : { getPropertyValue: () => raw };
    return own as unknown as CSSStyleDeclaration;
  });
}

it("asks the browser for the colour, not for what the theme wrote", () => {
  const style = browser("light-dark(#ffffff, #1c1c1e)", "rgb(28, 28, 30)");
  const read = themeReader(document.body);
  expect(read("--dz-bg", "#fff")).toBe("rgb(28, 28, 30)");
  // Each name once, and nothing is left on the page.
  const asked = style.mock.calls.length;
  read("--dz-bg", "#fff");
  expect(style.mock.calls.length).toBe(asked);
  expect(document.body.children).toHaveLength(0);
});

it("keeps the fallback for a variable the theme does not have", () => {
  browser("", "rgb(0, 0, 0)");
  expect(themeReader(document.body)("--dz-none", "#d33")).toBe("#d33");
});

it("gives a mixed colour as plain digits, so that a light can be made of it", () => {
  browser("", "color(srgb 0.85 0.3 0.72)");
  const pixels = { data: [217, 77, 184, 255] };
  const ctx = { clearRect: () => {}, fillRect: () => {}, getImageData: () => pixels };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
  vi.resetModules();
  return import("../src/themeColor.ts").then((fresh) =>
    expect(fresh.colorIn(document.body, "color-mix(in srgb, red, blue)")).toBe("#d94db8"),
  );
});

it("leaves a plain colour as it is", () => {
  browser("", "#aabbcc");
  expect(colorIn(document.body, "#aabbcc")).toBe("#aabbcc");
});
