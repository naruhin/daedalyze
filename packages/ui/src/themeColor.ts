/**
 * Colours of the theme for a canvas. A theme may write a colour in any way CSS knows, such
 * as `light-dark()` or `color-mix()`; a canvas takes only some of them, and keeps the colour
 * it had before when it does not. So the browser works a colour out first.
 */
let pixel: CanvasRenderingContext2D | null | undefined;

/** The colour as `#rrggbb` where it has no transparency, or as it came where nothing can tell. */
function hexOf(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  if (pixel === undefined)
    pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!pixel) return color;
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = "#888888";
  pixel.fillStyle = color;
  pixel.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = pixel.getImageData(0, 0, 1, 1).data;
  if (a < 255) return color;
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** Any colour of CSS as it is inside `el`. */
export function colorIn(el: HTMLElement, color: string): string {
  const probe = document.createElement("span");
  probe.style.color = color;
  el.appendChild(probe);
  const worked = getComputedStyle(probe).color;
  probe.remove();
  return hexOf(worked || color);
}

/** Reads variables of the theme inside `el`, each once: a new theme needs a new reader. */
export function themeReader(el: HTMLElement): (name: string, fallback: string) => string {
  const known = new Map<string, string>();
  return (name, fallback) => {
    let color = known.get(name);
    if (color === undefined) {
      const set = getComputedStyle(el).getPropertyValue(name).trim();
      color = set && colorIn(el, `var(${name})`);
      known.set(name, color);
    }
    return color || fallback;
  };
}
