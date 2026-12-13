import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const RulesSchema = z.object({
  version: z.number(),
  timezone: z.string(),
  approval: z.object({
    specialist_max_discount_pct: z.number().min(0).max(100),
    regional_manager_max_discount_pct: z.number().min(0).max(100),
    net_total_threshold_usd: z.number().positive(),
    roles: z.object({
      specialist: z.string(),
      regional_manager: z.string(),
      vp: z.string(),
    }),
  }),
  review: z.object({
    min_extraction_confidence: z.number().min(0).max(1),
    max_stock_age_hours: z.number().positive(),
    max_export_age_hours: z.number().positive(),
  }),
  stock: z.object({
    timeout_ms: z.number().int().positive(),
    max_attempts: z.number().int().min(1),
    backoff_base_ms: z.number().int().min(0),
    backoff_max_ms: z.number().int().min(0),
    max_parts_per_call: z.number().int().min(1),
  }),
  duplicates: z.object({
    window_hours: z.number().positive(),
  }),
});

export type ApprovalRules = z.infer<typeof RulesSchema>;

export const DEFAULT_RULES_PATH = resolve("config/approval_rules.json");

/** Loads and validates the approval rules. Fails fast on a bad file. */
export function loadRules(path = DEFAULT_RULES_PATH): ApprovalRules {
  const rules = RulesSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  if (rules.approval.specialist_max_discount_pct > rules.approval.regional_manager_max_discount_pct) {
    throw new Error("approval_rules.json: specialist limit must not exceed regional manager limit");
  }
  return rules;
}
