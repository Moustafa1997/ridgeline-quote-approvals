import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { processDrafts } from "./app/processDrafts";
import { getProcessingTime } from "./config/clock";
import { loadRules } from "./config/rules";
import { loadDrafts } from "./data/drafts";
import { loadReportingDb } from "./data/reportingDb";
import { DEFAULT_STOCK_API_URL, fetchStock } from "./services/stockClient";
import { DEFAULT_DB_PATH, QuoteStore } from "./store/quoteStore";

/** npm run process: price, check stock, route all sample drafts, write outputs/routing_results.json. */
const OUTPUT = resolve("outputs/routing_results.json");

const rules = loadRules();
const now = getProcessingTime();
const db = loadReportingDb();
const drafts = loadDrafts();
const baseUrl = process.env.STOCK_API_URL || DEFAULT_STOCK_API_URL;
const dbPath = process.env.DB_PATH || DEFAULT_DB_PATH;
const store = new QuoteStore(dbPath);

const processed = await processDrafts(drafts, {
  rules,
  db,
  now,
  knownOriginals: store.knownOriginals(),
  getStock: (parts) =>
    fetchStock(parts, {
      baseUrl,
      timeoutMs: rules.stock.timeout_ms,
      maxAttempts: rules.stock.max_attempts,
      backoffBaseMs: rules.stock.backoff_base_ms,
      backoffMaxMs: rules.stock.backoff_max_ms,
      maxPartsPerCall: rules.stock.max_parts_per_call,
    }),
});

const results = processed.map((p) => p.result);
mkdirSync(dirname(OUTPUT), { recursive: true });
writeFileSync(OUTPUT, JSON.stringify(results, null, 2) + "\n");
const saved = store.saveProcessed(processed);
store.close();

console.log(`Processing time ${now.toISOString()}, stock API ${baseUrl}`);
console.table(
  processed.map((p) => ({
    draft_id: p.result.draft_id,
    status: p.result.status,
    net_total: p.result.net_total.toFixed(2),
    eff_pct: p.result.effective_discount_pct.toFixed(2),
    tier: p.routing?.tier ?? "-",
    approver: p.result.approver_id ?? "-",
    backup_for: p.routing && p.routing.primary_approver_id !== p.routing.approver_id ? p.routing.primary_approver_id : "",
    flags: p.result.specialist_review_flags.length,
    stock_tries: p.stockAttempts,
    duplicate_of: p.result.duplicate_of ?? "",
  })),
);
console.log(`Wrote ${results.length} results to ${OUTPUT}`);
console.log(`Saved to ${dbPath}: ${saved.inserted.length} new, ${saved.skipped.length} already stored (left unchanged)`);
