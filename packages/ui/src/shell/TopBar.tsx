import type { ImportResultMessage } from "@daedalyze/server/protocol";
import { DropdownMenu } from "radix-ui";
import { type MouseEvent, type ReactNode, useEffect, useState } from "react";
import { useActivity, useImport, useImporting, useReload, useRpc, useTransport } from "../api.ts";
import { Button } from "../components.tsx";
import { EDITOR_LABELS, EDITORS, isEditor } from "../editor.ts";
import { plural } from "../format.ts";
import { formatPlace } from "../location.ts";
import { NAV_OF, NAV_ROUTES, type NavRoute, navPlace, ROUTE_TITLES, useUi } from "../store.ts";
import { isTheme, saveTheme, THEMES, themeHint, themeLabel } from "../theme.ts";
import { inEditor } from "../transport.ts";
import { Icon, Mark } from "../ui/icons.tsx";
import { Kbd, OriginTag } from "../ui/primitives.tsx";
import { changeNote, watchProblem } from "./changes.ts";
import { useQueueRows } from "./data.ts";
import { countLevels } from "./queueModel.ts";

/** `command:` link of the theme setting; the panel allows only this command (shells/vscode). */
const THEME_SETTING_URI = `command:workbench.action.openSettings?${encodeURIComponent(
  JSON.stringify(["daedalyze.theme"]),
)}`;

/**
 * Next to Context: the warning rows of the Fix queue (errors included), the
 * same rows and count as its "Warnings" filter, so dismissing one lowers it.
 * Next to Sessions: the imported sessions.
 */
function useNavCounts(): Partial<
  Record<NavRoute, { text: string; tone?: string; describe: string }>
> {
  const queue = useQueueRows();
  const sessions = useRpc("sessions/list");
  const counts: ReturnType<typeof useNavCounts> = {};
  if (!queue.isPending) {
    const { error, warn } = countLevels(queue.rows);
    if (error > 0 || warn > 0) {
      counts.context = {
        text: `${error > 0 ? "✕" : "▲"}${error + warn}`,
        tone: error > 0 ? "error" : "warn",
        describe: `Fix queue: ${[
          ...(error > 0 ? [plural(error, "error")] : []),
          ...(warn > 0 ? [plural(warn, "warning")] : []),
        ].join(", ")}`,
      };
    }
  }
  if (sessions.data && sessions.data.total > 0) {
    counts.sessions = {
      text: String(sessions.data.total),
      describe: `${plural(sessions.data.total, "session")} imported`,
    };
  }
  return counts;
}

function Nav() {
  const route = useUi((s) => s.route);
  const context = useUi((s) => s.context);
  const live = useUi((s) => s.live);
  const navigate = useUi((s) => s.navigate);
  const counts = useNavCounts();
  const current = NAV_OF[route];
  return (
    <>
      <nav className="dz-nav" aria-label="Screens">
        {NAV_ROUTES.map((r, i) => {
          const place = navPlace(r, { context, live });
          const count = counts[r];
          return (
            <a
              key={r}
              href={`#${formatPlace(place)}`}
              aria-current={current === r ? "page" : undefined}
              aria-describedby={count ? `dz-nav-count-${r}` : undefined}
              aria-keyshortcuts={`Alt+${i + 1}`}
              title={`${ROUTE_TITLES[r]} (Alt+${i + 1})`}
              onClick={(e: MouseEvent) => {
                if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                navigate(place);
              }}
            >
              {ROUTE_TITLES[r]}
              {count && (
                <span
                  className="dz-count"
                  data-tone={count.tone}
                  aria-hidden="true"
                  title={count.describe}
                >
                  {count.text}
                </span>
              )}
            </a>
          );
        })}
      </nav>
      {NAV_ROUTES.map((r) =>
        counts[r] ? (
          <span key={r} id={`dz-nav-count-${r}`} hidden>
            {counts[r]?.describe}
          </span>
        ) : null,
      )}
    </>
  );
}

/**
 * The screens in one menu, for narrow windows (below 760 px, where the nav
 * row hides): the button names the current screen, the menu lists all four
 * with their counts and Alt+digit keys.
 */
