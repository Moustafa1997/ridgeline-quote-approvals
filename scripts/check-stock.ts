import { getProcessingTime } from "../src/config/clock";
import { loadRules } from "../src/config/rules";
import { loadDrafts } from "../src/data/drafts";
import { stockFlags } from "../src/domain/stockFlags";
import { DEFAULT_STOCK_API_URL, fetchStock } from "../src/services/stockClient";

// Usage: npm run stock -- [DRAFT_ID ...]   (no ids = all drafts)
const rules = loadRules();
const now = getProcessingTime();
const baseUrl = process.env.STOCK_API_URL || DEFAULT_STOCK_API_URL;
const wanted = process.argv.slice(2);
const drafts = loadDrafts().filter((d) => wanted.length === 0 || wanted.includes(d.draft_id));

console.log(`Stock API ${baseUrl}`);
for (const d of drafts) {
  const started = Date.now();
  const result = await fetchStock(
    d.lines.map((l) => l.part_number),
    {
      baseUrl,
      timeoutMs: rules.stock.timeout_ms,
      maxAttempts: rules.stock.max_attempts,
      backoffBaseMs: rules.stock.backoff_base_ms,
      backoffMaxMs: rules.stock.backoff_max_ms,
      maxPartsPerCall: rules.stock.max_parts_per_call,
      onAttempt: (a) =>
        console.log(`  ${d.draft_id} attempt ${a.attempt}: ${a.detail}${a.waitMs ? `, retry in ${a.waitMs} ms` : ""}`),
    },
  );
  const flags = stockFlags(d.lines, result, now, rules.review.max_stock_age_hours);
  const ms = Date.now() - started;
  console.log(`${d.draft_id}: ${result.ok ? "ok" : "UNAVAILABLE"} in ${result.attempts} attempt(s), ${ms} ms`);
  for (const f of flags) console.log(`    flag line ${f.line ?? "-"}: ${f.reason}`);
}
