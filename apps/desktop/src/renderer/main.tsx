import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { startAppearance } from "./design/appearance";
import "./design/tokens.css";
import "./design/controls.css";
import "./design/motion.css";
import { markWindow } from "./layout/platform";
import "./styles.css";

markWindow();

void startAppearance().then(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
