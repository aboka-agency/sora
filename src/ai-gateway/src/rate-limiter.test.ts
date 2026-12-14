/**
 * rate-limiter.test.ts — Red-phase tests for per-user rate limiting.
 *
 * Imports `RateLimiter` from `./rate-limiter.js`.  The existing
 * rate-limiter.ts exports a *different* class (`SlidingWindowRateLimiter`),
 * so the named import will fail until the implementation is updated (T58).
 *
 * Traceability: System Design §9 "AI Gateway" — rate limiting per user,
 *   configurable limit, 429 + Retry-After when exceeded.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// ── Module under test (named export does not exist yet) ─────────────
import { RateLimiter } from './rate-limiter.js';
// ────────────────────────────────────────────────────────────────────

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Fake clock offset in ms added to real Date.now(). */
let clockOffset = 0;

function fakeNow(): number {
    return Date.now() + clockOffset;
}

function advanceTime(ms: number): void {
    clockOffset += ms;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('RateLimiter', () => {
    let limiter: RateLimiter;

    beforeEach(() => {
        clockOffset = 0;
        limiter = new RateLimiter();
    });

    afterEach(() => {
        delete process.env.RATE_LIMIT_PER_MINUTE;
        clockOffset = 0;
    });

    // ── Within limit ────────────────────────────────────────────────
    describe('when user stays within the limit', () => {
        it('allows requests up to the default of 20 req/min', () => {
            for (let i = 0; i < 20; i++) {
                const result = limiter.allow('user-a', fakeNow());
                assert.strictEqual(result.allowed, true, `request ${i + 1} allowed`);
            }
        });

        it('allows the 20th request', () => {
            for (let i = 0; i < 19; i++) {
                limiter.allow('user-a', fakeNow());
            }
            const result = limiter.allow('user-a', fakeNow());
            assert.strictEqual(result.allowed, true);
        });

        it('returns retryAfterMs = 0 when allowed', () => {
            const result = limiter.allow('user-b', fakeNow());
            assert.strictEqual(result.allowed, true);
            assert.strictEqual(result.retryAfterMs, 0);
        });
    });

    // ── Exceeded limit → 429 ────────────────────────────────────────
    describe('when user exceeds the limit', () => {
        it('rejects the 21st request within the same window', () => {
            for (let i = 0; i < 20; i++) {
                limiter.allow('user-c', fakeNow());
            }
            const result = limiter.allow('user-c', fakeNow());
            assert.strictEqual(result.allowed, false);
        });

        it('returns a positive Retry-After in ms', () => {
            for (let i = 0; i < 20; i++) {
                limiter.allow('user-d', fakeNow());
            }
            const result = limiter.allow('user-d', fakeNow());
            assert.strictEqual(result.allowed, false);
            assert.ok(typeof result.retryAfterMs === 'number');
            assert.ok(result.retryAfterMs > 0, 'retryAfterMs > 0');
            // Must be ≤ 60 000 (the window) — can't wait longer than the window.
            assert.ok(
                result.retryAfterMs <= 60_000,
                `retryAfterMs ${result.retryAfterMs} ≤ 60000`,
            );
        });

        it('consecutive over-limit calls also get 429', () => {
            for (let i = 0; i < 20; i++) {
                limiter.allow('user-e', fakeNow());
            }
            for (let i = 0; i < 5; i++) {
                const result = limiter.allow('user-e', fakeNow());
                assert.strictEqual(result.allowed, false);
                assert.ok(result.retryAfterMs > 0);
            }
        });
    });

    // ── Independent user counters ────────────────────────────────────
    describe('per-user isolation', () => {
        it('user-1 exhausting their limit does not affect user-2', () => {
            // Exhaust user-1
            for (let i = 0; i < 20; i++) {
                limiter.allow('user-1', fakeNow());
            }
            assert.strictEqual(limiter.allow('user-1', fakeNow()).allowed, false);

            // user-2 should still be within limit
            const result = limiter.allow('user-2', fakeNow());
            assert.strictEqual(result.allowed, true);
        });

        it('two users can each make up to the limit independently', () => {
            for (let i = 0; i < 20; i++) {
                assert.strictEqual(limiter.allow('alice', fakeNow()).allowed, true);
                assert.strictEqual(limiter.allow('bob', fakeNow()).allowed, true);
            }
            // Both should now be exhausted
            assert.strictEqual(limiter.allow('alice', fakeNow()).allowed, false);
            assert.strictEqual(limiter.allow('bob', fakeNow()).allowed, false);
        });
    });

    // ── Window reset ─────────────────────────────────────────────────
    describe('sliding window behaviour', () => {
        it('allows new requests after the window slides past oldest timestamps', () => {
            // Fill the window
            for (let i = 0; i < 20; i++) {
                limiter.allow('user-f', fakeNow());
            }
            assert.strictEqual(limiter.allow('user-f', fakeNow()).allowed, false);

            // Advance beyond the 60-second window
            advanceTime(60_001);
            const result = limiter.allow('user-f', fakeNow());
            assert.strictEqual(result.allowed, true);
        });

        it('does NOT reset early — stays blocked before window expires', () => {
            for (let i = 0; i < 20; i++) {
                limiter.allow('user-g', fakeNow());
            }
            assert.strictEqual(limiter.allow('user-g', fakeNow()).allowed, false);

            advanceTime(30_000); // Halfway through window
            assert.strictEqual(
                limiter.allow('user-g', fakeNow()).allowed,
                false,
                'still blocked mid-window',
            );
        });

        it('the window resets 60 s after the *first* (oldest) request expires', () => {
            // Send the first request
            limiter.allow('user-h', fakeNow());
            // Advance 30 s, send 19 more
            advanceTime(30_000);
            for (let i = 0; i < 19; i++) {
                limiter.allow('user-h', fakeNow());
            }
            assert.strictEqual(limiter.allow('user-h', fakeNow()).allowed, false);

            // Advance 30 001 ms from the first request → oldest expires
            advanceTime(30_001);
            const result = limiter.allow('user-h', fakeNow());
            assert.strictEqual(result.allowed, true, 'slot freed after oldest expires');
        });
    });

    // ── Configurable limit ───────────────────────────────────────────
    describe('configurable via RATE_LIMIT_PER_MINUTE', () => {
        afterEach(() => {
            delete process.env.RATE_LIMIT_PER_MINUTE;
        });

        it('reads the env var to override the default', () => {
            process.env.RATE_LIMIT_PER_MINUTE = '5';
            const custom = new RateLimiter();

            for (let i = 0; i < 5; i++) {
                assert.strictEqual(custom.allow('user-i', fakeNow()).allowed, true);
            }
            assert.strictEqual(custom.allow('user-i', fakeNow()).allowed, false);
        });

        it('defaults to 20 when env var is absent', () => {
            delete process.env.RATE_LIMIT_PER_MINUTE;
            const custom = new RateLimiter();

            for (let i = 0; i < 20; i++) {
                assert.strictEqual(custom.allow('user-j', fakeNow()).allowed, true);
            }
            assert.strictEqual(custom.allow('user-j', fakeNow()).allowed, false);
        });

        it('defaults to 20 when env var is not a valid number', () => {
            process.env.RATE_LIMIT_PER_MINUTE = 'not-a-number';
            const custom = new RateLimiter();

            for (let i = 0; i < 20; i++) {
                assert.strictEqual(custom.allow('user-k', fakeNow()).allowed, true);
            }
            assert.strictEqual(custom.allow('user-k', fakeNow()).allowed, false);
        });

        it('rejects non-positive values and falls back to default', () => {
            process.env.RATE_LIMIT_PER_MINUTE = '0';
            const custom = new RateLimiter();

            // Should default to 20, not 0 (which would block everything)
            assert.strictEqual(custom.allow('user-l', fakeNow()).allowed, true);
        });
    });
});
