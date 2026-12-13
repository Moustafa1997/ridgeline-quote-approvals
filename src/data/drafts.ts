import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import type { DraftQuote } from "../domain/types";

export const DEFAULT_DRAFTS_PATH = resolve("data/draft_quotes.json");

const LineSchema = z.object({
  line: z.number().int().positive(),
  part_number: z.string().min(1),
  description: z.string(),
  quantity: z.number().positive(),
  unit: z.string(),
  extraction_confidence: z.number().min(0).max(1),
});

const DraftSchema = z.object({
  draft_id: z.string().min(1),
  rfq_id: z.string().min(1),
  customer_id: z.string().min(1),
  created_at: z.string().refine((s) => !Number.isNaN(Date.parse(s)), "invalid date"),
  prepared_by: z.string(),
  proposed_discount_pct: z.number().min(0).max(100),
  lines: z.array(LineSchema).min(1),
  note: z.string().optional(),
});

/** Reads the extraction team's drafts, in file order. Read-only. */
export function loadDrafts(path = DEFAULT_DRAFTS_PATH): DraftQuote[] {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  return z.object({ drafts: z.array(DraftSchema) }).parse(raw).drafts;
}
