import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";

import "../i18n";
import "../styles/global.css";
import { App } from "./App";
import { StartupErrorBoundary } from "./StartupErrorBoundary";

const DevAgentation = import.meta.env.DEV
  ? lazy(() => import("../dev/DevAgentation"))
  : null;

export function mountApp(
  container: HTMLElement | null = document.getElementById("root"),
) {
  if (!container) {
    throw new Error("Root container #root not found.");
  }

  createRoot(container).render(
    <StrictMode>
      <StartupErrorBoundary>
        <App />
        {DevAgentation ? (
          <Suspense fallback={null}>
            <DevAgentation />
          </Suspense>
        ) : null}
      </StartupErrorBoundary>
    </StrictMode>,
  );
}
