import Database from "better-sqlite3";
import type { ProcessedDraft } from "../app/processDrafts";
import { initialStatus, type QuoteStatus } from "../domain/approval";
import type { PriorDraft } from "../domain/duplicates";
import { linesKey } from "../domain/duplicates";
import type { ReviewFlag } from "../domain/types";

export const DEFAULT_DB_PATH = "ridgeline.db";
export const SYSTEM_ACTOR = "system";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS quotes (
  draft_id              TEXT PRIMARY KEY,
  rfq_id                TEXT NOT NULL,
  customer_id           TEXT NOT NULL,
  created_at            TEXT NOT NULL,
  prepared_by           TEXT NOT NULL,
  lines_key             TEXT NOT NULL,
  status                TEXT NOT NULL,
  routing_status        TEXT NOT NULL,
  tier                  TEXT,
  approver_id           TEXT,
  primary_approver_id   TEXT,
  net_total             REAL NOT NULL,
  list_total            REAL NOT NULL,
  effective_discount_pct REAL NOT NULL,
  flags_json            TEXT NOT NULL,
  lines_json            TEXT NOT NULL,
  duplicate_of          TEXT,
  version               INTEGER NOT NULL DEFAULT 1,
  updated_at            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS quotes_status ON quotes(status);
CREATE TABLE IF NOT EXISTS audit_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  draft_id     TEXT NOT NULL REFERENCES quotes(draft_id),
  actor_id     TEXT NOT NULL,
  action       TEXT NOT NULL,
  from_status  TEXT,
  to_status    TEXT,
  details_json TEXT,
  at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_draft ON audit_log(draft_id, id);
-- Append-only: the audit log can't be edited or deleted.
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
`;

interface QuoteRowRaw {
  draft_id: string;
  rfq_id: string;
  customer_id: string;
  created_at: string;
  prepared_by: string;
  lines_key: string;
  status: QuoteStatus;
  routing_status: "specialist_only" | "approver_required" | "duplicate";
  tier: string | null;
  approver_id: string | null;
  primary_approver_id: string | null;
  net_total: number;
  list_total: number;
  effective_discount_pct: number;
  flags_json: string;
  lines_json: string;
  duplicate_of: string | null;
  version: number;
  updated_at: string;
}

export interface QuoteRow extends Omit<QuoteRowRaw, "flags_json" | "lines_json" | "lines_key"> {
  specialist_review_flags: ReviewFlag[];
  lines: unknown[];
}

export interface AuditRow {
  id: number;
  draft_id: string;
  actor_id: string;
  action: string;
  from_status: string | null;
  to_status: string | null;
  details: unknown;
  at: string;
}

const toQuote = ({ flags_json, lines_json, lines_key: _k, ...r }: QuoteRowRaw): QuoteRow => ({
  ...r,
  specialist_review_flags: JSON.parse(flags_json),
  lines: JSON.parse(lines_json),
});

export class QuoteStore {
  readonly db: Database.Database;

  constructor(path = DEFAULT_DB_PATH, private readonly clock: () => Date = () => new Date()) {
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  /** Originals already stored, so duplicates are found across runs. */
  knownOriginals(): PriorDraft[] {
    return this.db
      .prepare("SELECT draft_id, rfq_id, created_at, lines_key FROM quotes WHERE status != 'duplicate'")
      .all() as PriorDraft[];
  }

  /**
   * Saves newly processed drafts with a 'created' audit row, in one transaction each.
   * A draft already stored is left untouched (its approvals must not be lost on re-run).
   */
  saveProcessed(items: ProcessedDraft[]): { inserted: string[]; skipped: string[] } {
    const insert = this.db.prepare(`
      INSERT INTO quotes (draft_id, rfq_id, customer_id, created_at, prepared_by, lines_key, status, routing_status,
        tier, approver_id, primary_approver_id, net_total, list_total, effective_discount_pct, flags_json, lines_json,
        duplicate_of, updated_at)
      VALUES (@draft_id, @rfq_id, @customer_id, @created_at, @prepared_by, @lines_key, @status, @routing_status,
        @tier, @approver_id, @primary_approver_id, @net_total, @list_total, @effective_discount_pct, @flags_json,
        @lines_json, @duplicate_of, @updated_at)
      ON CONFLICT(draft_id) DO NOTHING`);
    const inserted: string[] = [];
    const skipped: string[] = [];

    const saveOne = this.db.transaction((p: ProcessedDraft) => {
      const at = this.clock().toISOString();
      const status = initialStatus(p.result.status);
      const res = insert.run({
        draft_id: p.draft.draft_id,
        rfq_id: p.draft.rfq_id,
        customer_id: p.draft.customer_id,
        created_at: p.draft.created_at,
        prepared_by: p.draft.prepared_by,
        lines_key: linesKey(p.draft),
        status,
        routing_status: p.result.status,
        tier: p.routing?.tier ?? null,
        approver_id: p.result.approver_id,
        primary_approver_id: p.routing?.primary_approver_id ?? null,
        net_total: p.result.net_total,
        list_total: p.priced.list_total,
        effective_discount_pct: p.result.effective_discount_pct,
        flags_json: JSON.stringify(p.result.specialist_review_flags),
        lines_json: JSON.stringify(p.priced.lines),
        duplicate_of: p.result.duplicate_of,
        updated_at: at,
      });
      if (res.changes === 0) return false;
      this.appendAudit(p.draft.draft_id, SYSTEM_ACTOR, status === "duplicate" ? "duplicate_detected" : "created", null, status, {
        routing_status: p.result.status,
        approver_id: p.result.approver_id,
        duplicate_of: p.result.duplicate_of,
        flags: p.result.specialist_review_flags.length,
      }, at);
      return true;
    });

    for (const p of items) (saveOne(p) ? inserted : skipped).push(p.draft.draft_id);
    return { inserted, skipped };
  }

  list(filter: { status?: string; approver_id?: string } = {}): QuoteRow[] {
    const where: string[] = [];
    const args: Record<string, string> = {};
    if (filter.status) (where.push("status = @status"), (args.status = filter.status));
    if (filter.approver_id) (where.push("approver_id = @approver_id"), (args.approver_id = filter.approver_id));
    const sql = `SELECT * FROM quotes ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at, draft_id`;
    return (this.db.prepare(sql).all(args) as QuoteRowRaw[]).map(toQuote);
  }

  get(draftId: string): QuoteRow | null {
    const r = this.db.prepare("SELECT * FROM quotes WHERE draft_id = ?").get(draftId) as QuoteRowRaw | undefined;
    return r ? toQuote(r) : null;
  }

  audit(draftId: string): AuditRow[] {
    return (this.db.prepare("SELECT * FROM audit_log WHERE draft_id = ? ORDER BY id").all(draftId) as (Omit<AuditRow, "details"> & {
      details_json: string | null;
    })[]).map(({ details_json, ...r }) => ({ ...r, details: details_json ? JSON.parse(details_json) : null }));
  }

  /**
   * Status change + audit row in one transaction. Conditional on the expected status,
   * so two concurrent approvals can't both succeed: the loser gets { ok: false }.
   */
  transition(
    draftId: string,
    from: QuoteStatus,
    to: QuoteStatus,
    actorId: string,
    action: string,
    details: Record<string, unknown> = {},
  ): { ok: true; quote: QuoteRow } | { ok: false } {
    const tx = this.db.transaction(() => {
      const at = this.clock().toISOString();
      const res = this.db
        .prepare("UPDATE quotes SET status = ?, version = version + 1, updated_at = ? WHERE draft_id = ? AND status = ?")
        .run(to, at, draftId, from);
      if (res.changes !== 1) return false;
      this.appendAudit(draftId, actorId, action, from, to, details, at);
      return true;
    });
    return tx() ? { ok: true, quote: this.get(draftId)! } : { ok: false };
  }

  /** Audit of an attempt that changed nothing (denied or conflicting). */
  recordAttempt(draftId: string, actorId: string, action: string, status: QuoteStatus, details: Record<string, unknown>) {
    this.appendAudit(draftId, actorId, action, status, status, details, this.clock().toISOString());
  }

  private appendAudit(
    draftId: string,
    actorId: string,
    action: string,
    from: string | null,
    to: string | null,
    details: Record<string, unknown>,
    at: string,
  ) {
    this.db
      .prepare("INSERT INTO audit_log (draft_id, actor_id, action, from_status, to_status, details_json, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(draftId, actorId, action, from, to, JSON.stringify(details), at);
  }
}
