/**
 * The only source of "now" for policy decisions.
 * Set PROCESSING_TIME to replay a day; default is the challenge's processing time.
 */
export const DEFAULT_PROCESSING_TIME = "2026-10-12T09:30:00-05:00";

export function getProcessingTime(env: NodeJS.ProcessEnv = process.env): Date {
  const raw = env.PROCESSING_TIME || DEFAULT_PROCESSING_TIME;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid PROCESSING_TIME: ${raw}`);
  return d;
}

/** Calendar date (YYYY-MM-DD) of an instant in the given IANA time zone. */
export function dateInZone(instant: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}
