/**
 * allowlist.test.ts — Red-phase tests for egress enforcement.
 *
 * Imports from `./allowlist.js` which does **not** exist yet (T58).
 *
 * Traceability: System Design §9 "AI Gateway" —
 *   "blocks any non-allow-listed destination" +
 *   NFR "No direct AI internet access" via NetworkPolicy + allow-list.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// ── Module under test (does not exist yet) ──────────────────────────
import { isAllowed, createAllowlistChecker } from './allowlist.js';
// ────────────────────────────────────────────────────────────────────

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AI Gateway egress allow-list', () => {
    describe('default allow-list (no env override)', () => {
        let checker: ReturnType<typeof createAllowlistChecker>;

        beforeEach(() => {
            delete process.env.ALLOWED_UPSTREAM_HOSTS;
            checker = createAllowlistChecker();
        });

        afterEach(() => {
            delete process.env.ALLOWED_UPSTREAM_HOSTS;
        });

        // ── Allowed hosts ───────────────────────────────────────────
        it('allows requests to api.openrouter.ai', () => {
            const result = isAllowed(checker, 'https://api.openrouter.ai/api/v1/chat/completions');
            assert.strictEqual(result, true);
        });

        it('allows requests to api.openrouter.ai on any path', () => {
            const result = isAllowed(checker, 'https://api.openrouter.ai/anything/else');
            assert.strictEqual(result, true);
        });

        it('allows requests to api.litellm.ai', () => {
            const result = isAllowed(checker, 'https://api.litellm.ai/v1/chat/completions');
            assert.strictEqual(result, true);
        });

        // ── Blocked hosts ───────────────────────────────────────────
        it('rejects api.openai.com', () => {
            const result = isAllowed(checker, 'https://api.openai.com/v1/chat/completions');
            assert.strictEqual(result, false);
        });

        it('rejects evil.example.com', () => {
            const result = isAllowed(checker, 'https://evil.example.com/exfiltrate');
            assert.strictEqual(result, false);
        });

        it('rejects arbitrary internal-looking hosts', () => {
            const result = isAllowed(checker, 'http://169.254.169.254/latest/meta-data');
            assert.strictEqual(result, false);
        });

        it('rejects empty string URL', () => {
            const result = isAllowed(checker, '');
            assert.strictEqual(result, false);
        });
    });

    describe('configurable via ALLOWED_UPSTREAM_HOSTS', () => {
        afterEach(() => {
            delete process.env.ALLOWED_UPSTREAM_HOSTS;
        });

        it('adds custom hosts from the env var', () => {
            process.env.ALLOWED_UPSTREAM_HOSTS = 'api.openrouter.ai,api.litellm.ai,custom.llm.internal';
            const checker = createAllowlistChecker();

            assert.strictEqual(
                isAllowed(checker, 'https://api.openrouter.ai/chat'),
                true,
                'openrouter still allowed',
            );
            assert.strictEqual(
                isAllowed(checker, 'https://api.litellm.ai/chat'),
                true,
                'litellm still allowed',
            );
            assert.strictEqual(
                isAllowed(checker, 'https://custom.llm.internal/v1'),
                true,
                'custom host allowed',
            );
            assert.strictEqual(
                isAllowed(checker, 'https://api.openai.com/v1'),
                false,
                'unlisted host still blocked',
            );
        });

        it('replaces defaults when env var is set', () => {
            process.env.ALLOWED_UPSTREAM_HOSTS = 'only-this.one';
            const checker = createAllowlistChecker();

            assert.strictEqual(
                isAllowed(checker, 'https://only-this.one/path'),
                true,
            );
            assert.strictEqual(
                isAllowed(checker, 'https://api.openrouter.ai/chat'),
                false,
                'openrouter removed from allow-list',
            );
            assert.strictEqual(
                isAllowed(checker, 'https://api.litellm.ai/chat'),
                false,
                'litellm removed from allow-list',
            );
        });

        it('trims whitespace from comma-separated entries', () => {
            process.env.ALLOWED_UPSTREAM_HOSTS = '  api.openrouter.ai , api.litellm.ai  ';
            const checker = createAllowlistChecker();

            assert.strictEqual(
                isAllowed(checker, 'https://api.openrouter.ai/chat'),
                true,
            );
            assert.strictEqual(
                isAllowed(checker, 'https://api.litellm.ai/chat'),
                true,
            );
        });

        it('ignores empty entries in the list', () => {
            process.env.ALLOWED_UPSTREAM_HOSTS = 'api.openrouter.ai,,,api.litellm.ai';
            const checker = createAllowlistChecker();

            assert.strictEqual(
                isAllowed(checker, 'https://api.openrouter.ai/chat'),
                true,
            );
            assert.strictEqual(
                isAllowed(checker, 'https://api.litellm.ai/chat'),
                true,
            );
        });
    });
});

// End-to-end style assertion: the gateway must reject non-allow-listed
// hosts with 403 (tested via the gateway integration tests; this module
// only covers the pure-function allow-list check).
describe('AI Gateway contract — rejected hosts return 403', () => {
    it('isAllowed returns false → caller must respond 403', () => {
        // This test encodes the *contract*: when isAllowed returns false
        // the gateway MUST respond 403.  The gateway smoke test (separate
        // suite) closes the loop.
        const checker = createAllowlistChecker();
        assert.strictEqual(
            isAllowed(checker, 'https://evil.example.com'),
            false,
            'evil host not allowed',
        );
        // The 403 response is asserted in gateway integration; here we
        // just confirm the pure function behaves correctly.
    });
});
