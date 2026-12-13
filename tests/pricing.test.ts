import { describe, expect, it } from "vitest";
import { priceDraft } from "../src/domain/pricing";
import { round2 } from "../src/domain/money";
import type { DraftQuote, PricingData } from "../src/domain/types";

const data: PricingData = {
  products: new Map([
    ["P1", { part_number: "P1", description: "", list_price: 100, status: "active", replaced_by: null }],
    ["P2", { part_number: "P2", description: "", list_price: 50, status: "active", replaced_by: null }],
  ]),
  customers: new Map([["C1", { customer_id: "C1", name: "", region: "West", pricing_tier: "contract" }]]),
  contractPrices: [
    { customer_id: "C1", part_number: "P1", contract_price: 90, valid_from: "2026-01-01", valid_to: "2026-12-31" },
    { customer_id: "C1", part_number: "P2", contract_price: 40, valid_from: "2025-01-01", valid_to: "2025-12-31" },
    { customer_id: "C2", part_number: "P2", contract_price: 10, valid_from: "2026-01-01", valid_to: "2026-12-31" },
  ],
};

const draft = (lines: [string, number][], pct = 0, customer = "C1"): DraftQuote => ({
  draft_id: "D1",
  rfq_id: "R1",
  customer_id: customer,
  created_at: "2026-10-12T08:00:00-05:00",
  prepared_by: "S01",
  proposed_discount_pct: pct,
  lines: lines.map(([part_number, quantity], i) => ({
    line: i + 1,
    part_number,
    description: "",
    quantity,
    unit: "EA",
    extraction_confidence: 0.97,
  })),
});

describe("priceDraft", () => {
  it("uses a valid contract price and counts it in the effective discount", () => {
    const p = priceDraft(draft([["P1", 1]], 10), data, "2026-10-12");
    expect(p.lines[0].price_source).toBe("contract");
    expect(p.net_total).toBe(81); // 90 * 0.9
    expect(p.effective_discount_pct).toBe(19); // 1 - 81/100
  });

  it("falls back to list price and flags an expired contract", () => {
    const p = priceDraft(draft([["P2", 2]]), data, "2026-10-12");
    expect(p.lines[0].price_source).toBe("list");
    expect(p.net_total).toBe(100);
    expect(p.flags).toEqual([{ line: 1, reason: "contract price expired 2025-12-31, list price used" }]);
  });

  it("matches contracts on customer AND part", () => {
    const p = priceDraft(draft([["P2", 1]], 0, "C1"), data, "2026-10-12");
    expect(p.lines[0].unit_price).toBe(50); // C2's 10.00 must not apply
  });

  it("treats valid_from and valid_to as inclusive", () => {
    expect(priceDraft(draft([["P1", 1]]), data, "2026-01-01").lines[0].price_source).toBe("contract");
    expect(priceDraft(draft([["P1", 1]]), data, "2026-12-31").lines[0].price_source).toBe("contract");
  });

  it("flags an unknown part instead of guessing a price", () => {
    const p = priceDraft(draft([["NOPE", 1]]), data, "2026-10-12");
    expect(p.lines[0].price_source).toBe("missing");
    expect(p.flags[0].line).toBe(1);
  });

  it("rounds money half up despite float noise", () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(15.004)).toBe(15);
  });
});
