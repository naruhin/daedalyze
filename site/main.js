// What the page does beyond reading: move the eye, take components off the bar, show the output
// of a command, copy a command, start the demo.
// The numbers are those of the made-up repository in docs/assets/screens/cli-*.svg.

const SESSIONS = 24;
const ITEMS = [
  { name: "CLAUDE.md", kind: "instruction", tokens: 505 },
  { name: "old-changelog", kind: "skill", tokens: 50, used: 0 },
  { name: "load-test", kind: "skill", tokens: 49, used: 0 },
  { name: "pdf-invoices", kind: "skill", tokens: 43, used: 0 },
  { name: "legacy-porter", kind: "agent", tokens: 40, used: 0 },
  { name: "release-checklist", kind: "skill", tokens: 33, used: 6 },
  { name: "db-migration", kind: "skill", tokens: 31, used: 6 },
  { name: "reviewer", kind: "agent", tokens: 23, used: 18 },
];
const ALL = ITEMS.reduce((sum, item) => sum + item.tokens, 0);
const unused = ITEMS.filter((item) => item.used === 0);
const off = new Set();

const load = document.querySelector("[data-load]");
const bar = load.querySelector("[data-bar]");
const list = load.querySelector("[data-items]");
const total = load.querySelector("[data-total]");
const verdict = load.querySelector("[data-verdict]");
const shortcut = load.querySelector("[data-unused]");
const FIRST_VERDICT = verdict.textContent;

const tokensOf = (items) => items.reduce((sum, item) => sum + item.tokens, 0);

/** What Daedalyze can say about the last component that was taken away. */
function say(last) {
  if (off.size === 0) return FIRST_VERDICT;
  const gone = ITEMS.filter((item) => off.has(item));
  const saved = `${tokensOf(gone)} tokens less at every start.`;
  const doubt = last && off.has(last) ? last : gone.find((item) => item.used !== 0);
  if (!doubt || doubt.used === 0) {
    const rest = gone.filter((item) => item.used !== 0);
    if (rest.length === 0) return `${saved} No session used what you took away.`;
    return `${saved} But some of it was in use. Test that before you delete it.`;
  }
  if (doubt.used === undefined) {
    return `${saved} But the logs cannot say which rules of ${doubt.name} mattered. Test them.`;
  }
  return `${saved} But ${doubt.used} of ${SESSIONS} sessions used ${doubt.name}. Test it before you delete it.`;
}

const views = ITEMS.map((item) => {
  const segment = document.createElement("div");
  segment.className = "seg";
  segment.style.setProperty("--share", String(item.tokens / ALL));
  if (item.tokens / ALL > 0.3) {
    const label = document.createElement("span");
    label.textContent = item.name;
    segment.append(label);
  }
  segment.title = `${item.name}, ${item.tokens} tokens`;

  const name = document.createElement("span");
  name.textContent = item.name;
  const size = document.createElement("small");
  size.textContent = item.used === 0 ? `${item.tokens}, never used` : String(item.tokens);
  const button = document.createElement("button");
  button.type = "button";
  button.append(name, size);
  const row = document.createElement("li");
  row.append(button);

  for (const el of [segment, button]) {
    el.style.setProperty("--k", `var(--${item.kind})`);
    el.toggleAttribute("data-unused", item.used === 0);
    el.addEventListener("click", () => {
      if (!off.delete(item)) off.add(item);
      draw(item);
    });
    el.addEventListener("pointerenter", () => segment.setAttribute("data-lit", ""));
    el.addEventListener("pointerleave", () => segment.removeAttribute("data-lit"));
  }
  button.addEventListener("focus", () => segment.setAttribute("data-lit", ""));
  button.addEventListener("blur", () => segment.removeAttribute("data-lit"));
  return { item, segment, button, row };
});

