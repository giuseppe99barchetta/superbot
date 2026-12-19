/** Pause before reconnect attempt `n` (0 is the first): 2, 4, 8, 16, then 30 seconds for good. Same steps as the desktop shell. */
export const backoffMs = (n: number) => Math.min(2000 * 2 ** Math.min(n, 4), 30_000);
