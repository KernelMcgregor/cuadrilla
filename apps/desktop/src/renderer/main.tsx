import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { startAppearance } from "./design/appearance";
import "./design/tokens.css";
import "./design/controls.css";
import "./styles.css";

// The window's buttons sit in the top bar on macOS (main/index.ts): the bar leaves them room.
if (navigator.userAgent.includes("Mac OS X")) document.documentElement.dataset.platform = "mac";

void startAppearance().then(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
