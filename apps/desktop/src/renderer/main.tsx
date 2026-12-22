import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { startAppearance } from "./design/appearance";
import "./design/tokens.css";
import "./design/controls.css";
import "./styles.css";

void startAppearance().then(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
