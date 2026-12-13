import { describe, expect, it } from "vitest";
import { loadRules } from "../src/config/rules";
import { findDuplicateOf, linesKey } from "../src/domain/duplicates";
import { priceDraft } from "../src/domain/pricing";
import { approvalTier, confidenceFlags, resolveAvailable, routeQuote, sortFlags } from "../src/domain/routing";
import type { Approver, DraftQuote } from "../src/domain/types";

const rules = loadRules();
const TODAY = "2026-10-12";

const ap = (id: string, role: string, region: string, backup: string | null, ooo: [string, string] | null = null): Approver => ({
  approver_id: id,
  name: id,
  role,
  region,
  backup_approver_id: backup,
  out_of_office_from: ooo?.[0] ?? null,
  out_of_office_to: ooo?.[1] ?? null,
});
const approvers = new Map(
  [
    ap("U01", "regional_manager", "West", "U04"),
    ap("U02", "regional_manager", "Central", "U04", ["2026-10-12", "2026-10-16"]),
    ap("U04", "sales_operations_director", "ALL", "U05"),
    ap("U05", "vp_sales", "ALL", null),
  ].map((a) => [a.approver_id, a]),
);

const route = (pct: number, net: number, region = "West") =>
  routeQuote({ effectivePct: pct, netTotal: net, region }, approvers, rules, TODAY);

describe("approval tiers", () => {
  it("specialist only: 15% or less and under $25,000", () => {
    expect(route(8, 435.23)).toMatchObject({ tier: "specialist", approver_id: null });
  });
  it("regional manager for the customer's region: over 15%", () => {
    expect(route(18, 132.46, "West")).toMatchObject({ tier: "regional_manager", approver_id: "U01" });
  });
  it("regional manager: net total $25,000 or more even at a low discount", () => {
    expect(route(5, 30000, "West")).toMatchObject({ tier: "regional_manager", approver_id: "U01" });
  });
  it("VP: over 25%", () => {
    expect(route(30, 2191, "West")).toMatchObject({ tier: "vp", approver_id: "U05" });
  });
});

describe("boundaries", () => {
  const a = rules.approval;
  it.each([
    { pct: 15.0, net: 100, tier: "specialist" },
    { pct: 15.01, net: 100, tier: "regional_manager" },
    { pct: 25.0, net: 100, tier: "regional_manager" },
    { pct: 25.01, net: 100, tier: "vp" },
    { pct: 5, net: 24999.99, tier: "specialist" },
    { pct: 5, net: 25000.0, tier: "regional_manager" },
  ] as const)("discount $pct% and net $net -> $tier", ({ pct, net, tier }) => {
    expect(approvalTier(pct, net, a)).toBe(tier);
  });
});

describe("rounding before comparing", () => {
  it("a raw 15.004% effective discount rounds to 15.00 and stays specialist only", () => {
    const data = {
      products: new Map([["P", { part_number: "P", description: "", list_price: 10000, status: "active", replaced_by: null }]]),
      customers: new Map([["C1", { customer_id: "C1", name: "", region: "West", pricing_tier: "standard" }]]),
      contractPrices: [],
    };
    const p = priceDraft(
      { draft_id: "D", rfq_id: "R", customer_id: "C1", created_at: "2026-10-12T08:00:00-05:00", prepared_by: "S01",
        proposed_discount_pct: 15.004, lines: [{ line: 1, part_number: "P", description: "", quantity: 1, unit: "EA", extraction_confidence: 1 }] },
      data, TODAY,
    );
    expect(p.net_total).toBe(8499.6);
    expect(p.effective_discount_pct).toBe(15);
    expect(approvalTier(p.effective_discount_pct, p.net_total, rules.approval)).toBe("specialist");
  });
});

describe("backup approver", () => {
  it("routes to the backup when the regional manager is out of office", () => {
    expect(route(18, 500, "Central")).toMatchObject({ primary_approver_id: "U02", approver_id: "U04" });
  });
  it("uses the primary again after the out-of-office period", () => {
    const r = routeQuote({ effectivePct: 18, netTotal: 500, region: "Central" }, approvers, rules, "2026-10-17");
    expect(r.approver_id).toBe("U02");
  });
  it("follows a chain of backups and survives cycles", () => {
    const m = new Map([
      ["A", ap("A", "x", "ALL", "B", ["2026-10-01", "2026-10-31"])],
      ["B", ap("B", "x", "ALL", "A", ["2026-10-01", "2026-10-31"])],
    ]);
    expect(resolveAvailable("A", m, TODAY).approver).toBeNull();
  });
  it("flags for manual routing when no regional manager exists", () => {
    const r = route(18, 500, "Mars");
    expect(r.approver_id).toBeNull();
    expect(r.flags[0].reason).toMatch(/no regional manager/);
  });
});

describe("review flags", () => {
  it("flags lines below 0.85 confidence, not at 0.85", () => {
    const lines = [0.84, 0.85, 0.97].map((c, i) => ({
      line: i + 1, part_number: "P", description: "", quantity: 1, unit: "EA", extraction_confidence: c,
    }));
    expect(confidenceFlags(lines, 0.85)).toEqual([{ line: 1, reason: "extraction confidence 0.84" }]);
  });
  it("orders line flags first, whole-quote flags last", () => {
    expect(sortFlags([{ line: null, reason: "q" }, { line: 3, reason: "b" }, { line: 1, reason: "a" }]).map((f) => f.reason))
      .toEqual(["a", "b", "q"]);
  });
});

describe("duplicates", () => {
  const d = (id: string, rfq: string, at: string, parts: [string, number][]): DraftQuote => ({
    draft_id: id, rfq_id: rfq, customer_id: "C1", created_at: at, prepared_by: "S01", proposed_discount_pct: 0,
    lines: parts.map(([p, q], i) => ({ line: i + 1, part_number: p, description: "", quantity: q, unit: "EA", extraction_confidence: 1 })),
  });
  const original = d("D1", "R1", "2026-10-12T08:11:00-05:00", [["A", 3], ["B", 5]]);
  const priors = [{ ...original, lines_key: linesKey(original) }];

  it("same RFQ + same lines (any order) within 24 h is a duplicate", () => {
    expect(findDuplicateOf(d("D2", "R1", "2026-10-12T09:25:00-05:00", [["B", 5], ["A", 3]]), priors, 24)).toBe("D1");
  });
  it("different quantity is not a duplicate", () => {
    expect(findDuplicateOf(d("D2", "R1", "2026-10-12T09:25:00-05:00", [["A", 3], ["B", 6]]), priors, 24)).toBeNull();
  });
  it("different RFQ is not a duplicate", () => {
    expect(findDuplicateOf(d("D2", "R2", "2026-10-12T09:25:00-05:00", [["A", 3], ["B", 5]]), priors, 24)).toBeNull();
  });
  it("more than 24 h later is not a duplicate", () => {
    expect(findDuplicateOf(d("D2", "R1", "2026-10-13T08:12:00-05:00", [["A", 3], ["B", 5]]), priors, 24)).toBeNull();
  });
});
