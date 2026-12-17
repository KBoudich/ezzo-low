/**
 * Build-time stub for `@ezzo-low/preview/webcontainer` and `@webcontainer/api` in `ee/cloud-app`.
 *
 * Ezzo Cloud (ELv2 commercial SaaS) uses `RemoteSandboxRuntime` (Cloudflare Containers) for
 * Node/SSR previews and MUST NOT bundle or invoke StackBlitz WebContainers.
 */
export class WebContainerRuntime {
  constructor() {
    throw new Error(
      "WebContainer is disabled in Ezzo Cloud builds. Configure RemoteSandboxRuntime via WorkspaceBackend.",
    );
  }
}

export const WebContainer = {
  boot(): never {
    throw new Error("WebContainer is disabled in Ezzo Cloud builds.");
  },
};
