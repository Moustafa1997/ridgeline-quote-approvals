import type { ReviewFlag } from "./types";

export function ageHours(asOf: Date, now: Date): number {
  return (now.getTime() - asOf.getTime()) / 3_600_000;
}

/** Quote-level flag when the reporting export is older than the allowed age. */
export function exportFreshnessFlag(exportedAt: Date, now: Date, maxAgeHours: number): ReviewFlag | null {
  const age = ageHours(exportedAt, now);
  if (age <= maxAgeHours) return null;
  return { line: null, reason: `reporting data is ${Math.floor(age)} h old (limit ${maxAgeHours} h), prices must be confirmed` };
}
