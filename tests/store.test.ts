import { describe, expect, it } from "vitest";
import type { ProcessedDraft } from "../src/app/processDrafts";
import { QuoteStore } from "../src/store/quoteStore";

const processed = (id: string): ProcessedDraft =>
  ({
    draft: {
      draft_id: id, rfq_id: "R1", customer_id: "C1", created_at: "2026-10-12T08:00:00-05:00", prepared_by: "S01",
      proposed_discount_pct: 18, lines: [{ line: 1, part_number: "A", description: "", quantity: 1, unit: "EA", extraction_confidence: 1 }],
    },
    priced: { draft_id: id, lines: [], list_total: 100, net_total: 82, effective_discount_pct: 18, flags: [] },
    routing: { tier: "regional_manager", primary_approver_id: "U01", approver_id: "U01", flags: [] },
    stockAttempts: 1,
    result: {
      draft_id: id, status: "approver_required", net_total: 82, effective_discount_pct: 18, approver_id: "U01",
      specialist_review_flags: [], duplicate_of: null,
    },
  }) as ProcessedDraft;

describe("QuoteStore", () => {
  it("saves a quote as pending_specialist with a 'created' audit row, and never overwrites on re-run", () => {
    const s = new QuoteStore(":memory:");
    expect(s.saveProcessed([processed("D1")])).toEqual({ inserted: ["D1"], skipped: [] });
    s.transition("D1", "pending_specialist", "pending_approver", "S01", "specialist_approve");
    expect(s.saveProcessed([processed("D1")])).toEqual({ inserted: [], skipped: ["D1"] });
    expect(s.get("D1")!.status).toBe("pending_approver");
    expect(s.audit("D1").map((a) => a.action)).toEqual(["created", "specialist_approve"]);
  });

  it("lets only one of two concurrent approvals win (conditional update)", () => {
    const s = new QuoteStore(":memory:");
    s.saveProcessed([processed("D1")]);
    const a = s.transition("D1", "pending_specialist", "pending_approver", "S01", "specialist_approve");
    const b = s.transition("D1", "pending_specialist", "pending_approver", "S02", "specialist_approve");
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(false);
    expect(s.audit("D1").filter((r) => r.action === "specialist_approve")).toHaveLength(1);
  });

  it("keeps the audit log append-only", () => {
    const s = new QuoteStore(":memory:");
    s.saveProcessed([processed("D1")]);
    expect(() => s.db.prepare("UPDATE audit_log SET actor_id = 'x'").run()).toThrow(/append-only/);
    expect(() => s.db.prepare("DELETE FROM audit_log").run()).toThrow(/append-only/);
  });
});
