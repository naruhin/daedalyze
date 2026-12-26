import { useAutoImport, useRpc, useWorkspaceChanges } from "./api.ts";
import { ErrorView, Loading } from "./components.tsx";
import { FixDialog } from "./shell/FixDialog.tsx";
import { useFocusOnMove } from "./shell/focus.ts";
import { HandOffDialog } from "./shell/HandOffDialog.tsx";
import { HelpDialog } from "./shell/Help.tsx";
import { useHostMessages } from "./shell/host.ts";
import { useShellKeys, useStartRoute } from "./shell/keys.ts";
import { SubNav } from "./shell/Nav.tsx";
import { NewDialog } from "./shell/NewDialog.tsx";
import { useNotices } from "./shell/notices.ts";
import { CommandPalette } from "./shell/Palette.tsx";
import { SCREENS } from "./shell/routes.tsx";
import { SessionNameDialog } from "./shell/SessionName.tsx";
import { TopBar } from "./shell/TopBar.tsx";
import { TransferDialog } from "./shell/TransferDialog.tsx";
import { ROUTE_TITLES, useUi } from "./store.ts";

/**
 * The app shell of the Loadout: the top bar with the red line, the screen of
 * the current route, and the command palette. Screens that want rails wrap
 * themselves in `<Frame>` (shell/Frame.tsx).
 */
export function App() {
  useWorkspaceChanges();
  useAutoImport();
  useShellKeys();
  useStartRoute();
  useFocusOnMove();
  useNotices();
  useHostMessages();
  const init = useRpc("initialize");
  const route = useUi((s) => s.route);
  if (init.isPending) return <Loading what="harness" />;
  if (init.isError) return <ErrorView error={init.error} retry={() => void init.refetch()} />;
  const Screen = SCREENS[route];
  return (
    <div className="dz-app">
      <TopBar />
      <SubNav />
      <main id="dz-main" className="dz-main" aria-label={ROUTE_TITLES[route]}>
        <Screen />
      </main>
      <CommandPalette />
      <FixDialog />
      <NewDialog />
      <TransferDialog />
      <HandOffDialog />
      <SessionNameDialog />
      <HelpDialog />
    </div>
  );
}
