import type { Files } from "@ezzo-low/graph";
import type { Template } from "@ezzo-low/templates";

/** A plan the person has not confirmed yet: what they first asked for, and the plan the assistant wrote. */
export type PendingPlan = { request: string; plan: string };

/** A blank site still has the starter's page: the plan step is for the first page only. */
export function isBlankSite(files: Files, template: Template): boolean {
  const entry = template.ai.context.at(-1);
  return entry !== undefined && files[entry] === template.files[entry];
}

/** What is sent to build a confirmed plan. */
export const buildRequest = (p: PendingPlan): string =>
  `Build this page now.\n\nWhat I asked for: ${p.request}\n\nThe plan to follow:\n${p.plan}`;

/** What is sent to change a plan: the person's reply is a change to it, not a new page. */
export const changeRequest = (p: PendingPlan, change: string): string =>
  `What I asked for: ${p.request}\n\nYour plan so far:\n${p.plan}\n\nChange the plan like this: ${change}`;

/** Ideas for a first request, shown on a blank site. They fill the box and are never sent by themselves. */
export const STARTERS: { label: string; text: string }[] = [
  {
    label: "A list with a form",
    text: "A page that lists items from my API, with a form to add one and a button to delete one.",
  },
  {
    label: "A landing page",
    text: "A landing page with a hero, three feature cards and a sign-up call to action.",
  },
  {
    label: "A dashboard",
    text: "A dashboard that shows the numbers my API returns in cards, with a table of the latest rows.",
  },
];

type Said = {
  role: string;
  parts: { type: string; text?: string }[];
  metadata?: { focus?: string; plan?: string; error?: boolean };
};
const textOf = (m: Said) =>
  m.parts.flatMap((p) => (p.type === "text" && p.text ? [p.text] : [])).join("\n");

/**
 * The plan still waiting for the person, read from the saved conversation so a reload keeps it: the last message
 * about this site is a plan, or it is the error of a build that failed right after one.
 */
export function pendingPlanOf(messages: Said[], focus: string): PendingPlan | undefined {
  const mine = messages.filter((m) => m.metadata?.focus === focus);
  const last = mine.at(-1);
  if (!last) return undefined;
  const plan = (m: Said | undefined): PendingPlan | undefined =>
    m?.role === "assistant" && m.metadata?.plan
      ? { request: m.metadata.plan, plan: textOf(m) }
      : undefined;
  if (plan(last)) return plan(last);
  const built = mine.at(-2);
  if (last.metadata?.error && built?.role === "user" && textOf(built) === "Build this plan.")
    return plan(mine.at(-3));
  return undefined;
}
