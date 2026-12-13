import { z } from "zod";

/** Read-only client for the Ridgeline stock API. Retries, never throws to the caller. */

const StockItemSchema = z.object({
  part_number: z.string(),
  warehouses: z.record(z.string(), z.number()),
  as_of: z.string().refine((s) => !Number.isNaN(Date.parse(s)), "invalid as_of"),
});
const BatchSchema = z.object({
  items: z.array(StockItemSchema),
  not_found: z.array(z.string()),
});

export type StockItem = z.infer<typeof StockItemSchema>;

export type StockResult =
  | { ok: true; items: Map<string, StockItem>; notFound: Set<string>; attempts: number }
  | { ok: false; error: string; attempts: number };

export interface StockClientOptions {
  baseUrl: string;
  timeoutMs: number;
  maxAttempts: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  maxPartsPerCall: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onAttempt?: (info: { attempt: number; ok: boolean; detail: string; waitMs?: number }) => void;
}

export const DEFAULT_STOCK_API_URL = "http://localhost:8080";

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class NonRetryableError extends Error {}

/** Exponential backoff, at least the server's retry_after, capped. */
export function backoffDelay(attempt: number, baseMs: number, maxMs: number, retryAfterMs = 0): number {
  return Math.min(maxMs, Math.max(baseMs * 2 ** (attempt - 1), retryAfterMs));
}

async function callOnce(url: string, opts: StockClientOptions): Promise<z.infer<typeof BatchSchema>> {
  const f = opts.fetchImpl ?? fetch;
  const res = await f(url, { signal: AbortSignal.timeout(opts.timeoutMs) });
  const body = await res.json().catch(() => null);
  if (res.status === 503 || res.status === 429 || res.status >= 500) {
    const retryAfter = Number((body as { retry_after_seconds?: unknown } | null)?.retry_after_seconds);
    const err = new Error(`HTTP ${res.status}`) as Error & { retryAfterMs?: number };
    if (Number.isFinite(retryAfter) && retryAfter > 0) err.retryAfterMs = retryAfter * 1000;
    throw err;
  }
  if (!res.ok) throw new NonRetryableError(`HTTP ${res.status}`);
  const parsed = BatchSchema.safeParse(body);
  if (!parsed.success) throw new Error("malformed response");
  return parsed.data;
}

/** One batch call (per chunk of max_parts_per_call), retried with timeout and backoff. */
async function fetchChunk(parts: string[], opts: StockClientOptions) {
  const sleep = opts.sleep ?? defaultSleep;
  const url = `${opts.baseUrl.replace(/\/$/, "")}/v1/stock?part_numbers=${parts.map(encodeURIComponent).join(",")}`;
  let lastError = "no attempt made";
  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    try {
      const data = await callOnce(url, opts);
      opts.onAttempt?.({ attempt, ok: true, detail: "200" });
      return { ok: true as const, data, attempts: attempt };
    } catch (e) {
      const err = e as Error & { retryAfterMs?: number };
      lastError = err.name === "TimeoutError" ? `timeout after ${opts.timeoutMs} ms` : err.message;
      if (err instanceof NonRetryableError) {
        opts.onAttempt?.({ attempt, ok: false, detail: `${lastError} (not retried)` });
        return { ok: false as const, error: lastError, attempts: attempt };
      }
      const last = attempt === opts.maxAttempts;
      const waitMs = last ? undefined : backoffDelay(attempt, opts.backoffBaseMs, opts.backoffMaxMs, err.retryAfterMs);
      opts.onAttempt?.({ attempt, ok: false, detail: lastError, waitMs });
      if (waitMs !== undefined) await sleep(waitMs);
    }
  }
  return { ok: false as const, error: lastError, attempts: opts.maxAttempts };
}

/** Stock for all parts of one draft. Any chunk failing after retries = whole draft unavailable. */
export async function fetchStock(partNumbers: string[], opts: StockClientOptions): Promise<StockResult> {
  const unique = [...new Set(partNumbers)];
  const items = new Map<string, StockItem>();
  const notFound = new Set<string>();
  let attempts = 0;
  for (let i = 0; i < unique.length; i += opts.maxPartsPerCall) {
    const r = await fetchChunk(unique.slice(i, i + opts.maxPartsPerCall), opts);
    attempts += r.attempts;
    if (!r.ok) return { ok: false, error: r.error, attempts };
    for (const it of r.data.items) items.set(it.part_number, it);
    for (const p of r.data.not_found) notFound.add(p);
  }
  return { ok: true, items, notFound, attempts };
}
