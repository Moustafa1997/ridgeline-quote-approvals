import express, { type NextFunction, type Request, type Response } from "express";
import type { ApprovalRules } from "../config/rules";
import { decide, type Action } from "../domain/approval";
import type { Approver } from "../domain/types";
import type { QuoteStore } from "../store/quoteStore";

export interface AppDeps {
  store: QuoteStore;
  approvers: Map<string, Approver>;
  rules: ApprovalRules;
}

const fail = (res: Response, code: number, error: string, message: string) => res.status(code).json({ error, message });

/**
 * Review and approval API. Identity comes from the X-User-Id header (SSO stub):
 * in production this would be a verified OIDC token from Ridgeline's identity provider.
 */
export function createApp({ store, approvers, rules }: AppDeps) {
  const app = express();
  app.use(express.json({ limit: "100kb" }));

  function currentUser(req: Request, res: Response): Approver | null {
    const id = req.header("X-User-Id")?.trim();
    const user = id ? approvers.get(id) : undefined;
    if (!user) {
      fail(res, 401, "unauthenticated", id ? `unknown user ${id}` : "X-User-Id header required");
      return null;
    }
    return user;
  }

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/quotes", (req, res) => {
    if (!currentUser(req, res)) return;
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const approver_id = typeof req.query.approver_id === "string" ? req.query.approver_id : undefined;
    res.json(store.list({ status, approver_id }));
  });

  app.get("/quotes/:id", (req, res) => {
    if (!currentUser(req, res)) return;
    const q = store.get(req.params.id);
    if (!q) return void fail(res, 404, "not_found", `quote ${req.params.id} not found`);
    res.json(q);
  });

  app.get("/quotes/:id/audit", (req, res) => {
    if (!currentUser(req, res)) return;
    if (!store.get(req.params.id)) return void fail(res, 404, "not_found", `quote ${req.params.id} not found`);
    res.json(store.audit(req.params.id));
  });

  const act = (action: Action) => (req: Request<{ id: string }>, res: Response) => {
    const user = currentUser(req, res);
    if (!user) return;
    const q = store.get(req.params.id);
    if (!q) return void fail(res, 404, "not_found", `quote ${req.params.id} not found`);

    const comment = typeof req.body?.comment === "string" ? req.body.comment.slice(0, 2000) : undefined;
    const d = decide(q, user, action, rules.approval.roles.specialist);
    if (!d.ok) {
      store.recordAttempt(q.draft_id, user.approver_id, `${action}_denied`, q.status, { code: d.code, reason: d.message });
      return void fail(res, d.code, d.code === 403 ? "forbidden" : "conflict", d.message);
    }

    const r = store.transition(q.draft_id, d.from, d.to, user.approver_id, `${d.step}_${action}`, {
      role: user.role,
      ...(comment ? { comment } : {}),
    });
    if (!r.ok) {
      // Someone else changed it between our read and our write.
      const now = store.get(q.draft_id)!;
      store.recordAttempt(q.draft_id, user.approver_id, `${action}_conflict`, now.status, { expected: d.from });
      return void fail(res, 409, "conflict", `quote changed concurrently; it is now ${now.status}`);
    }
    res.json(r.quote);
  };

  app.post("/quotes/:id/approve", act("approve"));
  app.post("/quotes/:id/reject", act("reject"));

  // Stub: editing a quote. Production: apply the edit, reprice, re-check stock, re-route,
  // reset approvals to pending_specialist, and audit every changed field (before/after).
  app.patch("/quotes/:id", (_req, res) => {
    fail(res, 501, "not_implemented", "quote editing is stubbed: an edit would reprice, re-route and restart approvals");
  });

  app.use((_req, res) => {
    fail(res, 404, "not_found", "unknown route");
  });

  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.type === "entity.parse.failed") return void fail(res, 400, "bad_request", "invalid JSON body");
    console.error(err);
    fail(res, 500, "internal_error", "unexpected error");
  });

  return app;
}
