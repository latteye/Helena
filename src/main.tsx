import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applyThemeToDocument, readCachedStartupPrefs } from "./themes";
import "./index.css";

// Synchronously hydrate cached theme before first paint to prevent dark/light startup flash.
const cachedPrefs = readCachedStartupPrefs();
applyThemeToDocument(cachedPrefs?.themeId ?? "helena-dark");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary variant="root">
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
