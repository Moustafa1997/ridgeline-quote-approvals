import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { processDrafts, type ProcessDeps } from "../src/app/processDrafts";
import { DEFAULT_PROCESSING_TIME } from "../src/config/clock";
import { loadRules } from "../src/config/rules";
import { loadDrafts } from "../src/data/drafts";
import { loadReportingDb } from "../src/data/reportingDb";
import { linesKey } from "../src/domain/duplicates";
import { exportFreshnessFlag } from "../src/domain/freshness";
import type { StockReading } from "../src/domain/stockFlags";

/** End-to-end on the real sample data; stock comes from the mock's fixture file (read-only), no network. */
const rules = loadRules();
const db = loadReportingDb();
const drafts = loadDrafts();
const now = new Date(DEFAULT_PROCESSING_TIME);
const fixture = JSON.parse(readFileSync("data/stock_fixture.json", "utf8")) as Record<string, StockReading>;

const fixtureStock: ProcessDeps["getStock"] = async (parts) => ({
  ok: true,
  items: new Map(parts.filter((p) => fixture[p]).map((p) => [p, fixture[p]])),
  notFound: new Set(parts.filter((p) => !fixture[p])),
  attempts: 1,
});

const run = (over: Partial<ProcessDeps> = {}) =>
  processDrafts(drafts, { rules, db, now, getStock: fixtureStock, ...over }).then((r) => r.map((p) => p.result));

describe("sample drafts end to end", () => {
  it("routes all 10 drafts as expected, in input order", async () => {
    const results = await run();
    expect(results.map((r) => [r.draft_id, r.status, r.net_total, r.effective_discount_pct, r.approver_id, r.duplicate_of])).toEqual([
      ["DQ-24101", "specialist_only", 435.23, 8, null, null],
      ["DQ-24102", "approver_required", 132.46, 18, "U01", null],
      ["DQ-24103", "approver_required", 728.8, 26.22, "U05", null],
      ["DQ-24104", "approver_required", 2191, 30, "U05", null],
      ["DQ-24105", "specialist_only", 471.2, 5, null, null],
      ["DQ-24106", "approver_required", 47652, 5, "U04", null],
      ["DQ-24107", "approver_required", 456.54, 15.38, "U01", null],
      ["DQ-24108", "specialist_only", 1517.4, 10, null, null],
      ["DQ-24109", "approver_required", 1409.86, 18.36, "U04", null],
      ["DQ-24110", "duplicate", 132.46, 18, null, "DQ-24102"],
    ]);
  });

  it("produces the expected specialist review flags", async () => {
    const flags = Object.fromEntries((await run()).map((r) => [r.draft_id, r.specialist_review_flags]));
    expect(flags["DQ-24103"]).toEqual([{ line: 3, reason: "part RL120374 not found in stock API" }]);
    expect(flags["DQ-24104"]).toEqual([{ line: 1, reason: "stock reading is 49 h old (limit 24 h)" }]);
    expect(flags["DQ-24105"]).toEqual([{ line: 3, reason: "extraction confidence 0.62" }]);
    expect(flags["DQ-24107"]).toEqual([{ line: 1, reason: "contract price expired 2025-12-31, list price used" }]);
    expect(flags["DQ-24108"]).toEqual([{ line: 1, reason: "out of stock in all warehouses" }]);
    expect(flags["DQ-24109"]).toEqual([
      { line: 3, reason: "extraction confidence 0.79" },
      { line: 6, reason: "stock reading is 49 h old (limit 24 h)" },
    ]);
    for (const id of ["DQ-24101", "DQ-24102", "DQ-24106", "DQ-24110"]) expect(flags[id]).toEqual([]);
  });

  it("matches the Deliverable 1 shape exactly", async () => {
    for (const r of await run()) {
      expect(Object.keys(r)).toEqual([
        "draft_id", "status", "net_total", "effective_discount_pct", "approver_id", "specialist_review_flags", "duplicate_of",
      ]);
      expect(Number.isInteger(Math.round(r.net_total * 100))).toBe(true);
    }
  });

  it("stock API down: every quote is still routed, flagged, never blocked; duplicates make no stock call", async () => {
    const calls: string[][] = [];
    const results = await run({ getStock: async (parts) => (calls.push(parts), { ok: false, attempts: 4 }) });
    expect(calls).toHaveLength(9); // not for the duplicate
    expect(results.find((r) => r.draft_id === "DQ-24106")).toMatchObject({ status: "approver_required", approver_id: "U04" });
    for (const r of results.filter((r) => r.status !== "duplicate")) {
      expect(r.specialist_review_flags.at(-1)).toEqual({ line: null, reason: "stock unavailable after retries" });
    }
  });

  it("stale reporting export: every quote gets a whole-quote flag", async () => {
    const later = new Date("2026-10-12T15:00:00-05:00"); // export is 37 h old
    expect(exportFreshnessFlag(db.exportedAt, now, 36)).toBeNull();
    const results = await run({ now: later });
    expect(results[0].specialist_review_flags).toEqual([
      { line: null, reason: "reporting data is 37 h old (limit 36 h), prices must be confirmed" },
    ]);
  });

  it("thresholds come from config: raising the specialist limit to 20% changes routing without code", async () => {
    const relaxed = { ...rules, approval: { ...rules.approval, specialist_max_discount_pct: 20 } };
    const r = await run({ rules: relaxed });
    expect(r.find((x) => x.draft_id === "DQ-24102")).toMatchObject({ status: "specialist_only", approver_id: null });
  });

  it("detects a duplicate of an original stored in an earlier run", async () => {
    const [d102, d110] = [drafts[1], drafts[9]];
    const results = await processDrafts([d110], {
      rules, db, now, getStock: fixtureStock,
      knownOriginals: [{ draft_id: d102.draft_id, rfq_id: d102.rfq_id, created_at: d102.created_at, lines_key: linesKey(d102) }],
    });
    expect(results[0].result.duplicate_of).toBe("DQ-24102");
  });
});
