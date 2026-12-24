/**
 * The way to the screens: four groups in the top bar, the screens of the
 * current group in a row under it, and all of them in one menu for narrow
 * windows. Alt+1…8 open a screen from anywhere.
 */
import { useQuery } from "@tanstack/react-query";
import { DropdownMenu } from "radix-ui";
import type { MouseEvent } from "react";
import { useRpc, useTransport } from "../api.ts";
import { plural } from "../format.ts";
import { formatPlace } from "../location.ts";
import {
  GROUP_OF,
  NAV_GROUPS,
  NAV_OF,
  NAV_ROUTES,
  NAV_TITLES,
  type NavRoute,
  navPlace,
  ROUTE_TITLES,
  useUi,
} from "../store.ts";
import { useQueueRows } from "./data.ts";
import { countLevels } from "./queueModel.ts";

/** How often the running sessions are asked for, for the dot at Sessions. */
const RUNNING_MS = 15_000;

/** The sessions that run now; 0 until known, and where the server cannot tell. */
function useRunning(): number {
  const transport = useTransport();
  const init = useRpc("initialize");
  const live = useQuery({
    queryKey: ["live/list"],
    queryFn: ({ signal }) => transport.request("live/list", undefined, signal),
    enabled: init.data?.vendors.some((v) => v.traces) ?? false,
    refetchInterval: RUNNING_MS,
  });
  return live.data?.sessions.length ?? 0;
}

interface Count {
  text?: string;
  tone?: string;
  /** A dot: something goes on there now. */
  live?: boolean;
  describe: string;
}

/**
 * Next to Context: what is to fix in the queue (errors and warnings), so that
 * dismissing a row lowers it. Next to Sessions: the imported ones, and a dot
 * while one runs.
 */
function useNavCounts(): Partial<Record<NavRoute, Count>> {
  const queue = useQueueRows();
  const sessions = useRpc("sessions/list");
  const running = useRunning();
  const counts: Partial<Record<NavRoute, Count>> = {};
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
  const total = sessions.data?.total ?? 0;
  const now = running > 0 ? `${plural(running, "session")} running now` : undefined;
  if (total > 0 || now) {
    counts.sessions = {
      ...(total > 0 ? { text: String(total) } : {}),
      live: running > 0,
      describe: [total > 0 ? `${plural(total, "session")} imported` : undefined, now]
        .filter(Boolean)
        .join(", "),
    };
  }
  if (now) counts.live = { live: true, describe: now };
  return counts;
}

function CountMark({ count }: { count: Count }) {
  return (
    <>
      {count.text && (
        <span className="dz-count" data-tone={count.tone} aria-hidden="true" title={count.describe}>
          {count.text}
        </span>
      )}
      {count.live && <i className="dz-livedot" aria-hidden="true" title={count.describe} />}
    </>
  );
}

/** The screens of a group worth offering: Vendors needs two of them, unless it is open. */
function useOffered(): (route: NavRoute) => boolean {
  const init = useRpc("initialize");
  const current = useUi((s) => s.route);
  const vendors = new Set(init.data?.vendors.flatMap((v) => v.vendors) ?? []).size;
  return (route) => route !== "vendors" || vendors !== 1 || current === "vendors";
}

const keyOf = (route: NavRoute) => `Alt+${NAV_ROUTES.indexOf(route) + 1}`;

function NavLink({
  route,
  title,
  current,
  count,
  id,
}: {
  route: NavRoute;
  title: string;
  /** `page`: this screen; `true`: a screen of its group. */
  current?: "page" | "true";
  count?: Count;
  id: string;
}) {
  const context = useUi((s) => s.context);
  const live = useUi((s) => s.live);
  const navigate = useUi((s) => s.navigate);
  const place = navPlace(route, { context, live });
  return (
    <>
      <a
        href={`#${formatPlace(place)}`}
        aria-current={current}
        aria-describedby={count ? id : undefined}
        aria-keyshortcuts={keyOf(route)}
        title={`${title} (${keyOf(route)})`}
        onClick={(e: MouseEvent) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          navigate(place);
        }}
      >
        {title}
        {count && <CountMark count={count} />}
      </a>
      {count && (
        <span id={id} hidden>
          {count.describe}
        </span>
      )}
    </>
  );
}

