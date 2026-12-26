import type { NewHook, NewServer } from "@daedalyze/server/protocol";
import { type ReactNode, useState } from "react";
import { CreateBody, useVendors } from "./CreateBody.tsx";
import { VendorPicker } from "./VendorPicker.tsx";

/** The forms for what runs code: a hook and an MCP server. What will run is shown before the files. */

interface Props {
  kindPicker: ReactNode;
  onWritten: (status: string) => void;
}

/** The events every vendor has, by their common names; `tool`: a matcher can name tools. */
const EVENTS: { event: string; label: string; tool?: true }[] = [
  { event: "pre-tool-use", label: "Before a tool call; it can stop the call", tool: true },
  { event: "post-tool-use", label: "After a tool call", tool: true },
  { event: "prompt-submit", label: "When you send a prompt" },
  { event: "stop", label: "When the agent has finished its answer" },
  { event: "session-start", label: "When a session starts" },
  { event: "session-end", label: "When a session ends" },
  { event: "subagent-start", label: "When a subagent starts" },
  { event: "subagent-stop", label: "When a subagent has finished" },
  { event: "pre-compact", label: "Before the context is compacted" },
];

export function HookBody({ kindPicker, onWritten }: Props) {
  const { creates, vendors, onPick, named } = useVendors();
  const [event, setEvent] = useState("pre-tool-use");
  const [matcher, setMatcher] = useState("");
  const [command, setCommand] = useState("");
  const tool = EVENTS.some((e) => e.event === event && e.tool);
  const component: NewHook = {
    kind: "hook",
    event,
    ...(tool && matcher.trim() ? { matcher: matcher.trim() } : {}),
    command: command.trim(),
    ...named,
  };
  return (
    <CreateBody
      component={component}
      complete={component.command !== "" && vendors.length > 0}
      onWritten={onWritten}
    >
      {kindPicker}
      <label>
        When
        <select value={event} onChange={(e) => setEvent(e.target.value)}>
          {EVENTS.map((e) => (
            <option key={e.event} value={e.event}>
              {e.label}
            </option>
          ))}
        </select>
      </label>
      {tool && (
        <>
          <label data-wide="">
            Only for these tools (all when empty)
            <input
              value={matcher}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="dz-new-matcher"
              onChange={(e) => setMatcher(e.target.value)}
            />
          </label>
          <small id="dz-new-matcher">
            The matcher: names as the vendor writes them, such as Bash or Edit|Write.
          </small>
        </>
      )}
      <label data-wide="">
        Command
        <input
          data-autofocus=""
          value={command}
          autoComplete="off"
          spellCheck={false}
          aria-describedby="dz-new-command"
          onChange={(e) => setCommand(e.target.value)}
        />
      </label>
      <small id="dz-new-command">
        One line for the shell, such as node scripts/check.mjs. It gets the event as JSON on its
        standard input.
      </small>
      <VendorPicker creates={creates} vendors={vendors} onPick={onPick} />
    </CreateBody>
  );
}

const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export function ServerBody({ kindPicker, onWritten }: Props) {
  const { creates, vendors, onPick, named } = useVendors();
  const [name, setName] = useState("");
  const [remote, setRemote] = useState(false);
  const [command, setCommand] = useState("");
  const [variables, setVariables] = useState("");
  const [url, setUrl] = useState("");
  const [bearer, setBearer] = useState("");
  const given = lines(variables);
  const component: NewServer = {
    kind: "mcpServer",
    name: name.trim(),
    server: remote
      ? { url: url.trim(), ...(bearer.trim() ? { bearer: bearer.trim() } : {}) }
      : { command: command.trim(), ...(given.length > 0 ? { variables: given } : {}) },
    ...named,
  };
  const start = remote ? url : command;
  return (
    <CreateBody
      component={component}
      complete={component.name !== "" && start.trim() !== "" && vendors.length > 0}
      onWritten={onWritten}
    >
      {kindPicker}
      <label>
        Name
        <input
          data-autofocus=""
          value={name}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <fieldset>
        <legend>Server</legend>
        <label>
          <input
            type="radio"
            name="dz-new-server"
            checked={!remote}
            onChange={() => setRemote(false)}
          />
          Started on this machine
        </label>
        <label>
          <input
            type="radio"
            name="dz-new-server"
            checked={remote}
            onChange={() => setRemote(true)}
          />
          At an address
        </label>
      </fieldset>
      {remote ? (
        <>
          <label data-wide="">
            Address
            <input
              value={url}
              autoComplete="off"
              spellCheck={false}
              placeholder="https://"
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <label data-wide="">
            Variable with its token (optional)
            <input
              value={bearer}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="dz-new-bearer"
              onChange={(e) => setBearer(e.target.value)}
            />
          </label>
          <small id="dz-new-bearer">
            The name of an environment variable, such as DOCS_TOKEN, never the token itself.
          </small>
        </>
      ) : (
        <>
          <label data-wide="">
            Command
            <input
              value={command}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="dz-new-start"
              onChange={(e) => setCommand(e.target.value)}
            />
          </label>
          <small id="dz-new-start">
            With an exact version, such as npx -y docs-mcp@1.2.3: another release is code you have
            not checked.
          </small>
          <label data-wide="">
            Variables, one per line (optional)
            <textarea
              value={variables}
              rows={2}
              spellCheck={false}
              aria-describedby="dz-new-env"
              onChange={(e) => setVariables(e.target.value)}
            />
          </label>
          <small id="dz-new-env">
            NAME hands on a variable of your environment, NAME=value sets one. Secrets go by name
            only.
          </small>
        </>
      )}
      <VendorPicker creates={creates} vendors={vendors} onPick={onPick} />
    </CreateBody>
  );
}
