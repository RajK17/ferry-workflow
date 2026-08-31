const BASE_MS = 500;
const CAP_MS = 60_000;

// Full jitter: delay is uniform between 0 and min(cap, base * 2^(attempt-1)).
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const exponential = Math.min(CAP_MS, BASE_MS * 2 ** Math.max(0, attempt - 1));
  return Math.floor(random() * exponential);
}
