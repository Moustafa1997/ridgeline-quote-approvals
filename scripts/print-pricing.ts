import { dateInZone, getProcessingTime } from "../src/config/clock";
import { loadRules } from "../src/config/rules";
import { loadDrafts } from "../src/data/drafts";
import { loadReportingDb } from "../src/data/reportingDb";
import { exportFreshnessFlag, ageHours } from "../src/domain/freshness";
import { priceDraft } from "../src/domain/pricing";

const rules = loadRules();
const now = getProcessingTime();
const today = dateInZone(now, rules.timezone);
const db = loadReportingDb();
const drafts = loadDrafts();

const exportFlag = exportFreshnessFlag(db.exportedAt, now, rules.review.max_export_age_hours);
console.log(`Processing time ${now.toISOString()} (today ${today}, ${rules.timezone})`);
console.log(
  `Reporting export ${db.exportedAt.toISOString()}: ${ageHours(db.exportedAt, now).toFixed(1)} h old -> ${exportFlag ? "STALE" : "fresh"}\n`,
);

console.table(
  drafts.map((d) => {
    const p = priceDraft(d, db, today);
    return {
      draft_id: d.draft_id,
      customer: d.customer_id,
      proposed_pct: d.proposed_discount_pct,
      contract_lines: p.lines.filter((l) => l.price_source === "contract").length,
      list_total: p.list_total.toFixed(2),
      net_total: p.net_total.toFixed(2),
      effective_pct: p.effective_discount_pct.toFixed(2),
      flags: p.flags.map((f) => `L${f.line ?? "-"}: ${f.reason}`).join("; "),
    };
  }),
);
