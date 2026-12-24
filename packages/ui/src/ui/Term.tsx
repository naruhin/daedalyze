import { Popover } from "radix-ui";
import { type ReactNode, useState } from "react";
import { GLOSSARY, type GlossaryId } from "../glossary.ts";
import { useHelp } from "../help.ts";

/**
 * A word with its explanation: a button that opens a short text, with a click,
 * a touch or the keyboard. Props: `id` of the glossary, the word as it is
 * written there (default: the entry's name), `plain` without the dotted line
 * (for tags that have a look of their own). Not inside another button.
 */
export function Term({
  id,
  children,
  plain = false,
}: {
  id: GlossaryId;
  children?: ReactNode;
  plain?: boolean;
}) {
  const entry = GLOSSARY[id];
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="dz-term"
          data-plain={plain ? "" : undefined}
          title={`What is this? ${entry.term}`}
        >
          {children ?? entry.term}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="dz-blade dz-termbox"
          aria-label={entry.term}
          align="start"
          sideOffset={6}
          collisionPadding={10}
        >
          <b>{entry.term}</b>
          <p>{entry.text}</p>
          <p className="dz-term-ex">
            <span>For example:</span> {entry.example}
          </p>
          <button
            type="button"
            className="dz-link dz-textbtn"
            onClick={() => {
              setOpen(false);
              useHelp.getState().show("glossary", id);
            }}
          >
            All terms
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
