/**
 * What lies over the graph of a session: how much of it is shown and a search at the top
 * right, what needs the user under the words at the top left, the zoom at the bottom right,
 * and what a click on a building does at the bottom. All carry `data-over`: the canvas keeps
 * its words and nodes out of them.
 */
import type { LiveSessionInfo } from "@daedalyze/server/protocol";
import { useId, useState } from "react";
import { kindLabel } from "../../labels.ts";
import { Icon, KindIcon, Segmented } from "../../ui/index.ts";
import type { Alert } from "./alerts.ts";
import { type Detail, find, LEVELS, type Level, visible } from "./detail.ts";
import type { Move } from "./LiveCanvas.tsx";
import type { LookInfo } from "./looks/index.ts";
import { isQuiet, type LiveModel, type NodeKey } from "./model.ts";
import { isUntold, shortPath } from "./text.ts";
import { STATE_WORD, type Work } from "./works.ts";

/** Alerts on screen; the others are counted. */
const ALERTS = 3;

export function DetailLevel({
  model,
  detail,
  onChange,
}: {
  model: LiveModel;
  detail: Detail;
  onChange: (detail: Detail) => void;
}) {
  const count = (level: Level) => visible(model, { ...detail, level }).size;
  const all = model.nodes.size;
  const hidden = all - count(detail.level);
  return (
    <div className="lv-level">
      <span title={hidden > 0 ? `${hidden} of ${all} components are hidden` : "Nothing is hidden"}>
        <Icon name={hidden > 0 ? "eyeOff" : "eye"} size={17} />
      </span>
      <Segmented<Level>
        label="Show"
        size="sm"
        value={detail.level}
        options={LEVELS.map(({ value, label, title }) => ({
          value,
          title,
          label: (
            <>
              {label} <small>{count(value)}</small>
            </>
          ),
        }))}
        onChange={(level) => onChange({ ...detail, level })}
      />
      {detail.off.size > 0 && (
        <button
          type="button"
          className="lv-over-button"
          title="Components you have taken off the graph: a click brings them back"
          onClick={() => onChange({ ...detail, off: new Set() })}
        >
          Bring back {detail.off.size}
        </button>
      )}
    </div>
  );
}

/** Finds a component by name or kind; the camera flies to the one chosen. */
export function Finder({
  model,
  session,
  onFind,
}: {
  model: LiveModel;
  session: LiveSessionInfo | undefined;
  onFind: (key: NodeKey) => void;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const found = find(model, text, kindLabel);
  const open = text.trim() !== "";
  const choose = (key: NodeKey | undefined) => {
    if (!key) return;
    setText("");
    onFind(key);
  };
  return (
    <div className="lv-find">
      <Icon name="search" size={15} />
      <input
        type="text"
        role="combobox"
        aria-label="Find a component"
        aria-expanded={open}
        aria-controls={id}
        aria-activedescendant={open && found[at] ? `${id}-${at}` : undefined}
        placeholder="Find a component"
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setAt(0);
        }}
        onBlur={() => setText("")}
        onKeyDown={(e) => {
          const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (step && found.length > 0) setAt((at + step + found.length) % found.length);
          else if (e.key === "Enter") choose(found[at]?.key);
          else if (e.key === "Escape") setText("");
          else return;
          e.preventDefault();
        }}
      />
      {open && (
        <div className="lv-found" id={id} role="listbox" aria-label="Components found">
          {found.map((n, i) => (
            <button
              key={n.key}
              id={`${id}-${i}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={i === at}
              title={n.label}
              // Before the field loses the focus.
              onPointerDown={(e) => {
                e.preventDefault();
                choose(n.key);
              }}
            >
              <KindIcon kind={n.kind} size={14} />
              <span>{n.label.includes("/") ? shortPath(n.label, 34) : n.label}</span>
              <small>
                {isUntold(n, session)
                  ? "runs not logged"
                  : isQuiet(n)
                    ? "not used yet"
                    : kindLabel(n.kind)}
              </small>
            </button>
          ))}
          {found.length === 0 && <p>No component has this name</p>}
        </div>
      )}
    </div>
  );
}

/** What needs the user, in blinking words: a click flies to it. */
export function AlertPills({
  alerts,
  onShow,
}: {
  alerts: readonly Alert[];
  onShow: (alert: Alert) => void;
}) {
  if (alerts.length === 0) return null;
  return (
    <ul className="lv-alerts" data-over="top" aria-label="Needs you">
      {alerts.slice(0, ALERTS).map((a) => (
        <li key={a.id}>
          <button
            type="button"
            data-level={a.level}
            title="Show where it is"
            onClick={() => onShow(a)}
          >
            <i aria-hidden="true" />
            <span>{a.text}</span>
          </button>
        </li>
      ))}
      {alerts.length > ALERTS && <li className="lv-more">and {alerts.length - ALERTS} more</li>}
    </ul>
  );
}

export function Zoom({ onMove }: { onMove: (move: Move) => void }) {
  return (
    <fieldset className="lv-zoom" data-over="" aria-label="Zoom">
      <button
        type="button"
        aria-label="Zoom in"
        title="Closer"
        onClick={() => onMove({ to: "in" })}
      >
        <Icon name="plus" size={16} />
      </button>
      <button
        type="button"
        aria-label="Zoom out"
        title="Farther"
        onClick={() => onMove({ to: "out" })}
      >
        <Icon name="minus" size={16} />
      </button>
      <button
        type="button"
        aria-label="Fit"
        title="Everything on the screen"
        onClick={() => onMove({ to: "fit" })}
      >
        <Icon name="fit" size={16} />
      </button>
    </fieldset>
  );
}

/** Says that the buildings are links, in the dress of the look; the links themselves for the keyboard. */
export function Doors({
  works,
  look,
  onOpen,
}: {
  works: readonly Work[];
  look: LookInfo;
  onOpen: (work: Work) => void;
}) {
  const doors = works.filter((w) => w.opens);
  if (doors.length === 0) return null;
  const [article, places] = [
    /^[aeiou]/.test(look.door) ? "an" : "a",
    [...new Set(doors.map((w) => w.opens))],
  ];
  return (
    <div className="lv-doors" data-over="bottom" data-look={look.value}>
      <Icon name="open" size={14} />
      <span>
        Click {article} {look.door} with an arrow: it opens {places.join(", ")}
      </span>
      <ul aria-label="Pipeline">
        {doors.map((w) => (
          <li key={w.id}>
            <button type="button" onClick={() => onOpen(w)}>
              {w.label}: {STATE_WORD[w.state]}, open {w.opens}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
