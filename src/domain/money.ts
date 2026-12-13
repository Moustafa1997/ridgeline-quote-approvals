/** Round half away from zero to 2 decimals, tolerant of binary float noise (1.005 -> 1.01). */
export function round2(x: number): number {
  const sign = x < 0 ? -1 : 1;
  return (sign * Math.round(Math.abs(x) * 100 + 1e-9)) / 100;
}
