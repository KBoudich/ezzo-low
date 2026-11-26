export type DownloadDependencies = {
  createAnchor?: () => Pick<HTMLAnchorElement, "href" | "download" | "click">;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  defer?: (cleanup: () => void) => void;
};

/** Trigger a browser download. Optional dependencies let callers test without a DOM. */
export function downloadBlob(filename: string, blob: Blob, deps: DownloadDependencies = {}): void {
  const anchor = deps.createAnchor?.() ?? document.createElement("a");
  const url = deps.createObjectURL?.(blob) ?? URL.createObjectURL(blob);
  const revoke = () => (deps.revokeObjectURL ?? URL.revokeObjectURL)(url);
  try {
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
  } finally {
    // The browser may consume the URL after the click handler returns.
    if (deps.defer) deps.defer(revoke);
    else setTimeout(revoke, 0);
  }
}

/** Encode text with the supplied MIME type and trigger a browser download. */
export function downloadText(
  filename: string,
  text: string,
  mime: string,
  deps?: DownloadDependencies,
): void {
  downloadBlob(filename, new Blob([text], { type: mime }), deps);
}
