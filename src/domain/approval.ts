import type { Approver } from "./types";

export type QuoteStatus = "pending_specialist" | "pending_approver" | "approved" | "rejected" | "duplicate";
export type Action = "approve" | "reject";

export interface QuoteState {
  status: QuoteStatus;
  routing_status: "specialist_only" | "approver_required" | "duplicate";
  approver_id: string | null;
  duplicate_of: string | null;
}

export type Decision =
  | { ok: true; from: QuoteStatus; to: QuoteStatus; step: "specialist" | "approver" }
  | { ok: false; code: 403 | 409; message: string };

/** Initial status after processing. Every non-duplicate quote starts with the specialist. */
export function initialStatus(routingStatus: QuoteState["routing_status"]): QuoteStatus {
  return routingStatus === "duplicate" ? "duplicate" : "pending_specialist";
}

/**
 * Pure: may this user take this action on this quote now, and what is the next status?
 * Step 1: any quote specialist. Step 2 (only if approver_required): only the routed approver.
 */
export function decide(q: QuoteState, user: Approver, action: Action, specialistRole: string): Decision {
  if (q.status === "duplicate") {
    return { ok: false, code: 409, message: `duplicate of ${q.duplicate_of}; no approval request` };
  }
  if (q.status === "approved" || q.status === "rejected") {
    return { ok: false, code: 409, message: `quote is already ${q.status}` };
  }

  if (q.status === "pending_specialist") {
    if (user.role !== specialistRole) {
      return { ok: false, code: 403, message: "waiting for quote specialist review" };
    }
    if (action === "reject") return { ok: true, from: q.status, to: "rejected", step: "specialist" };
    const to = q.routing_status === "approver_required" ? "pending_approver" : "approved";
    return { ok: true, from: q.status, to, step: "specialist" };
  }

  // pending_approver
  if (!q.approver_id) {
    return { ok: false, code: 409, message: "no approver routed; route manually" };
  }
  if (user.approver_id !== q.approver_id) {
    return { ok: false, code: 403, message: `only ${q.approver_id} can ${action} this quote now` };
  }
  return { ok: true, from: q.status, to: action === "approve" ? "approved" : "rejected", step: "approver" };
}
