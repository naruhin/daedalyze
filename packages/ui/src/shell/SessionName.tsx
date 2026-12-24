import type { SessionLabel, SessionRef } from "@daedalyze/server/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { type FormEvent, useRef, useState } from "react";
import { create } from "zustand";
import { refreshLabels, useTransport } from "../api.ts";
import { Button } from "../components.tsx";
import { useUi } from "../store.ts";
import { KeyHint, LevelTag } from "../ui/primitives.tsx";
import { rescueFocus } from "./focus.ts";

/** Longest own name the server takes (`MAX_SESSION_NAME` of the store). */
const MAX_NAME = 200;

export interface Naming extends SessionRef {
  /** Own name now. */
  own?: string;
  /** The name it has without an own one. */
  automatic: string;
}

interface NamingState {
  session?: Naming;
  open(session: Naming): void;
  close(): void;
}

/** The one dialog that names a session, opened from any screen. */
export const useNaming = create<NamingState>((set) => ({
  open: (session) => set({ session }),
  close: () => set({ session: undefined }),
}));

type Change = SessionRef & { name?: string | null; pinned?: boolean };

/** Names or pins a session (`sessions/label`); every screen with sessions is refreshed. */
export function useLabel() {
  const transport = useTransport();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (change: Change): Promise<SessionLabel> =>
      transport.request("sessions/label", change),
    onSuccess: () => refreshLabels(client),
  });
}

/** Why the last change was not saved; nothing while all is well. */
export function LabelError({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <p className="dz-fixnote" role="alert">
      <LevelTag level="error" /> Not saved: {error.message}
    </p>
  );
}

/**
 * Names a session. An empty field gives the automatic name back. Mounted once
 * by the App; open it with `useNaming.getState().open(session)`.
 */
export function SessionNameDialog() {
  const session = useNaming((s) => s.session);
  const close = useNaming((s) => s.close);
  const opener = useRef<Element | null>(null);
  return (
    <Dialog.Root open={session !== undefined} onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dz-palette-bg" />
        <Dialog.Content
          className="dz-blade dz-palette dz-fixbox dz-namebox"
          aria-describedby={undefined}
          onOpenAutoFocus={() => {
            opener.current = document.activeElement;
          }}
          // Radix gives the focus back to a trigger only, and this dialog has none.
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (opener.current instanceof HTMLElement) opener.current.focus();
            rescueFocus();
          }}
        >
          {session && <NameForm key={`${session.vendor}/${session.sessionId}`} session={session} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function NameForm({ session }: { session: Naming }) {
  const { vendor, sessionId, own, automatic } = session;
  const close = useNaming((s) => s.close);
  const [name, setName] = useState(own ?? "");
  const label = useLabel();
  const save = (value: string) => {
    if (label.isPending) return;
    label.mutate({ vendor, sessionId, name: value.trim() || null }, { onSuccess: close });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save(name);
  };
  return (
    <form className="dz-fixin" onSubmit={submit}>
      <header className="dz-fixhead">
        <Dialog.Title>Rename session</Dialog.Title>
      </header>
      <div className="dz-fixscroll">
        <div className="dz-fixform dz-nameform">
          <label>
            Name
            <input
              type="text"
              value={name}
              maxLength={MAX_NAME}
              placeholder={automatic}
              onChange={(e) => setName(e.target.value)}
              onFocus={(e) => e.target.select()}
            />
          </label>
        </div>
        <p className="dz-fixnote">
          Leave it empty for the automatic name: {automatic}. Own names are kept on this machine,
          outside the repository.
        </p>
        <LabelError error={label.error} />
      </div>
      <footer className="dz-fixfoot">
        <KeyHint
          keys={[
            [["Enter"], "save"],
            [["Esc"], "close"],
          ]}
        />
        {own && (
          <Button kind="secondary" disabled={label.isPending} onClick={() => save("")}>
            Use automatic name
          </Button>
        )}
        <Button kind="secondary" onClick={close}>
          Cancel
        </Button>
        <Button disabled={label.isPending} onClick={() => save(name)}>
          {label.isPending ? "Saving…" : "Save"}
        </Button>
      </footer>
    </form>
  );
}

/** Rename and Pin, for the pages of one session. */
export function SessionLabelButtons({
  session,
  pinned,
  size = "sm",
}: {
  session: Naming;
  pinned: boolean;
  size?: "md" | "sm";
}) {
  const { vendor, sessionId } = session;
  const label = useLabel();
  return (
    <>
      <Button kind="secondary" size={size} onClick={() => useNaming.getState().open(session)}>
        Rename
      </Button>
      <Button
        kind="secondary"
        size={size}
        pressed={pinned}
        disabled={label.isPending}
        title={
          label.error
            ? `Not saved: ${label.error.message}`
            : "Pinned sessions come first in the list"
        }
        onClick={() => label.mutate({ vendor, sessionId, pinned: !pinned })}
      >
        {pinned ? "Pinned" : "Pin"}
      </Button>
      <LabelError error={label.error} />
    </>
  );
}

/** Keys on a focused session: F2 names it; P pins it, while single-key shortcuts are on. */
export function labelKey(event: {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): "name" | "pin" | undefined {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return undefined;
  if (event.key === "F2") return "name";
  return event.key.toLowerCase() === "p" && useUi.getState().shortcuts ? "pin" : undefined;
}
