# Ridgeline Quote Approvals

## Repository

https://github.com/Moustafa1997/ridgeline-quote-approvals

## How to Run

Requires Node 22+ and Python 3.9+ (only for the mock stock API).

| Step | Command |
|---|---|
| Install | `npm ci` |
| Start the mock stock API (separate terminal; port 8080, 10% of calls fail with 503) | `python data/mock_stock_api.py` |
| Process the 10 sample drafts → `outputs/routing_results.json` + `ridgeline.db` | `npm run process` |
| Start the review and approval API on http://localhost:3000 | `npm start` |
| Run the tests (tiers, boundaries, backup approver, duplicates, retries, API roles, audit) | `npm test` |

Try the API (identity is the `X-User-Id` header; IDs come from `data/reporting_db/approvers.csv`):

```bash
curl -s localhost:3000/quotes?status=pending_specialist -H "X-User-Id: S01"
curl -s -X POST localhost:3000/quotes/DQ-24102/approve -H "X-User-Id: S01"   # specialist -> pending_approver
curl -s -X POST localhost:3000/quotes/DQ-24102/approve -H "X-User-Id: U03"   # wrong manager -> 403
curl -s -X POST localhost:3000/quotes/DQ-24102/approve -H "X-User-Id: U01" \
     -H "Content-Type: application/json" -d '{"comment":"ok"}'               # routed approver -> approved
curl -s -X POST localhost:3000/quotes/DQ-24102/approve -H "X-User-Id: U01"   # again -> 409
curl -s localhost:3000/quotes/DQ-24102/audit -H "X-User-Id: U05"
```

Endpoints: `GET /quotes` (`?status=`, `?approver_id=`), `GET /quotes/:id`, `POST /quotes/:id/approve`, `POST /quotes/:id/reject` (optional `{"comment": "..."}`), `GET /quotes/:id/audit`, `PATCH /quotes/:id` (501 stub).

Optional environment variables (names in `.env.example`), set in the shell:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | API port |
| `PROCESSING_TIME` | `2026-10-12T09:30:00-05:00` | The one policy clock ("today", out of office, data age) |
| `STOCK_API_URL` | `http://localhost:8080` | Stock API base URL |
| `DB_PATH` | `ridgeline.db` | SQLite file |

Helpers: `npm run pricing` (pricing table only), `npm run stock -- DQ-24103` (stock check with retry log). Simulate the stock API being down: `STOCK_API_URL=http://localhost:8099 npm run process`.

## Approach

**Flow per draft** (`src/app/processDrafts.ts`): price → duplicate check → stock → route → flags → save with an audit row. Business logic is pure functions in `src/domain/` (no I/O, no clock), so it is easy to test.

- **Pricing** (`src/domain/pricing.ts`): reads the nightly reporting export (CSV, read-only). A contract price is used only if it matches customer **and** part and is valid today (dates inclusive). Otherwise the list price is used; an expired contract is flagged. `proposed_discount_pct` applies on top. Each line is rounded to cents. **Effective discount = 1 − net total / list-price total**, as a percentage rounded to 2 decimals *before* it is compared with thresholds.
- **Stock** (`src/services/stockClient.ts`, `src/domain/stockFlags.ts`): one batch call per draft. Flags: part not found, out of stock in all warehouses, reading older than 24 h.
- **Routing** (`src/domain/routing.ts`): ≤ 15% and net < $25,000 → specialist only; > 15% or ≥ $25,000 → regional manager for the customer's region; > 25% → VP of Sales. If that person is out of office today, follow `backup_approver_id` (chain, cycle-safe). If nobody is found, the quote is flagged for manual routing, never guessed.
- **Specialist review flags**: extraction confidence < 0.85, expired contract, unknown part or customer, stock issues, reporting export older than 36 h. Flags never change the tier; the specialist sees them first.
- **Approval** (`src/domain/approval.ts`, `src/api/app.ts`): every quote starts at `pending_specialist`. A quote specialist approves first; if an approver is required it moves to `pending_approver`, and only the routed approver can finish it. No quote reaches `approved` without a person.
- **Where the rules live**: `config/approval_rules.json` holds every threshold (15%, 25%, $25,000, 0.85, 24 h, 36 h, duplicate window, retry settings, role names). It is validated on load (`src/config/rules.ts`). People, regions, backups and out-of-office dates come from `approvers.csv` in the reporting data.
- **Store**: SQLite (`ridgeline.db`): `quotes` and an append-only `audit_log` (triggers block UPDATE/DELETE). In production: PostgreSQL.
- **Nothing writes to SAP or to `data/`.** The output is `outputs/routing_results.json`, the database and the API.

**Stubbed (and what production would do)**

| Stub | Why | Production |
|---|---|---|
| Quote editing (`PATCH` → 501) | Out of scope for the time box | Apply the edit, reprice, re-check stock, re-route, reset to `pending_specialist`, audit every field before/after |
| SSO (`X-User-Id` header) | No identity provider here | OIDC/SAML token from Ridgeline's IdP; roles from IdP groups or the approvers table |
| Notifications | No email/Teams here | Notify the next approver on each transition; reminders on SLA breach |
| Sending to the customer | Must stay with a person / SAP | After `approved`, hand off to the existing quote-sending process (no SAP writes from this service) |
| Stock API, reporting DB | Sample data | Mock server + CSV export → real read-only API and reporting replica |

