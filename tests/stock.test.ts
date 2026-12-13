import { describe, expect, it } from "vitest";
import { STOCK_UNAVAILABLE_REASON, stockFlags, type StockReading } from "../src/domain/stockFlags";
import { backoffDelay, fetchStock, type StockClientOptions } from "../src/services/stockClient";
import type { DraftLine } from "../src/domain/types";

const NOW = new Date("2026-10-12T09:30:00-05:00");
const line = (n: number, part: string): DraftLine => ({
  line: n,
  part_number: part,
  description: "",
  quantity: 1,
  unit: "EA",
  extraction_confidence: 0.97,
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function opts(responses: (() => Response | Promise<Response>)[], sleeps: number[] = []): StockClientOptions & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    baseUrl: "http://stock.test",
    timeoutMs: 2000,
    maxAttempts: 4,
    backoffBaseMs: 500,
    backoffMaxMs: 4000,
    maxPartsPerCall: 50,
    sleep: async (ms) => void sleeps.push(ms),
    fetchImpl: (async (url: string) => {
      calls.push(url);
      const next = responses.shift();
      if (!next) throw new Error("unexpected call");
      return next();
    }) as unknown as typeof fetch,
  };
}

const okBody = {
  items: [{ part_number: "A", warehouses: { DAL: 1 }, as_of: "2026-10-12T08:00:00-05:00" }],
  not_found: ["B"],
};

describe("fetchStock", () => {
  it("makes one batch call for all parts of a draft (deduplicated)", async () => {
    const o = opts([() => json(200, okBody)]);
    const r = await fetchStock(["A", "B", "A"], o);
    expect(o.calls).toEqual(["http://stock.test/v1/stock?part_numbers=A,B"]);
    expect(r.ok && r.attempts).toBe(1);
  });

  it("retries a 503 with backoff, honouring retry_after_seconds", async () => {
    const sleeps: number[] = [];
    const busy = () => json(503, { error: "service_unavailable", retry_after_seconds: 2 });
    const r = await fetchStock(["A"], opts([busy, () => json(500, {}), () => json(200, okBody)], sleeps));
    expect(r.ok).toBe(true);
    expect(r.attempts).toBe(3);
    expect(sleeps).toEqual([2000, 1000]); // max(500, 2000), then 1000
  });

  it("gives up after 4 attempts without throwing", async () => {
    const sleeps: number[] = [];
    const down = () => Promise.reject(new TypeError("fetch failed"));
    const r = await fetchStock(["A"], opts([down, down, down, down], sleeps));
    expect(r).toMatchObject({ ok: false, attempts: 4, error: "fetch failed" });
    expect(sleeps).toEqual([500, 1000, 2000]); // no sleep after the last attempt
  });

  it("treats a timeout as retryable", async () => {
    const timeout = () => Promise.reject(Object.assign(new Error("t"), { name: "TimeoutError" }));
    const r = await fetchStock(["A"], opts([timeout, () => json(200, okBody)]));
    expect(r.ok).toBe(true);
    expect(r.attempts).toBe(2);
  });

  it("does not retry a 400", async () => {
    const r = await fetchStock(["A"], opts([() => json(400, { error: "bad" })]));
    expect(r).toMatchObject({ ok: false, attempts: 1 });
  });

  it("caps the backoff", () => {
    expect(backoffDelay(10, 500, 4000)).toBe(4000);
    expect(backoffDelay(1, 500, 4000, 60_000)).toBe(4000);
  });
});

describe("stockFlags", () => {
  const items = new Map<string, StockReading>([
    ["OK", { warehouses: { DAL: 5, PHX: 0 }, as_of: "2026-10-12T08:00:00-05:00" }],
    ["ZERO", { warehouses: { DAL: 0, PHX: 0 }, as_of: "2026-10-12T08:00:00-05:00" }],
    ["OLD", { warehouses: { DAL: 5 }, as_of: "2026-10-10T08:00:00-05:00" }],
    ["EDGE", { warehouses: { DAL: 5 }, as_of: "2026-10-11T09:30:00-05:00" }], // exactly 24 h
  ]);
  const snap = { ok: true as const, items, notFound: new Set(["GONE"]) };

  it("flags not found, out of stock everywhere, and stale readings", () => {
    const flags = stockFlags([line(1, "OK"), line(2, "ZERO"), line(3, "OLD"), line(4, "GONE"), line(5, "EDGE")], snap, NOW, 24);
    expect(flags).toEqual([
      { line: 2, reason: "out of stock in all warehouses" },
      { line: 3, reason: "stock reading is 49 h old (limit 24 h)" },
      { line: 4, reason: "part GONE not found in stock API" },
    ]);
  });

  it("marks the quote, not blocks it, when the API is unavailable", () => {
    expect(stockFlags([line(1, "OK")], { ok: false }, NOW, 24)).toEqual([{ line: null, reason: STOCK_UNAVAILABLE_REASON }]);
  });
});
