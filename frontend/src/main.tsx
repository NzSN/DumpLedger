import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { initTheme } from "./shared/theme";
// Gentelella's compiled design system first, then the DumpLedger app layer and
// the responsive overrides. Feature-local stylesheets (features/*.css) are
// emitted before these by the module graph, so app.css can bridge legacy
// classes without fighting them.
import "./styles/gentelella.css";
import "./styles/app.css";
import "./styles/responsive.css";

// Resolve light/dark before React paints anything (no inline script: the
// production CSP allows same-origin modules only).
initTheme();

const rootElement = document.getElementById("root");
if (rootElement === null) {
  throw new Error("DumpLedger web: missing #root element");
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
