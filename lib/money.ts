// All money maths is done in integer minor units (pence/cents) to avoid float drift.
// Assumes 2-decimal currencies (GBP/EUR/USD). Zero/three-decimal currencies are a documented limit.
export const toMinor = (n: number): number => Math.round((n + Math.sign(n) * 1e-9) * 100);
export const fromMinor = (m: number): number => m / 100;
export const fmt = (m: number): string => (m / 100).toFixed(2);