function ScreenMenu() {
  const route = useUi((s) => s.route);
  const context = useUi((s) => s.context);
  const live = useUi((s) => s.live);
  const navigate = useUi((s) => s.navigate);
  const counts = useNavCounts();
  const current = NAV_OF[route];
  const count = current ? counts[current] : undefined;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="dz-screenmenu"
          aria-label={`Screens: ${current ? ROUTE_TITLES[current] : ROUTE_TITLES[route]}${count ? `, ${count.describe}` : ""}`}
        >
          <span className="dz-topmenu-name">
            {current ? ROUTE_TITLES[current] : ROUTE_TITLES[route]}
          </span>
          {count && (
            <span className="dz-count" data-tone={count.tone} aria-hidden="true">
              {count.text}
            </span>
          )}
          <span aria-hidden="true">▾</span>
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="dz-blade dz-menu" align="start" sideOffset={6}>
          <DropdownMenu.RadioGroup
            value={current ?? ""}
            onValueChange={(next) => navigate(navPlace(next as NavRoute, { context, live }))}
          >
            {NAV_ROUTES.map((r, i) => {
              const c = counts[r];
              return (
                <DropdownMenu.RadioItem
                  key={r}
                  value={r}
                  className="dz-menu-item"
                  aria-keyshortcuts={`Alt+${i + 1}`}
                >
                  <span className="dz-menu-check" aria-hidden="true">
                    <DropdownMenu.ItemIndicator>●</DropdownMenu.ItemIndicator>
                  </span>
                  {ROUTE_TITLES[r]}
                  {c && (
                    <>
                      <span className="dz-count" data-tone={c.tone} aria-hidden="true">
                        {c.text}
                      </span>
                      <span className="sr-only">, {c.describe}</span>
                    </>
                  )}
                  <span className="dz-menu-key" aria-hidden="true">
                    Alt+{i + 1}
                  </span>
                </DropdownMenu.RadioItem>
              );
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Back to the place before the last move, when there is one. */
function BackButton() {
  const last = useUi((s) => s.history.at(-1));
  const back = useUi((s) => s.back);
  if (!last) return null;
  const to = `Back to ${ROUTE_TITLES[last.route]}`;
  return (
    <button
      type="button"
      className="dz-iconbtn"
      onClick={back}
      title={`${to} (Alt+←)`}
      aria-label={to}
      aria-keyshortcuts="Alt+ArrowLeft"
    >
      <Icon name="back" size={16} />
    </button>
  );
}

/** How long a finished import or reload stays on screen. */
const STATUS_MS = 6000;

/** Progress line under the top bar while an import or a reload runs. */
function Progress() {
  const activity = useActivity();
  const progress = useUi((s) => s.importProgress);
  if (activity?.status !== "pending") return null;
  if (activity.kind === "import" && progress && progress.total > 0) {
    const share = Math.min(100, Math.round((progress.done / progress.total) * 100));
    return (
      <div className="dz-progress" aria-hidden="true">
        <i style={{ width: `${share}%` }} />
      </div>
    );
  }
  return (
    <div className="dz-progress" data-indeterminate="" aria-hidden="true">
      <i />
    </div>
  );
}

/**
 * Feedback of Import logs and Reload, wherever they were started: a status
 * panel at the bottom of the window (the toast of the concept). Success goes
 * away by itself; a failure stays with its Retry. After them come the note about
 * a change of the harness files and what keeps the server from watching them.
 */
function ActivityStatus() {
  const activity = useActivity();
  const progress = useUi((s) => s.importProgress);
  const importing = useImport();
  const [hidden, setHidden] = useState<number>();
  const failed =
    activity?.kind === "import" && activity.status === "success"
      ? (activity.data as ImportResultMessage).failed
      : [];
  const settled = activity?.status === "success" && failed.length === 0;
  const at = activity?.submittedAt;
  useEffect(() => {
    if (!settled) return;
    const timer = setTimeout(() => setHidden(at), STATUS_MS);
    return () => clearTimeout(timer);
  }, [settled, at]);

  const changed = useUi((s) => s.filesChanged);
  const noteAt = changed?.at;
  useEffect(() => {
    if (noteAt === undefined) return;
    const timer = setTimeout(() => {
      if (useUi.getState().filesChanged?.at === noteAt) useUi.setState({ filesChanged: undefined });
    }, STATUS_MS);
    return () => clearTimeout(timer);
  }, [noteAt]);
  const note = changed && { text: changeNote(changed.change) };

  const watch = useRpc("initialize").data?.watch;
  const trouble = watchProblem(watch);
  const [seen, setSeen] = useState<string>();
  // Solved: the same problem later is a new one.
  useEffect(() => {
    if (!trouble) setSeen(undefined);
  }, [trouble]);
  const problem = trouble === seen ? undefined : trouble;

  let content: ReactNode = null;
  let tone = "";
  if (activity && hidden !== activity.submittedAt) {
    if (activity.kind === "reload") {
      if (activity.status === "pending") content = "Reloading…";
      else if (activity.status === "error") {
        tone = "error";
        content = (
          <span className="text-error">
            <span className="dz-glyph" data-level="error" aria-hidden="true" /> Reload failed:{" "}
            {activity.error?.message}
          </span>
        );
      } else if (activity.status === "success") content = "Reloaded the harness files";
    } else if (activity.status === "pending") {
      content = progress
        ? `Importing ${progress.vendor} logs… ${progress.done} / ${progress.total}`
        : "Importing logs…";
    } else if (activity.status === "error") {
      tone = "error";
      content = (
        <span className="inline-flex flex-wrap items-baseline gap-2">
          <span className="text-error">
            <span className="dz-glyph" data-level="error" aria-hidden="true" /> Import failed:{" "}
            {activity.error?.message}
          </span>
          <Button kind="text" onClick={() => importing.mutate(undefined)}>
            Retry
          </Button>
          <Button kind="text" onClick={() => setHidden(activity.submittedAt)}>
            Dismiss
          </Button>
        </span>
      );
    } else if (activity.status === "success") {
      const result = activity.data as ImportResultMessage;
      content = (
        <span className="inline-flex flex-wrap items-baseline gap-x-2">
          <span>
            Imported {plural(result.imported, "session")} · {result.unchanged} unchanged
          </span>
          {failed.length > 0 && (
            <>
              <details className="relative inline-block">
                <summary className="cursor-pointer text-error">
                  <span className="dz-glyph" data-level="error" aria-hidden="true" />{" "}
                  {plural(failed.length, "session")} failed
                </summary>
                <ul className="m-0 mt-1 max-h-64 w-96 max-w-[80vw] list-none overflow-auto p-0 text-left">
                  {failed.map((f) => (
                    <li key={f.session} className="py-0.5">
                      <span className="font-mono">{f.session}</span>
                      <span className="text-muted"> — {f.error}</span>
                    </li>
                  ))}
                </ul>
              </details>
              <Button kind="text" onClick={() => setHidden(activity.submittedAt)}>
                Dismiss
              </Button>
            </>
          )}
        </span>
      );
    }
  }
  if (!content && note) content = note.text;
  if (!content && problem) {
    tone = "error";
    content = (
      <span className="inline-flex flex-wrap items-baseline gap-2">
        <span className="text-error">
          <span className="dz-glyph" data-level="error" aria-hidden="true" /> {problem}
        </span>
        <Button kind="text" onClick={() => setSeen(problem)}>
          Dismiss
        </Button>
      </span>
    );
  }
  return (
    <div
      role="status"
      className="pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2"
      data-tone={tone || undefined}
    >
      {content && (
        <div
          className="dz-blade dz-statusline pointer-events-auto max-w-[90vw] px-4 py-2.5"
          style={{ ["--edge" as string]: tone ? "var(--dz-error)" : "var(--dz-accent)" }}
        >
          {content}
        </div>
      )}
    </div>
  );
}

/**
 * The settings menu at the right of the top bar (a sliders icon, as the
 * title-bar actions of the IDE): the workspace, how tokens are counted, the
 * colour theme, the editor files open in (browser), and Import logs and Reload, which have buttons of their own
 * only from 900 px up. In VS Code a theme picked here holds for the panel;
 * the last item opens the setting `daedalyze.theme` that keeps it.
 */
function SettingsMenu({ tokens, traces }: { tokens: ReactNode; traces: boolean }) {
  const transport = useTransport();
  const init = useRpc("initialize");
  const reload = useReload();
  const importing = useImport();
  const busy = useImporting();
  const theme = useUi((s) => s.theme);
  const setTheme = useUi((s) => s.setTheme);
  const editor = useUi((s) => s.editor);
  const setEditor = useUi((s) => s.setEditor);
  const root = init.data?.root ?? "";
  const vscode = transport.host === "vscode";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="dz-iconbtn" aria-label="Settings" title="Settings">
          <Icon name="settings" size={16} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="dz-blade dz-menu" align="end" sideOffset={6}>
          {root && (
            <DropdownMenu.Label className="dz-menu-label" title={root}>
              <Icon name="file" size={13} />
              <span className="truncate">{root}</span>
            </DropdownMenu.Label>
          )}
          {tokens && (
            <DropdownMenu.Label className="dz-menu-label">Tokens {tokens}</DropdownMenu.Label>
          )}
          <DropdownMenu.Separator className="dz-menu-sep" />
          <DropdownMenu.Label className="dz-menu-label" data-heading="">
            Theme
          </DropdownMenu.Label>
          <DropdownMenu.RadioGroup
            value={theme}
            onValueChange={(next) => {
              if (!isTheme(next)) return;
              setTheme(next);
              saveTheme(next, transport.host);
            }}
          >
            {THEMES.map((value) => (
              <DropdownMenu.RadioItem
                key={value}
                value={value}
                className="dz-menu-item"
                title={themeHint(value, transport.host)}
              >
                <span className="dz-menu-check" aria-hidden="true">
                  <DropdownMenu.ItemIndicator>✓</DropdownMenu.ItemIndicator>
                </span>
                {themeLabel(value, transport.host)}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
          {vscode && (
            <DropdownMenu.Item asChild className="dz-menu-item">
              <a href={THEME_SETTING_URI}>
                <span className="dz-menu-check" aria-hidden="true" />
                Keep it in settings…
                <small>this panel only</small>
              </a>
            </DropdownMenu.Item>
          )}
          {transport.openSettings && (
            <DropdownMenu.Item className="dz-menu-item" onSelect={() => transport.openSettings?.()}>
              <span className="dz-menu-check" aria-hidden="true" />
              Keep it in settings…
              <small>this panel only</small>
            </DropdownMenu.Item>
          )}
          {!transport.open && (
            <>
              <DropdownMenu.Separator className="dz-menu-sep" />
              <DropdownMenu.Label className="dz-menu-label" data-heading="">
                Open files in
              </DropdownMenu.Label>
              <DropdownMenu.RadioGroup
                value={editor}
                onValueChange={(next) => isEditor(next) && setEditor(next)}
              >
                {EDITORS.map((value) => (
                  <DropdownMenu.RadioItem key={value} value={value} className="dz-menu-item">
                    <span className="dz-menu-check" aria-hidden="true">
                      <DropdownMenu.ItemIndicator>✓</DropdownMenu.ItemIndicator>
                    </span>
                    {EDITOR_LABELS[value]}
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
            </>
          )}
          <DropdownMenu.Separator className="dz-menu-sep" />
          {traces && (
            <DropdownMenu.Item
              className="dz-menu-item"
              disabled={busy}
              onSelect={() => importing.mutate(undefined)}
            >
              <Icon name="import" size={14} />
              {busy ? "Importing…" : "Import logs"}
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item
            className="dz-menu-item"
            disabled={reload.isPending}
            onSelect={() => reload.mutate()}
          >
            <Icon name="reload" size={14} />
            Reload
            {init.data && !inEditor(transport.host) && (
              <small>{init.data.watch.state === "on" ? "automatic" : "files not watched"}</small>
            )}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * The top bar of every screen: the mark and the workspace path (home), Back
 * when there is history, the screens with their counts, the search field
 * that opens the palette, Import logs and Reload (only in the settings menu
 * below 900 px), and the settings menu. The screens fold into a menu of their
 * own below 760 px.
 */
export function TopBar() {
  const init = useRpc("initialize");
  const reload = useReload();
  const importing = useImport();
  const busy = useImporting();
  const shortcuts = useUi((s) => s.shortcuts);
  const openPalette = useUi((s) => s.openPalette);
  const showContext = useUi((s) => s.showContext);
  const traces = init.data?.vendors.some((v) => v.traces) ?? false;
  const local = init.data?.tokens.method !== "api";
  const tokens = init.data ? (
    local ? (
      <OriginTag origin="est" title={`Local estimate (${init.data.tokens.id})`} />
    ) : (
      <OriginTag
        origin="config"
        label="◆ api"
        title={`Counted by the provider API (${init.data.tokens.id})`}
      />
    )
  ) : undefined;
  return (
    <header className="dz-top">
      <button
        type="button"
        className="dz-brand"
        onClick={() => showContext()}
        aria-label="Daedalyze: go to Context"
        title={init.data ? `Daedalyze · ${init.data.root}` : "Daedalyze"}
      >
        <Mark />
        <span className="min-w-0">
          <b aria-hidden="true">
            DAEDAL<span>yze</span>
          </b>
          {init.data && <small>{init.data.root}</small>}
        </span>
      </button>
      <BackButton />
      <ScreenMenu />
      <Nav />
      <span className="flex-1" />
      <button
        type="button"
        className="dz-search"
        onClick={() => openPalette()}
        aria-label="Find a component, session, finding, file or action"
        aria-keyshortcuts={shortcuts ? "Control+K /" : "Control+K"}
        title="Find (Ctrl+K)"
      >
        <Icon name="search" size={16} />
        <span className="dz-label">Find item, file, session</span>
        <Kbd>{shortcuts ? "/" : "Ctrl K"}</Kbd>
      </button>
      <div className="dz-top-actions">
        {traces && (
          <Button
            kind="secondary"
            size="sm"
            disabled={busy}
            onClick={() => importing.mutate(undefined)}
            title="Import the session logs of this repository"
          >
            <Icon name="import" size={14} />
            {busy ? "Importing…" : "Import logs"}
          </Button>
        )}
        <button
          type="button"
          className="dz-iconbtn"
          disabled={reload.isPending}
          onClick={() => reload.mutate()}
          aria-label="Reload"
          title="Reload: read the harness files again"
        >
          <Icon name="reload" size={16} />
        </button>
      </div>
      <SettingsMenu tokens={tokens} traces={traces} />
      <Progress />
      <ActivityStatus />
    </header>
  );
}
