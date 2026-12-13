# Plan: Ridgeline Quote Approvals

Node + TypeScript + Express, SQLite (`ridgeline.db`), vitest. Run one phase at a time; each ends with a visible check.

## What the data says (drives the tests)

Policy clock `PROCESSING_TIME` = 2026-10-12T09:30:00-05:00. Reporting export is from 2026-10-11T02:00 (31.5 h old, under the 36 h limit, so no flag today).

Rough numbers from a quick script (Phase 1 confirms them):

| Draft | Net / eff. % | Expected | Why |
|---|---|---|---|
| DQ-24101 | 435.23 / 8.00 | specialist_only | under both limits |
| DQ-24102 | 132.46 / 18.00 | approver_required, U01 | West regional manager |
| DQ-24103 | 728.80 / 26.22 | approver_required, U05 | 22% + contract prices → over 25% → VP. Flag: line 3 not found in stock (line 4 at 0.88 is above 0.85, no flag) |
| DQ-24104 | 2191.00 / 30.00 | approver_required, U05 | VP. Flag: line 1 stock reading 2 days old |
| DQ-24105 | 471.20 / 5.00 | specialist_only | Flag: line 3 confidence 0.62 |
| DQ-24106 | 47652.00 / 5.00 | approver_required, U04 | over $25,000, Central; U02 out of office → backup U04 |
| DQ-24107 | 456.54 / 15.38 | approver_required, U01 | 12% + contract on line 3 → over 15%. Flag: line 1 contract expired → list price |
| DQ-24108 | 1517.40 / 10.00 | specialist_only | Flag: line 1 out of stock in all warehouses |
| DQ-24109 | 1409.86 / 18.36 | approver_required, U04 | Central → backup U04. Flags: line 3 confidence 0.79, line 6 stale stock |
| DQ-24110 | 132.46 / 18.00 | duplicate of DQ-24102 | same RFQ-1010 and lines, 74 min apart; `approver_id` null |

Key decision: the effective discount counts contract savings, not just `proposed_discount_pct` (DQ-24103, DQ-24107 route higher because of it).

## Phase 1: Data + pricing
- `src/data/`: read-only loaders for `data/reporting_db/*.csv`, `export_metadata.json`, `draft_quotes.json`.
- `config/approval_rules.json`: thresholds (15%, 25%, $25,000), confidence 0.85, stock max age 24 h, export max age 36 h, stock retry settings.
- `src/config/clock.ts`: the only source of "now" (`PROCESSING_TIME`).
- `src/domain/pricing.ts`: contract price if customer AND part match and valid today, else list price (expired contract → flag). Apply `proposed_discount_pct` per line. Effective discount = 1 − net / list total, as a percentage rounded to 2 decimals before comparing.
- **Check:** `npm run pricing` → table of net total and effective % for all 10 drafts.

## Phase 2: Stock
- `src/services/stockClient.ts`: one batch call per draft (`GET /v1/stock?part_numbers=…`), 2 s timeout, 4 attempts, exponential backoff (honours `retry_after_seconds`).
- `src/domain/stockFlags.ts` (pure): not found, out of stock in all warehouses, reading older than 24 h. All retries failed → one quote flag `stock unavailable after retries`; routing continues.
- **Check:** mock on (`python data/mock_stock_api.py`): `npm run stock` → DQ-24103 line 3 not found, stale/out-of-stock flags, 503s retried. API down: `STOCK_API_URL=http://localhost:8099 npm run stock -- DQ-24103` → 4 attempts, then "stock unavailable after retries", no crash.

## Phase 3: Routing + output
- `src/domain/routing.ts` (pure): tier from rules (specialist / regional manager for customer region / VP), out-of-office → `backup_approver_id`, low-confidence and data flags.
- `src/domain/duplicates.ts` (pure): same `rfq_id` + same lines (part + qty, order-independent) within 24 h → `duplicate_of`.
- `src/process.ts` (`npm run process`): writes `outputs/routing_results.json` in the exact Deliverable 1 format, order of `draft_quotes.json`.
- **Check:** `npm run process` then `cat outputs/routing_results.json` → matches the table above.

## Phase 4: Store + API + audit
- `src/store/`: SQLite tables `quotes`, `audit_log`. `npm run process` also saves quotes (duplicates saved with status `duplicate`, no approval request).
- Statuses: `pending_specialist` → `pending_approver` (if needed) → `approved`; any step → `rejected`.
- Roles from `X-User-Id` matched to `approvers.csv`. Specialist acts first; then only the routed approver. Wrong user → 403, unknown user → 401.
- Each status change + audit row (who, action, when, status before/after) in one transaction; conditional `UPDATE … WHERE status = ?` → 409 on a double approval.
- Endpoints: `GET /quotes`, `GET /quotes/:id`, `POST /quotes/:id/approve`, `POST /quotes/:id/reject`, `GET /quotes/:id/audit`; `PATCH /quotes/:id` → 501 stub.
- **Check:** `npm run process`, `npm start`, then curl DQ-24102: U01 first → 403 (specialist first); S01 → `pending_approver`; U03 → 403; U01 → `approved`; U01 again → 409; DQ-24110 → 409 (duplicate); no header → 401; PATCH → 501. `GET /quotes/DQ-24102/audit` shows created, both approvals and the denied attempts. Re-running `npm run process` leaves stored quotes unchanged.

## Phase 5: Tests
- Boundary tests (rules use "15% or less", "over 25%", "$25,000 or more"): exactly 15.00% → `specialist_only`; 15.01% → regional manager; exactly 25.00% → regional manager; 25.01% → VP; net $24,999.99 → `specialist_only`; net $25,000.00 → regional manager; a raw 15.004% that rounds to 15.00 → `specialist_only`.
- vitest in `tests/`: one per tier (specialist, regional manager, VP), the $25,000 rule, backup approver, duplicate, expired contract, low confidence, stale stock, stock unavailable after retries (fake fetch), 403 and 409 on the API.
- Plus: end-to-end on the 10 sample drafts (stock from the fixture file, no network), API flow (401/403/409/400/501, audit rows), store race and append-only audit.
- **Check:** `npm test` (or `npx vitest run --reporter=verbose` for names) → 54 passed.

## Phase 6: README + .env.example
- `README.md` with exactly the 6 required headings, Mermaid production diagram, stubs explained.
- `.env.example`: `PORT`, `PROCESSING_TIME`, `STOCK_API_URL`, `DB_PATH` (names only).
- **Check:** `grep '^#' README.md` → the 6 headings in order; fresh `npm ci && npm run process && npm test` passes.

## Stubs (say on the recording)
Quote editing (501; production: reprice, re-route, reset approvals, audit before/after), SSO (header instead of OIDC), notifications, sending to the customer. Nothing writes to SAP or `data/`.

## Open assumptions
- Any quote specialist may give the specialist approval (not only `prepared_by`).
- Duplicates are compared against earlier drafts in the same batch and in the DB.
