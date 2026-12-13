import { dateInZone } from "../config/clock";
import type { ApprovalRules } from "../config/rules";
import type { ReportingDb } from "../data/reportingDb";
import { findDuplicateOf, linesKey, type PriorDraft } from "../domain/duplicates";
import { exportFreshnessFlag } from "../domain/freshness";
import { priceDraft, type PricedQuote } from "../domain/pricing";
import { confidenceFlags, routeQuote, sortFlags, type RoutingDecision } from "../domain/routing";
import { stockFlags, type StockSnapshot } from "../domain/stockFlags";
import type { DraftQuote, ReviewFlag } from "../domain/types";

export type RoutingStatus = "specialist_only" | "approver_required" | "duplicate";

/** One row of outputs/routing_results.json (Deliverable 1). Key order matters for the file. */
export interface RoutingResult {
  draft_id: string;
  status: RoutingStatus;
  net_total: number;
  effective_discount_pct: number;
  approver_id: string | null;
  specialist_review_flags: ReviewFlag[];
  duplicate_of: string | null;
}

/** Everything the store needs later (Phase 4), plus the deliverable row. */
export interface ProcessedDraft {
  draft: DraftQuote;
  priced: PricedQuote;
  routing: RoutingDecision | null;
  stockAttempts: number;
  result: RoutingResult;
}

export interface ProcessDeps {
  rules: ApprovalRules;
  db: ReportingDb;
  now: Date;
  /** Stock lookup for one draft's parts. Must not throw (the client returns ok:false instead). */
  getStock: (parts: string[]) => Promise<StockSnapshot & { attempts?: number }>;
  /** Originals already known (e.g. from the database), for duplicate checks across runs. */
  knownOriginals?: PriorDraft[];
}

/** Processes drafts in input order. Duplicates get no stock call and no approver. */
export async function processDrafts(drafts: DraftQuote[], deps: ProcessDeps): Promise<ProcessedDraft[]> {
  const { rules, db, now } = deps;
  const today = dateInZone(now, rules.timezone);
  const exportFlag = exportFreshnessFlag(db.exportedAt, now, rules.review.max_export_age_hours);
  const originals: PriorDraft[] = [...(deps.knownOriginals ?? [])];
  const out: ProcessedDraft[] = [];

  for (const draft of drafts) {
    const priced = priceDraft(draft, db, today);
    const duplicateOf = findDuplicateOf(draft, originals, rules.duplicates.window_hours);

    if (duplicateOf) {
      out.push({
        draft,
        priced,
        routing: null,
        stockAttempts: 0,
        result: {
          draft_id: draft.draft_id,
          status: "duplicate",
          net_total: priced.net_total,
          effective_discount_pct: priced.effective_discount_pct,
          approver_id: null,
          specialist_review_flags: [],
          duplicate_of: duplicateOf,
        },
      });
      continue;
    }
    originals.push({ draft_id: draft.draft_id, rfq_id: draft.rfq_id, created_at: draft.created_at, lines_key: linesKey(draft) });

    const stock = await deps.getStock(draft.lines.map((l) => l.part_number));
    const region = db.customers.get(draft.customer_id)?.region ?? null;
    const routing = routeQuote(
      { effectivePct: priced.effective_discount_pct, netTotal: priced.net_total, region },
      db.approvers,
      rules,
      today,
    );

    const flags = sortFlags([
      ...confidenceFlags(draft.lines, rules.review.min_extraction_confidence),
      ...priced.flags,
      ...stockFlags(draft.lines, stock, now, rules.review.max_stock_age_hours),
      ...(exportFlag ? [exportFlag] : []),
      ...routing.flags,
    ]);

    out.push({
      draft,
      priced,
      routing,
      stockAttempts: stock.attempts ?? 0,
      result: {
        draft_id: draft.draft_id,
        status: routing.tier === "specialist" ? "specialist_only" : "approver_required",
        net_total: priced.net_total,
        effective_discount_pct: priced.effective_discount_pct,
        approver_id: routing.approver_id,
        specialist_review_flags: flags,
        duplicate_of: null,
      },
    });
  }
  return out;
}
