/**
 * usage-logger.test.ts — Red-phase tests for structured usage logging.
 *
 * Imports `createUsageLogger` from `./usage-logger.js`.  The existing
 * usage-logger.ts exports a *different* shape (`UsageLogger` class with
 * in-memory ring buffer), so the named import will fail until the
 * implementation is updated (T58).
 *
 * Traceability: System Design §9 "AI Gateway" — usage logging +
 *   NFR "audit logging" requirement.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// ── Module under test (named export does not exist yet) ─────────────
import { createUsageLogger, type UsageLogEntry } from './usage-logger.js';
// ────────────────────────────────────────────────────────────────────

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Capture writes to stdout so we can assert logged content. */
function captureStdout(fn: () => void): string[] {
    const chunks: string[] = [];
    const original = process.stdout.write;

    // Override stdout.write — simplistic but sufficient for unit tests.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fakeWrite = (
        chunk: any,
        _encoding?: any,
        cb?: any,
    ): boolean => {
        const str = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
        chunks.push(str);
        if (cb) cb();
        return true;
    };

    process.stdout.write = fakeWrite as typeof process.stdout.write;
    try {
        fn();
    } finally {
        process.stdout.write = original;
    }

    return chunks;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('UsageLogger', () => {
    let logger: ReturnType<typeof createUsageLogger>;

    beforeEach(() => {
        logger = createUsageLogger();
    });

    // ── Logged fields ────────────────────────────────────────────────
    describe('log() records all required fields', () => {
        it('records timestamp as ISO 8601 string', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u1',
                    provider: 'openrouter',
                    model: 'gpt-4o',
                    prompt_tokens: 100,
                    completion_tokens: 50,
                    latency_ms: 1234,
                    cost_usd: 0.0042,
                });
            });

            assert.strictEqual(output.length, 1, 'exactly one log line written');
            const entry = JSON.parse(output[0]) as UsageLogEntry;
            assert.ok(typeof entry.timestamp === 'string', 'timestamp is string');
            assert.ok(
                !Number.isNaN(Date.parse(entry.timestamp)),
                `timestamp parses as date: ${entry.timestamp}`,
            );
        });

        it('records user_id', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'user-abc',
                    provider: 'litellm',
                    model: 'claude-3-sonnet',
                    prompt_tokens: 10,
                    completion_tokens: 20,
                    latency_ms: 500,
                    cost_usd: 0.001,
                });
            });
            const entry = JSON.parse(output[0]) as UsageLogEntry;
            assert.strictEqual(entry.user_id, 'user-abc');
        });

        it('records provider', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u2',
                    provider: 'openrouter',
                    model: 'gpt-4o',
                    prompt_tokens: 1,
                    completion_tokens: 1,
                    latency_ms: 1,
                    cost_usd: 0,
                });
            });
            const entry = JSON.parse(output[0]) as UsageLogEntry;
            assert.strictEqual(entry.provider, 'openrouter');
        });

        it('records model', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u3',
                    provider: 'litellm',
                    model: 'gemini-1.5-pro',
                    prompt_tokens: 0,
                    completion_tokens: 0,
                    latency_ms: 0,
                    cost_usd: 0,
                });
            });
            const entry = JSON.parse(output[0]) as UsageLogEntry;
            assert.strictEqual(entry.model, 'gemini-1.5-pro');
        });

        it('records prompt_tokens and completion_tokens', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u4',
                    provider: 'openrouter',
                    model: 'gpt-4o-mini',
                    prompt_tokens: 2500,
                    completion_tokens: 800,
                    latency_ms: 3200,
                    cost_usd: 0.03,
                });
            });
            const entry = JSON.parse(output[0]) as UsageLogEntry;
            assert.strictEqual(entry.prompt_tokens, 2500);
            assert.strictEqual(entry.completion_tokens, 800);
        });

        it('records latency_ms as a non-negative number', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u5',
                    provider: 'litellm',
                    model: 'claude-3-haiku',
                    prompt_tokens: 5,
                    completion_tokens: 3,
                    latency_ms: 0,
                    cost_usd: 0,
                });
            });
            const entry = JSON.parse(output[0]) as UsageLogEntry;
            assert.strictEqual(entry.latency_ms, 0);
            assert.ok(typeof entry.latency_ms === 'number' && entry.latency_ms >= 0);
        });

        it('records cost_usd as a non-negative number', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u6',
                    provider: 'openrouter',
                    model: 'gpt-4o',
                    prompt_tokens: 1000,
                    completion_tokens: 500,
                    latency_ms: 800,
                    cost_usd: 0.015,
                });
            });
            const entry = JSON.parse(output[0]) as UsageLogEntry;
            assert.strictEqual(entry.cost_usd, 0.015);
            assert.ok(typeof entry.cost_usd === 'number' && entry.cost_usd >= 0);
        });
    });

    // ── Structured output ────────────────────────────────────────────
    describe('output format', () => {
        it('emits each log entry as a single JSON line to stdout', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u7',
                    provider: 'openrouter',
                    model: 'gpt-4o',
                    prompt_tokens: 10,
                    completion_tokens: 10,
                    latency_ms: 100,
                    cost_usd: 0.001,
                });
            });

            assert.strictEqual(output.length, 1);
            const trimmed = output[0].trim();
            assert.ok(trimmed.startsWith('{'), 'starts with {');
            assert.ok(trimmed.endsWith('}'), 'ends with }');
            // Must parse cleanly
            assert.doesNotThrow(() => JSON.parse(trimmed));
        });

        it('emits each log entry on its own line (newline-delimited JSON)', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u8',
                    provider: 'litellm',
                    model: 'claude-3-sonnet',
                    prompt_tokens: 1,
                    completion_tokens: 1,
                    latency_ms: 1,
                    cost_usd: 0,
                });
                logger.log({
                    user_id: 'u9',
                    provider: 'openrouter',
                    model: 'gpt-4o-mini',
                    prompt_tokens: 2,
                    completion_tokens: 2,
                    latency_ms: 2,
                    cost_usd: 0,
                });
            });

            assert.strictEqual(output.length, 2, 'two lines emitted');
            JSON.parse(output[0]); // should not throw
            JSON.parse(output[1]); // should not throw
        });
    });

    // ── No content leakage ───────────────────────────────────────────
    describe('does NOT log prompt/response content', () => {
        it('rejects a log call that includes prompt content', () => {
            // The UsageLogInput type must not have room for content.
            // We ensure this via TypeScript's type system; at runtime
            // the logger should either ignore or reject extra keys.
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u10',
                    provider: 'openrouter',
                    model: 'gpt-4o',
                    prompt_tokens: 5,
                    completion_tokens: 5,
                    latency_ms: 5,
                    cost_usd: 0,
                    // @ts-expect-error — prompt field not in UsageLogInput
                    prompt: 'tell me a secret', // MUST NOT be logged
                });
            });

            const entry = JSON.parse(output[0]) as Record<string, unknown>;
            assert.ok(
                !('prompt' in entry),
                'prompt content must not appear in log output',
            );
            assert.ok(
                !('response' in entry),
                'response content must not appear in log output',
            );
            assert.ok(
                !('messages' in entry),
                'messages must not appear in log output',
            );
        });

        it('rejects a log call that includes response content', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u11',
                    provider: 'litellm',
                    model: 'claude-3-haiku',
                    prompt_tokens: 3,
                    completion_tokens: 7,
                    latency_ms: 42,
                    cost_usd: 0,
                    // @ts-expect-error — response field not in UsageLogInput
                    response: 'the secret is 42', // MUST NOT be logged
                });
            });

            const entry = JSON.parse(output[0]) as Record<string, unknown>;
            assert.ok(!('response' in entry));
        });

        it('only logs the metadata fields: timestamp, user_id, provider, model, tokens, latency, cost', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u12',
                    provider: 'openrouter',
                    model: 'gpt-4o',
                    prompt_tokens: 42,
                    completion_tokens: 7,
                    latency_ms: 999,
                    cost_usd: 0.01,
                });
            });

            const entry = JSON.parse(output[0]) as Record<string, unknown>;
            const allowedKeys = new Set([
                'timestamp',
                'user_id',
                'provider',
                'model',
                'prompt_tokens',
                'completion_tokens',
                'latency_ms',
                'cost_usd',
            ]);
            for (const key of Object.keys(entry)) {
                assert.ok(
                    allowedKeys.has(key),
                    `unexpected key "${key}" in log entry — only metadata allowed`,
                );
            }
        });
    });

    // ── Kubernetes / Docker compatibility ────────────────────────────
    describe('structured logging contract', () => {
        it('writes to stdout (not stderr)', () => {
            // We test stdout above via captureStdout.  This is an
            // explicit assertion that the DEFAULT output is stdout.
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u13',
                    provider: 'openrouter',
                    model: 'gpt-4o',
                    prompt_tokens: 1,
                    completion_tokens: 1,
                    latency_ms: 1,
                    cost_usd: 0,
                });
            });
            assert.strictEqual(output.length, 1, 'log entry written to stdout');
        });

        it('each log entry is a single JSON object per line (no pretty-print)', () => {
            const output = captureStdout(() => {
                logger.log({
                    user_id: 'u14',
                    provider: 'litellm',
                    model: 'gemini-1.5-flash',
                    prompt_tokens: 100,
                    completion_tokens: 50,
                    latency_ms: 200,
                    cost_usd: 0.005,
                });
            });

            const line = output[0].trim();
            // No newlines inside the JSON object itself
            assert.strictEqual(line.split('\n').length, 1, 'single-line JSON');
        });
    });
});
