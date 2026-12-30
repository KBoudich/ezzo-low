import { ErrorBoundary } from "@ezzo-low/web/ErrorBoundary";
import { createRoot } from "react-dom/client";
import { CloudApp } from "./CloudApp";
import "@xyflow/react/dist/style.css";
import "@ezzo-low/web/styles.css";

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary label="Ezzo Cloud">
    <CloudApp />
  </ErrorBoundary>,
);
