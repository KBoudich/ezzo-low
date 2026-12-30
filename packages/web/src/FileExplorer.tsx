import type { Files } from "@ezzo-low/graph";
import { INFRA_FILE } from "@ezzo-low/sync";
import { useEffect, useMemo, useState } from "react";
import { CodeEditor } from "./CodeEditor";

/**
 * Inspect and edit any generated or overridden file in the stack (`package.json`,
 * Cloudflare Workers, AWS Lambda handlers, `Dockerfile`, etc.) without leaving Ezzo Low.
 */
export function FileExplorer({
  files,
  userFiles,
  onSaveFile,
  onRevertFile,
}: {
  files: Files;
  userFiles: Files;
  onSaveFile: (path: string, content: string) => Promise<void>;
  onRevertFile: (path: string) => Promise<void>;
}) {
  const paths = useMemo(() => Object.keys(files).sort(), [files]);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string>(() =>
    paths.includes("package.json") ? "package.json" : (paths[0] ?? ""),
  );
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const visiblePaths = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? paths.filter((p) => p.toLowerCase().includes(q)) : paths;
  }, [paths, filter]);

  const activePath = paths.includes(selected) ? selected : (visiblePaths[0] ?? paths[0] ?? "");
  const serverContent = activePath ? (files[activePath] ?? "") : "";
  const isOverridden = activePath ? activePath in userFiles : false;
  const isInfra = activePath === INFRA_FILE;
  const dirty = !isInfra && draft !== serverContent;

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset draft whenever selected file changes even if content matches
  useEffect(() => {
    setDraft(serverContent);
  }, [activePath, serverContent]);

  return (
    <div className="file-explorer">
      <div className="file-explorer-head">
        <input
          id="file-explorer-search"
          name="fileSearch"
          type="search"
          aria-label="Filter project files"
          placeholder={`Filter ${paths.length} project files…`}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <div className="file-explorer-list" role="listbox" aria-label="Project files">
        {visiblePaths.map((p) => (
          <button
            key={p}
            type="button"
            role="option"
            aria-selected={p === activePath}
            className={p === activePath ? "file-row active" : "file-row"}
            onClick={() => setSelected(p)}
            title={p}
          >
            <span className="file-row-name">{p}</span>
            {p in userFiles && <span className="file-row-badge">edited</span>}
          </button>
        ))}
        {visiblePaths.length === 0 && (
          <div className="sub" style={{ padding: "8px 10px" }}>
            No files match &ldquo;{filter}&rdquo;.
          </div>
        )}
      </div>
      {activePath && (
        <div className="file-explorer-editor">
          <div className="file-explorer-bar">
            <span className="file-explorer-path" title={activePath}>
              {activePath}
            </span>
            <span className="file-explorer-actions">
              {isInfra ? (
                <span className="sub">Edit in bottom pane</span>
              ) : (
                <>
                  {isOverridden && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={async () => {
                        setSaving(true);
                        try {
                          await onRevertFile(activePath);
                        } finally {
                          setSaving(false);
                        }
                      }}
                    >
                      Revert
                    </button>
                  )}
                  <button
                    type="button"
                    className="primary"
                    disabled={!dirty || saving}
                    onClick={async () => {
                      setSaving(true);
                      try {
                        await onSaveFile(activePath, draft);
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    {saving ? "Saving…" : dirty ? "Save file" : "Saved"}
                  </button>
                </>
              )}
            </span>
          </div>
          <div className="file-explorer-code">
            <CodeEditor
              value={isInfra ? serverContent : draft}
              path={activePath}
              readOnly={isInfra}
              onChange={isInfra ? () => {} : setDraft}
            />
          </div>
        </div>
      )}
    </div>
  );
}
