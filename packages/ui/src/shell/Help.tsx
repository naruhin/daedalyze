/**
 * Help: the "?" menu of the top bar (Getting started, Glossary, Keyboard
 * shortcuts, Documentation) and the window with the glossary or the keys.
 */
import { Dialog, DropdownMenu } from "radix-ui";
import { useEffect, useRef } from "react";
import { useRpc } from "../api.ts";
import { Button } from "../components.tsx";
import { GLOSSARY, GLOSSARY_IDS } from "../glossary.ts";
import { DOCS_URL, useHelp } from "../help.ts";
import { useUi } from "../store.ts";
import { Icon } from "../ui/icons.tsx";
import { Kbd } from "../ui/primitives.tsx";
import { rescueFocus } from "./focus.ts";

/** Id of "Getting started" on Context. */
export const GUIDE_ID = "ld-guide";

/** What shows the first steps now: First run while nothing is imported, then the list on Context. */
export function useStartGuide(): () => void {
  const init = useRpc("initialize");
  const sessions = useRpc("sessions/list", { limit: 1 });
  const traces = init.data?.vendors.some((v) => v.traces) ?? false;
  const empty = sessions.data?.total === 0;
  return () => {
    const ui = useUi.getState();
    if (traces && empty) {
      ui.showScreen("firstrun");
      return;
    }
    ui.setGuide(true);
    useHelp.setState({ asked: true });
    ui.showContext();
    // Once the menu has closed and given its focus back.
    setTimeout(() => document.getElementById(GUIDE_ID)?.focus(), 50);
  };
}

export function HelpMenu() {
  const start = useStartGuide();
  const show = useHelp((s) => s.show);
  const shortcuts = useUi((s) => s.shortcuts);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="dz-iconbtn" aria-label="Help" title="Help">
          <Icon name="help" size={16} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="dz-blade dz-menu" align="end" sideOffset={6}>
          <DropdownMenu.Item className="dz-menu-item" onSelect={start}>
            <Icon name="action" size={14} />
            Getting started
          </DropdownMenu.Item>
          <DropdownMenu.Item className="dz-menu-item" onSelect={() => show("glossary")}>
            <Icon name="instruction" size={14} />
            Glossary
            <small>what the words mean</small>
          </DropdownMenu.Item>
          <DropdownMenu.Item className="dz-menu-item" onSelect={() => show("keys")}>
            <Icon name="keyboard" size={14} />
            Keyboard shortcuts
            {shortcuts && (
              <span className="dz-menu-key" aria-hidden="true">
                ?
              </span>
            )}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="dz-menu-sep" />
          <DropdownMenu.Item asChild className="dz-menu-item">
            <a href={DOCS_URL} target="_blank" rel="noreferrer">
              <Icon name="file" size={14} />
              Documentation
              <small>opens the browser</small>
            </a>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Keys by place. `single`: a key alone, which the switch below the list turns off. */
const KEYS: readonly { place: string; keys: readonly [caps: string[], what: string][] }[] = [
  {
    place: "Everywhere",
    keys: [
      [["Ctrl K", "/"], "Find a component, session, file or action"],
      [["Alt 1…9"], "Go to a screen"],
      [["Alt ←"], "Go back"],
      [["?"], "Show these keys"],
      [["Esc"], "Close what is open"],
    ],
  },
  { place: "Context", keys: [[["[", "]"], "Previous or next agent"]] },
  {
    place: "Fix queue",
    keys: [
      [["J", "K"], "Next or previous row"],
      [["O"], "Open the file"],
      [["C"], "Open the component"],
      [["F"], "Preview the fix"],
      [["D", "U"], "Dismiss, undo"],
    ],
  },
  {
    place: "Sessions",
    keys: [
      [["F2"], "Name the session"],
      [["P"], "Pin it"],
      [["←", "→"], "On a session: previous or next event"],
      [["Shift ←", "Shift →"], "On a session: previous or next problem"],
    ],
  },
];

function Keys() {
  const shortcuts = useUi((s) => s.shortcuts);
  const setShortcuts = useUi((s) => s.setShortcuts);
  return (
    <>
      {KEYS.map(({ place, keys }) => (
        <section key={place}>
          <h3>{place}</h3>
          <dl className="dz-keys">
            {keys.map(([caps, what]) => (
              <div key={what}>
                <dt>
                  {caps.map((c) => (
                    <Kbd key={c}>{c}</Kbd>
                  ))}
                </dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <label className="dz-keys-off">
        <input
          type="checkbox"
          checked={shortcuts}
          onChange={(e) => setShortcuts(e.target.checked)}
        />{" "}
        Use the single keys / ? [ ]
      </label>
    </>
  );
}

function Glossary() {
  const term = useHelp((s) => s.term);
  const at = useRef<HTMLDivElement>(null);
  useEffect(() => at.current?.scrollIntoView?.({ block: "nearest" }), []);
  return (
    <dl className="dz-glossary">
      {GLOSSARY_IDS.map((id) => (
        <div key={id} ref={id === term ? at : undefined} data-at={id === term ? "" : undefined}>
          <dt>{GLOSSARY[id].term}</dt>
          <dd>
            {GLOSSARY[id].text}
            <span className="dz-term-ex">
              <span>For example:</span> {GLOSSARY[id].example}
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Mounted once by the App; open it with `useHelp.getState().show(…)`. */
export function HelpDialog() {
  const open = useHelp((s) => s.open);
  const close = useHelp((s) => s.close);
  const opener = useRef<Element | null>(null);
  const title = open === "keys" ? "Keyboard shortcuts" : "Glossary";
  return (
    <Dialog.Root open={open !== undefined} onOpenChange={(next) => !next && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dz-palette-bg" />
        <Dialog.Content
          className="dz-blade dz-palette dz-help"
          aria-describedby={undefined}
          onOpenAutoFocus={() => {
            opener.current = document.activeElement;
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (opener.current instanceof HTMLElement) opener.current.focus();
            rescueFocus();
          }}
        >
          <div className="dz-help-head">
            <Dialog.Title asChild>
              <h2>{title}</h2>
            </Dialog.Title>
            <Dialog.Close asChild>
              <Button kind="secondary" size="sm">
                Close
              </Button>
            </Dialog.Close>
          </div>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to be reachable by keyboard */}
          <section className="dz-help-body" aria-label={title} tabIndex={0}>
            {open === "keys" ? <Keys /> : <Glossary />}
          </section>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
