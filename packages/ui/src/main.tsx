import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { createQueryClient, TransportContext } from "./api.ts";
import { syncBrowserHistory } from "./history.ts";
import { useQueueState } from "./shell/queueState.ts";
import { applyFocus, useUi } from "./store.ts";
import { initialTheme, storedTheme, toTheme } from "./theme.ts";
import { detectTransport, inEditor, type WebviewMessage } from "./transport.ts";
import "./theme.css";
import "./calm.css";
import "./brand.css";

const transport = detectTransport();

// Before the first render, so the page never shows the other theme.
useUi.getState().setTheme(
  initialTheme({
    host: transport.host,
    query: new URLSearchParams(window.location.search).get("theme"),
    attribute: document.documentElement.dataset.theme,
    stored: storedTheme(),
  }),
);

// Messages of the IDE shell: open a screen at an item (tree view,
// CodeLens, Problems), or follow a change of the theme setting.
window.addEventListener("message", (event: MessageEvent<WebviewMessage>) => {
  const message = event.data;
  const ui = useUi.getState();
  if (message?.type === "theme") {
    const theme = toTheme(message.theme);
    if (theme) ui.setTheme(theme);
    return;
  }
  if (message?.type === "palette") ui.openPalette();
  if (message?.type === "focus") applyFocus(message);
});

// Dismissed rows of the Fix queue are kept in the browser; in an IDE they last for the panel.
useQueueState.getState().setPersist(!inEditor(transport.host));

// In the browser the place lives in the URL hash and the browser history:
// a reload keeps it, a link opens it, the browser Back returns like Alt+←.
if (transport.host === "browser") syncBrowserHistory();

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <TransportContext.Provider value={transport}>
        <QueryClientProvider client={createQueryClient()}>
          <App />
        </QueryClientProvider>
      </TransportContext.Provider>
    </StrictMode>,
  );
}
