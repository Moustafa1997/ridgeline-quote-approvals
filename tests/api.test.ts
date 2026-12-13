import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app";
import type { ProcessedDraft } from "../src/app/processDrafts";
import { loadRules } from "../src/config/rules";
import { loadReportingDb } from "../src/data/reportingDb";
import { QuoteStore } from "../src/store/quoteStore";

const quote = (id: string, status: "specialist_only" | "approver_required" | "duplicate", approver: string | null): ProcessedDraft =>
  ({
    draft: {
      draft_id: id, rfq_id: `R-${id}`, customer_id: "C1002", created_at: "2026-10-12T08:00:00-05:00", prepared_by: "S01",
      proposed_discount_pct: 0, lines: [{ line: 1, part_number: "A", description: "", quantity: 1, unit: "EA", extraction_confidence: 1 }],
    },
    priced: { draft_id: id, lines: [], list_total: 100, net_total: 80, effective_discount_pct: 20, flags: [] },
    routing: approver ? { tier: "regional_manager", primary_approver_id: approver, approver_id: approver, flags: [] } : null,
    stockAttempts: 1,
    result: {
      draft_id: id, status, net_total: 80, effective_discount_pct: 20, approver_id: approver,
      specialist_review_flags: [], duplicate_of: status === "duplicate" ? "MGR" : null,
    },
  }) as ProcessedDraft;

let server: Server;
let base: string;
const store = new QuoteStore(":memory:");

beforeAll(async () => {
  store.saveProcessed([
    quote("MGR", "approver_required", "U01"),
    quote("SPEC", "specialist_only", null),
    quote("REJ", "approver_required", "U01"),
    quote("DUP", "duplicate", null),
  ]);
  const app = createApp({ store, approvers: loadReportingDb().approvers, rules: loadRules() });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  store.close();
});

const call = async (method: string, path: string, user?: string, body?: unknown) => {
  const headers: Record<string, string> = {};
  if (user) headers["X-User-Id"] = user;
  if (body) headers["Content-Type"] = "application/json";
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
};

describe("API roles and approvals", () => {
  it("401 without a user or with an unknown user", async () => {
    expect((await call("GET", "/quotes")).status).toBe(401);
    expect((await call("GET", "/quotes", "NOBODY")).status).toBe(401);
  });

  it("lists and filters quotes", async () => {
    expect((await call("GET", "/quotes", "S01")).body).toHaveLength(4);
    expect((await call("GET", "/quotes?status=duplicate", "S01")).body.map((q: { draft_id: string }) => q.draft_id)).toEqual(["DUP"]);
    expect((await call("GET", "/quotes/NOPE", "S01")).status).toBe(404);
  });

  it("specialist approves first, then only the routed approver; wrong user 403, double approval 409", async () => {
    expect((await call("POST", "/quotes/MGR/approve", "U01")).status).toBe(403); // manager before specialist
    const s = await call("POST", "/quotes/MGR/approve", "S02");
    expect([s.status, s.body.status]).toEqual([200, "pending_approver"]);
    expect((await call("POST", "/quotes/MGR/approve", "S01")).status).toBe(403); // specialist can't do step 2
    expect((await call("POST", "/quotes/MGR/approve", "U03")).status).toBe(403); // wrong manager
    const m = await call("POST", "/quotes/MGR/approve", "U01", { comment: "ok" });
    expect([m.status, m.body.status]).toEqual([200, "approved"]);
    expect((await call("POST", "/quotes/MGR/approve", "U01")).status).toBe(409);
    expect((await call("POST", "/quotes/MGR/reject", "U01")).status).toBe(409);
  });

  it("specialist-only quotes are approved by the specialist alone", async () => {
    expect((await call("POST", "/quotes/SPEC/approve", "U01")).status).toBe(403);
    expect((await call("POST", "/quotes/SPEC/approve", "S03")).body.status).toBe("approved");
  });

  it("reject ends the flow", async () => {
    await call("POST", "/quotes/REJ/approve", "S01");
    expect((await call("POST", "/quotes/REJ/reject", "U01", { comment: "margin too low" })).body.status).toBe("rejected");
  });

  it("duplicates have no approval request", async () => {
    const r = await call("POST", "/quotes/DUP/approve", "S01");
    expect([r.status, r.body.message]).toEqual([409, "duplicate of MGR; no approval request"]);
  });

  it("records who, what, when, and status before/after, including denied attempts", async () => {
    const audit = (await call("GET", "/quotes/MGR/audit", "U05")).body as {
      actor_id: string; action: string; from_status: string | null; to_status: string; at: string; details: { comment?: string };
    }[];
    expect(audit.map((a) => [a.actor_id, a.action, a.from_status, a.to_status])).toEqual([
      ["system", "created", null, "pending_specialist"],
      ["U01", "approve_denied", "pending_specialist", "pending_specialist"],
      ["S02", "specialist_approve", "pending_specialist", "pending_approver"],
      ["S01", "approve_denied", "pending_approver", "pending_approver"],
      ["U03", "approve_denied", "pending_approver", "pending_approver"],
      ["U01", "approver_approve", "pending_approver", "approved"],
      ["U01", "approve_denied", "approved", "approved"],
      ["U01", "reject_denied", "approved", "approved"],
    ]);
    expect(audit[5].details.comment).toBe("ok");
    expect(audit.every((a) => !Number.isNaN(Date.parse(a.at)))).toBe(true);
  });

  it("editing is a 501 stub", async () => {
    expect((await call("PATCH", "/quotes/MGR", "S01")).status).toBe(501);
  });

  it("400 on a malformed JSON body", async () => {
    const res = await fetch(`${base}/quotes/SPEC/approve`, {
      method: "POST", headers: { "X-User-Id": "S01", "Content-Type": "application/json" }, body: "{bad",
    });
    expect(res.status).toBe(400);
  });
});
