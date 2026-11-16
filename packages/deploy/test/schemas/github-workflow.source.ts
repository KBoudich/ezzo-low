/**
 * Metadata for the vendored GitHub Actions workflow JSON Schema (`./github-workflow.json`).
 *
 * Downloaded once for offline structural validation in tests:
 * - URL: https://json.schemastore.org/github-workflow.json
 * - Date: 2026-11-17
 */
export const GITHUB_WORKFLOW_SCHEMA_SOURCE = {
  url: "https://json.schemastore.org/github-workflow.json",
  downloadedAt: "2026-11-17",
} as const;
