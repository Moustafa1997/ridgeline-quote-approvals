import type { DraftQuote } from "./types";

/** Order-independent signature of a draft's lines: part + quantity + unit. */
export function linesKey(d: Pick<DraftQuote, "lines">): string {
  return d.lines
    .map((l) => `${l.part_number.trim().toUpperCase()}|${l.quantity}|${l.unit.trim().toUpperCase()}`)
    .sort()
    .join(";");
}

export interface PriorDraft {
  draft_id: string;
  rfq_id: string;
  created_at: string;
  lines_key: string;
}

/**
 * Pure: the original this draft duplicates, or null.
 * Same rfq_id + same lines, received within `windowHours` before it.
 * `priors` should be originals only (not other duplicates).
 */
export function findDuplicateOf(draft: DraftQuote, priors: PriorDraft[], windowHours: number): string | null {
  const t = Date.parse(draft.created_at);
  const key = linesKey(draft);
  const match = priors
    .filter((p) => p.draft_id !== draft.draft_id && p.rfq_id === draft.rfq_id && p.lines_key === key)
    .filter((p) => {
      const gapHours = (t - Date.parse(p.created_at)) / 3_600_000;
      return gapHours >= 0 && gapHours <= windowHours;
    })
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
  return match?.draft_id ?? null;
}