/** The groups, in the top bar. A group opens its first screen. */
export function Nav() {
  const route = useUi((s) => s.route);
  const counts = useNavCounts();
  const at = NAV_OF[route];
  return (
    <nav className="dz-nav" aria-label="Screens">
      {NAV_GROUPS.map(({ title, routes }) => {
        const first = routes[0];
        return (
          <NavLink
            key={first}
            id={`dz-nav-count-${first}`}
            route={first}
            title={title}
            current={
              route === first ? "page" : at && GROUP_OF[at]?.title === title ? "true" : undefined
            }
            count={counts[first]}
          />
        );
      })}
    </nav>
  );
}

/** The screens of the current group, under the top bar; nothing where there is one, or on a page of its own. */
export function SubNav() {
  const route = useUi((s) => s.route);
  const counts = useNavCounts();
  const offered = useOffered();
  const at = NAV_OF[route];
  const group = at === route ? GROUP_OF[at] : undefined;
  const routes = group?.routes.filter(offered) ?? [];
  if (!group || routes.length < 2) return null;
  return (
    <nav className="dz-subnav" aria-label={`${group.title}: screens`}>
      {routes.map((r) => (
        <NavLink
          key={r}
          id={`dz-subnav-count-${r}`}
          route={r}
          title={NAV_TITLES[r]}
          current={r === route ? "page" : undefined}
          count={r === "live" ? counts.live : undefined}
        />
      ))}
    </nav>
  );
}

/**
 * The screens in one menu, for narrow windows (below 760 px, where the rows
 * above hide): the button names the current screen, the menu lists all of
 * them by group with their counts and keys.
 */
export function ScreenMenu() {
  const route = useUi((s) => s.route);
  const context = useUi((s) => s.context);
  const live = useUi((s) => s.live);
  const navigate = useUi((s) => s.navigate);
  const counts = useNavCounts();
  const offered = useOffered();
  const current = NAV_OF[route];
  const count = current ? counts[current] : undefined;
  const title = ROUTE_TITLES[current ?? route];
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="dz-screenmenu"
          aria-label={`Screens: ${title}${count ? `, ${count.describe}` : ""}`}
        >
          <span className="dz-topmenu-name">{title}</span>
          {count && <CountMark count={count} />}
          <span aria-hidden="true">▾</span>
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="dz-blade dz-menu" align="start" sideOffset={6}>
          <DropdownMenu.RadioGroup
            value={current ?? ""}
            onValueChange={(next) => navigate(navPlace(next as NavRoute, { context, live }))}
          >
            {NAV_GROUPS.map(({ title: name, routes }) => {
              const shown = routes.filter(offered);
              return (
                <DropdownMenu.Group key={name} className="dz-menu-group">
                  {shown.length > 1 && (
                    <DropdownMenu.Label className="dz-menu-label" data-heading="">
                      {name}
                    </DropdownMenu.Label>
                  )}
                  {shown.map((r) => {
                    const c = counts[r];
                    return (
                      <DropdownMenu.RadioItem
                        key={r}
                        value={r}
                        className="dz-menu-item"
                        aria-keyshortcuts={keyOf(r)}
                      >
                        <span className="dz-menu-check" aria-hidden="true">
                          <DropdownMenu.ItemIndicator>●</DropdownMenu.ItemIndicator>
                        </span>
                        {shown.length > 1 ? NAV_TITLES[r] : name}
                        {c && (
                          <>
                            <CountMark count={c} />
                            <span className="sr-only">, {c.describe}</span>
                          </>
                        )}
                        <span className="dz-menu-key" aria-hidden="true">
                          {keyOf(r)}
                        </span>
                      </DropdownMenu.RadioItem>
                    );
                  })}
                </DropdownMenu.Group>
              );
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
