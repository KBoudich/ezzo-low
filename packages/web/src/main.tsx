import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import { LocalLoopbackBackend, WorkspaceBackendProvider } from "./workspaceBackend";
import "@xyflow/react/dist/style.css";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary label="Ezzo Low">
    <WorkspaceBackendProvider backend={LocalLoopbackBackend}>
      <App />
    </WorkspaceBackendProvider>
  </ErrorBoundary>,
);
