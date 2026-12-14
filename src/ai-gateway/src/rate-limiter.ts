/**
 * Rate limiter — sliding-window, per-user (in-memory).
 *
 * Default: 20 requests per 60-second window per user.
 * Override via `RATE_LIMIT_PER_MINUTE` environment variable.
 *
 * Traceability: System Design §9 "AI Gateway" — rate limiting per user,
 *   429 + Retry-After when exceeded.
 */

export interface RateLimitResult {
    allowed: boolean;
    retryAfterMs: number;
}

const WINDOW_MS = 60_000;

function parseLimit(envVal: string | undefined, fallback: number): number {
    if (envVal === undefined) return fallback;
    const n = Number(envVal);
    if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) return fallback;
    return n;
}

export class RateLimiter {
    private readonly limit: number;
    private readonly windowMs: number;
    private readonly hits = new Map<string, number[]>();

    constructor(limitOrEnv?: number, windowMs?: number) {
        if (typeof limitOrEnv === 'number' && limitOrEnv >= 0) {
            // Old API: SlidingWindowRateLimiter(limit, windowMs)
            this.limit = limitOrEnv;
            this.windowMs = windowMs ?? 60_000;
        } else {
            // New API: RateLimiter() — reads env
            this.limit = parseLimit(process.env.RATE_LIMIT_PER_MINUTE, 20);
            this.windowMs = WINDOW_MS;
        }
    }

    allow(userId: string, now: number = Date.now()): RateLimitResult {
        let timestamps = this.hits.get(userId);
        if (!timestamps) {
            timestamps = [];
            this.hits.set(userId, timestamps);
        }

        // Purge expired timestamps (older than window)
        const cutoff = now - this.windowMs;
        while (timestamps.length > 0 && timestamps[0] <= cutoff) {
            timestamps.shift();
        }

        if (timestamps.length < this.limit) {
            timestamps.push(now);
            return { allowed: true, retryAfterMs: 0 };
        }

        // Denied — calculate how long until oldest falls out of window
        const oldest = timestamps[0];
        const retryAfterMs = Math.max(1, oldest + this.windowMs - now);
        return { allowed: false, retryAfterMs };
    }
}

/** @deprecated Use `RateLimiter` instead. Kept for backward compat. */
export { RateLimiter as SlidingWindowRateLimiter };
