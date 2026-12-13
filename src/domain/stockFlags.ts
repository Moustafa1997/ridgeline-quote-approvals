import { ageHours } from "./freshness";
import type { DraftLine, ReviewFlag } from "./types";

export const STOCK_UNAVAILABLE_REASON = "stock unavailable after retries";

export interface StockReading {
  warehouses: Record<string, number>;
  as_of: string;
}

/** What the stock check returned, without any I/O detail. */
export type StockSnapshot =
  | { ok: true; items: Map<string, StockReading>; notFound: Set<string> }
  | { ok: false };

/**
 * Pure: turns a stock snapshot into specialist review flags.
 * Never blocks and never guesses: an unavailable API is one quote-level flag.
 */
export function stockFlags(lines: DraftLine[], stock: StockSnapshot, now: Date, maxAgeHours: number): ReviewFlag[] {
  if (!stock.ok) return [{ line: null, reason: STOCK_UNAVAILABLE_REASON }];

  const flags: ReviewFlag[] = [];
  for (const l of lines) {
    const item = stock.items.get(l.part_number);
    if (!item) {
      flags.push({ line: l.line, reason: `part ${l.part_number} not found in stock API` });
      continue;
    }
    const total = Object.values(item.warehouses).reduce((s, n) => s + n, 0);
    if (total <= 0) {
      flags.push({ line: l.line, reason: "out of stock in all warehouses" });
    }
    const age = ageHours(new Date(item.as_of), now);
    if (age > maxAgeHours) {
      flags.push({ line: l.line, reason: `stock reading is ${Math.floor(age)} h old (limit ${maxAgeHours} h)` });
    }
  }
  return flags;
}
