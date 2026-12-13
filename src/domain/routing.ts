import type { ApprovalRules } from "../config/rules";
import type { Approver, DraftLine, ReviewFlag } from "./types";

export type Tier = "specialist" | "regional_manager" | "vp";

/**
 * Policy tier from the effective discount (already rounded to 2 decimals) and net total.
 * "15% or less AND under $25,000" = specialist; "over 25%" = VP; anything else = regional manager.
 */
export function approvalTier(effectivePct: number, netTotal: number, a: ApprovalRules["approval"]): Tier {
  if (effectivePct > a.regional_manager_max_discount_pct) return "vp";
  if (effectivePct > a.specialist_max_discount_pct || netTotal >= a.net_total_threshold_usd) return "regional_manager";
  return "specialist";
}

export function isOutOfOffice(a: Approver, today: string): boolean {
  if (!a.out_of_office_from) return false;
  const to = a.out_of_office_to ?? a.out_of_office_from;
  return a.out_of_office_from <= today && today <= to;
}

/** Follows backup_approver_id while the approver is out of office. Guards against cycles. */
export function resolveAvailable(
  approverId: string,
  approvers: Map<string, Approver>,
  today: string,
): { approver: Approver | null; path: string[] } {
  const path: string[] = [];
  let current = approvers.get(approverId) ?? null;
  while (current) {
    if (path.includes(current.approver_id)) return { approver: null, path };
    path.push(current.approver_id);
    if (!isOutOfOffice(current, today)) return { approver: current, path };
    current = current.backup_approver_id ? approvers.get(current.backup_approver_id) ?? null : null;
  }
  return { approver: null, path };
}

export interface RoutingDecision {
  tier: Tier;
  primary_approver_id: string | null; // before out-of-office fallback
  approver_id: string | null; // after fallback; null for specialist tier
  flags: ReviewFlag[];
}

/** Pure: who approves after the specialist, with any backup already applied. */
export function routeQuote(
  input: { effectivePct: number; netTotal: number; region: string | null },
  approvers: Map<string, Approver>,
  rules: ApprovalRules,
  today: string,
): RoutingDecision {
  const tier = approvalTier(input.effectivePct, input.netTotal, rules.approval);
  if (tier === "specialist") return { tier, primary_approver_id: null, approver_id: null, flags: [] };

  const roles = rules.approval.roles;
  const all = [...approvers.values()];
  const primary =
    tier === "vp"
      ? all.find((a) => a.role === roles.vp)
      : all.find((a) => a.role === roles.regional_manager && a.region === input.region);

  if (!primary) {
    const who = tier === "vp" ? "VP of Sales" : `regional manager for region ${input.region ?? "unknown"}`;
    return { tier, primary_approver_id: null, approver_id: null, flags: [{ line: null, reason: `no ${who} found, route manually` }] };
  }

  const { approver } = resolveAvailable(primary.approver_id, approvers, today);
  if (!approver) {
    return {
      tier,
      primary_approver_id: primary.approver_id,
      approver_id: null,
      flags: [{ line: null, reason: `${primary.approver_id} and all backups are out of office, route manually` }],
    };
  }
  return { tier, primary_approver_id: primary.approver_id, approver_id: approver.approver_id, flags: [] };
}

/** Lines the extraction team was not sure about. */
export function confidenceFlags(lines: DraftLine[], minConfidence: number): ReviewFlag[] {
  return lines
    .filter((l) => l.extraction_confidence < minConfidence)
    .map((l) => ({ line: l.line, reason: `extraction confidence ${l.extraction_confidence.toFixed(2)}` }));
}

/** Line flags in line order, then whole-quote flags. Stable within the same line. */
export function sortFlags(flags: ReviewFlag[]): ReviewFlag[] {
  return flags
    .map((f, i) => ({ f, i }))
    .sort((x, y) => (x.f.line ?? Infinity) - (y.f.line ?? Infinity) || x.i - y.i)
    .map((x) => x.f);
}