function draw(last) {
  for (const { item, segment, button } of views) {
    segment.toggleAttribute("data-off", off.has(item));
    button.setAttribute("aria-pressed", String(!off.has(item)));
  }
  total.textContent = String(ALL - tokensOf([...off]));
  verdict.textContent = say(last);
  const allGone = unused.every((item) => off.has(item));
  shortcut.textContent = allGone ? "Put everything back" : "Take the four away";
}

shortcut.addEventListener("click", () => {
  const allGone = unused.every((item) => off.has(item));
  if (allGone) off.clear();
  else for (const item of unused) off.add(item);
  draw();
});

bar.replaceChildren(...views.map((view) => view.segment));
load.querySelector("[data-scale]").replaceChildren(
  ...[0, 200, 400, 600].map((tokens) => {
    const tick = document.createElement("span");
    tick.style.setProperty("--at", String(tokens / ALL));
    tick.textContent = String(tokens);
    return tick;
  }),
);
list.replaceChildren(...views.map((view) => view.row));
shortcut.hidden = false;
draw();

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    let done = "Copied";
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
    } catch {
      // No access to the clipboard: select the command, so that the keys can copy it.
      getSelection().selectAllChildren(button.previousElementSibling);
      done = "Selected";
    }
    button.textContent = done;
    setTimeout(() => {
      button.textContent = "Copy";
    }, 1600);
  });
}

// The demo starts in place where there is room for it; elsewhere the link opens it.
const stage = document.querySelector("[data-stage]");
const link = stage.querySelector("a");
link.addEventListener("click", (event) => {
  const newTab = event.ctrlKey || event.metaKey || event.shiftKey;
  if (newTab || stage.clientWidth < 900) return;
  event.preventDefault();
  const frame = document.createElement("iframe");
  frame.src = link.href;
  frame.title = "The Live screen of Daedalyze on a demo session";
  stage.replaceChildren(frame);
  frame.focus();
});

// The commands: one output at a time. Without this script all of them are shown.
const tabs = [...document.querySelectorAll("[data-tour] [role=tab]")];
function show(tab) {
  for (const each of tabs) {
    const chosen = each === tab;
    each.setAttribute("aria-selected", String(chosen));
    each.tabIndex = chosen ? 0 : -1;
    document.getElementById(each.getAttribute("aria-controls")).hidden = !chosen;
  }
}
for (const [i, tab] of tabs.entries()) {
  tab.addEventListener("click", () => show(tab));
  tab.addEventListener("keydown", (event) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = tabs[(i + step + tabs.length) % tabs.length];
    show(next);
    next.focus();
  });
}
show(tabs[0]);

// The eye looks at the pointer, and its pupil narrows over what was never used.
const eyes = [...document.querySelectorAll("[data-eye]")];
/** How far the pupil goes, in units of the drawing: it must not touch the lids. */
const REACH = { x: 17, y: 20 };
const gaze = document.querySelector("[data-gaze]");
function look(event) {
  gaze.style.setProperty("--to-x", `${event.clientX}px`);
  gaze.style.setProperty("--to-y", `${event.clientY}px`);
  gaze.toggleAttribute("data-on", event.pointerType === "mouse");
  const spotted = event.target instanceof Element && event.target.closest("[data-unused]");
  for (const eye of eyes) {
    const box = eye.getBoundingClientRect();
    const dx = event.clientX - (box.left + box.width / 2);
    const dy = event.clientY - (box.top + box.height / 2);
    const far = Math.hypot(dx, dy) || 1;
    const pull = Math.min(1, far / 320);
    eye.style.setProperty("--x", `${((dx / far) * pull * REACH.x).toFixed(1)}px`);
    eye.style.setProperty("--y", `${((dy / far) * pull * REACH.y).toFixed(1)}px`);
    eye.toggleAttribute("data-spotted", Boolean(spotted));
  }
}
addEventListener("pointermove", look, { passive: true });
addEventListener("pointerdown", look, { passive: true });
