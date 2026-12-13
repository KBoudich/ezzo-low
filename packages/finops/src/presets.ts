import type { FinOpsConfig, ScalePreset, UsageProfile } from "@ezzo-low/graph";
import type { BuiltinScale } from "./types";

export const BUILTIN_SCALES: readonly BuiltinScale[] = [
  "idle",
  "mvp",
  "startup",
  "growth",
  "scale",
] as const;

export type ScaleMeta = {
  id: BuiltinScale;
  label: string;
  short: string;
  summary: string;
  profile: UsageProfile;
};

export const SCALE_PROFILES: Readonly<Record<BuiltinScale, ScaleMeta>> = {
  idle: {
    id: "idle",
    label: "Idle / Dev",
    short: "Idle",
    summary: "No live traffic (preview stage or overnight dev baseline)",
    profile: {
      monthlyRequests: 0,
      avgDurationMs: 120,
      avgPayloadKb: 16,
      storageGb: 0.5,
      egressGb: 0,
      activeHoursPerDay: 0,
      peakMultiplier: 1,
    },
  },
  mvp: {
    id: "mvp",
    label: "Hobby / MVP",
    short: "MVP",
    summary: "50k req/mo · 2 GB storage · 5 GB egress",
    profile: {
      monthlyRequests: 50_000,
      avgDurationMs: 150,
      avgPayloadKb: 24,
      storageGb: 2,
      egressGb: 5,
      activeHoursPerDay: 2,
      peakMultiplier: 2,
    },
  },
  startup: {
    id: "startup",
    label: "Startup",
    short: "Startup",
    summary: "1M req/mo · 25 GB storage · 100 GB egress",
    profile: {
      monthlyRequests: 1_000_000,
      avgDurationMs: 150,
      avgPayloadKb: 32,
      storageGb: 25,
      egressGb: 100,
      activeHoursPerDay: 10,
      peakMultiplier: 3,
    },
  },
  growth: {
    id: "growth",
    label: "Growth (10x)",
    short: "10x",
    summary: "10M req/mo · 250 GB storage · 1 TB egress",
    profile: {
      monthlyRequests: 10_000_000,
      avgDurationMs: 150,
      avgPayloadKb: 32,
      storageGb: 250,
      egressGb: 1_000,
      activeHoursPerDay: 20,
      peakMultiplier: 4,
    },
  },
  scale: {
    id: "scale",
    label: "Scale (100x)",
    short: "100x",
    summary: "100M req/mo · 2 TB storage · 10 TB egress",
    profile: {
      monthlyRequests: 100_000_000,
      avgDurationMs: 150,
      avgPayloadKb: 32,
      storageGb: 2_000,
      egressGb: 10_000,
      activeHoursPerDay: 24,
      peakMultiplier: 5,
    },
  },
};

export function resolveProfile(
  finops?: Pick<FinOpsConfig, "preset" | "custom">,
  overridePreset?: ScalePreset,
): { preset: ScalePreset; profile: UsageProfile } {
  const preset = overridePreset ?? finops?.preset ?? "startup";
  if (preset === "custom" && finops?.custom) {
    return { preset: "custom", profile: finops.custom };
  }
  const key: BuiltinScale = preset === "custom" ? "startup" : preset;
  return { preset: key, profile: SCALE_PROFILES[key].profile };
}
