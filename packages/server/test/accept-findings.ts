import { securityFindings } from "@ezzo-low/catalog";
import type { Graph } from "@ezzo-low/graph";

/**
 * The starter's routes have no authorizer, so a stack made from it cannot be published until each finding is accepted
 * on purpose. Tests about publishing, roles and previews are not about security, so they accept the findings the way a
 * person would: by saving waivers. Security tests keep the findings.
 */
export async function acceptFindings(
  request: (path: string, method: string, body?: unknown) => Promise<Response> | Response,
  id: string,
): Promise<void> {
  const saved = (await (await request(`/api/stacks/${id}`, "GET")).json()) as {
    graph: Graph;
    code: string;
    userFiles: Record<string, string>;
  };
  const waivers = securityFindings(saved.graph, saved.userFiles).map((f) => ({
    target: f.target,
    code: f.code,
    about: f.about,
    category: "other" as const,
    reason: "test fixture",
  }));
  await request(`/api/stacks/${id}`, "PUT", {
    ...saved,
    graph: { ...saved.graph, security: { waivers } },
  });
}
