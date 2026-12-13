import { createRoot } from "react-dom/client";
import { App } from "./App";
import { LocalLoopbackBackend, WorkspaceBackendProvider } from "./workspaceBackend";
import "@xyflow/react/dist/style.css";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <WorkspaceBackendProvider backend={LocalLoopbackBackend}>
    <App />
  </WorkspaceBackendProvider>,
);