**The one decision that matters most:** the effective discount is measured against **list price, including contract savings**, not just the proposed discount. DQ-24103 asks for 22% but is 26.22% off list → VP. DQ-24107 asks for 12% but is 15.38% off list → regional manager. Judging only the proposed discount would let large real discounts skip the manager. Rounding to 2 decimals before comparing keeps an exact 15.00% at specialist level, as the policy says ("15% or less").

## Reliability

- **Stock API retries**: 2 s timeout per call, up to 4 attempts, exponential backoff 500 ms → 1 s → 2 s (at least the API's `retry_after_seconds`, capped at 4 s). Retries on timeouts, network errors, 5xx and 429; not on other 4xx. The client never throws.
- **Stock unavailable**: after the last attempt the quote gets one flag, `stock unavailable after retries` (line `null`). It is still priced and routed: **never blocked, never guessed**. The specialist confirms stock.
- **Stale data**: a stock reading older than 24 h flags that line. A reporting export older than 36 h flags every quote ("prices must be confirmed"). The sample export is 31.5 h old, so no flag today; this is tested with a later clock.
- **One clock**: `PROCESSING_TIME` drives every policy decision, so a run can be replayed exactly. Audit timestamps use the real wall clock.
- **Duplicates**: same `rfq_id` + same lines (part, quantity, unit, any order) within 24 h → `status: duplicate`, `duplicate_of` set. They get no stock call and no approval request (approving one returns 409). Checked against drafts in the same run and those already stored.
- **Double approvals and lost quotes**: each status change and its audit row are written in one transaction with a conditional `UPDATE … WHERE status = ?`. Of two concurrent approvals only one wins; the other gets 409. Re-running `npm run process` never overwrites a stored quote or its approvals.
- **Roles**: `X-User-Id` must match a user in `approvers.csv` (else 401). Step 1 needs role `quote_specialist`; step 2 only the routed `approver_id` (backup already applied). Anyone else gets 403. Refused attempts are audited as well.
- **Audit**: every action records who, what, when, the status before and after, and details (comment, reason). The log is append-only.

## Production

```mermaid
flowchart LR
  subgraph Ridgeline["Ridgeline network"]
    SAP[(SAP ERP<br/>system of record)]
    RDB[(Reporting DB<br/>nightly replica)]
    STOCK[Stock API<br/>hourly]
    IDP[Identity provider<br/>SSO]
  end
  AI[RFQ extraction service] -->|draft quotes via queue| ING[Ingest worker]
  ING --> SVC[Quote approval service<br/>containers, 2+ replicas]
  SVC -->|read-only| RDB
  SVC -->|read-only, retries| STOCK
  SAP -->|nightly export| RDB
  UI[Review UI / Teams] -->|OIDC token| SVC
  IDP --> UI
  SVC --> PG[(PostgreSQL<br/>quotes + append-only audit)]
  SVC --> CFG[(Rules store<br/>versioned approval rules)]
  SVC --> MON[Metrics, logs, alerts]
  SVC -->|approved quote| SEND[Existing quote sending<br/>by a person]
  SVC -.->|never writes| SAP
```

**Deployment and connections (no SAP writes)**
- Containers on Ridgeline's cloud or on-prem Kubernetes, 2+ replicas behind an internal load balancer; PostgreSQL (managed) for quotes and audit.
- Reads only: the reporting replica (read-only DB user) and the stock API. No SAP credentials at all, so it cannot write to SAP.
- Drafts arrive from the extraction team through a queue (idempotent by `draft_id`); approved quotes go to the existing sending process, where a person sends them.
- Secrets in a vault; SSO through Ridgeline's IdP (OIDC).

**Monitoring**
- **Time from draft to approval** (p50/p90), split by tier and approver; the time each quote waits in each status. Goal: cut the 4–6 h manager wait.
- Queue size per approver and quotes waiting more than X hours (alert, then remind or escalate to the backup).
- Stock API error rate, retries, and the share of quotes flagged `stock unavailable`; reporting export age (alert above 36 h).
- Duplicate rate, 403/409 rate, share of low-confidence lines (feedback for the extraction team).

**Changing approval rules without a code release**
- Thresholds and limits are data (`config/approval_rules.json`, schema-validated). In production, move them to a versioned rules table with an admin screen: change → review by a second person → effective date.
- Each quote stores the rules version it was routed with, for audit. Approvers, backups and out-of-office dates already come from data.
- Tests replay the sample drafts against a proposed rule change before it goes live.

**With two more weeks**
- Quote editing with repricing, re-routing and field-level before/after audit.
- Real SSO, notifications and reminders, and a simple review UI.
- PostgreSQL, a queue for intake, and the rules table with versioning.
- Metrics dashboards and alerts; load test at 400+ RFQs a week with the stock API failing.
- Live out-of-office from the calendar or HR system; product substitutes (`replaced_by`) suggested to the specialist.
