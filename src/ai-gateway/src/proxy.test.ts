import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { Server } from 'node:http';
import { createRequestHandler } from './proxy.ts';
import { RateLimiter } from './rate-limiter.ts';
import { BufferedUsageLogger } from './usage-logger.ts';

const UPSTREAM_URL = 'https://openrouter.ai/api/v1/chat/completions';

type FetchImpl = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

interface StartedGateway {
    url: string;
    limiter: RateLimiter;
    logger: BufferedUsageLogger;
    server: Server;
}

// Module-level mock for the *upstream* call only. The test's own requests to the
// gateway use the untouched global `fetch`; the handler is built with an
// injected `fetchFn` that delegates to this variable so each test can override it.
let fetchImpl: FetchImpl;

beforeEach(() => {
    fetchImpl = async () =>
        jsonResponse(200, {
            id: 'chatcmpl-1',
            choices: [{ message: { role: 'assistant', content: 'pong' } }],
            usage: { prompt_tokens: 3, completion_tokens: 5 },
        });
});

afterEach(() => {
    fetchImpl = async () => {
        throw new Error('fetchImpl not restored');
    };
});

async function startGateway(rateLimit = 30): Promise<StartedGateway> {
    const limiter = new RateLimiter(rateLimit, 60_000);
    const logger = new BufferedUsageLogger();
    const server = http.createServer(
        createRequestHandler({
            upstream: { url: UPSTREAM_URL, apiKey: 'test-api-key' },
            rateLimiter: limiter,
            usageLogger: logger,
            fetchFn: (url, init) => fetchImpl(url, init),
        }),
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    return { url: `http://127.0.0.1:${address.port}`, limiter, logger, server };
}

async function closeGateway(gateway: StartedGateway): Promise<void> {
    await new Promise<void>((resolve, reject) =>
        gateway.server.close((err) => (err ? reject(err) : resolve())),
    );
}

function postChat(baseUrl: string, body: unknown, userId?: string): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (userId) headers['x-user-id'] = userId;
    return fetch(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
    });
}

const chatBody = {
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: 'hello' }],
};

describe('AI Gateway proxy', () => {
    describe('POST /v1/chat/completions', () => {
        it('forwards a valid request upstream and returns the response', async () => {
            const gateway = await startGateway();
            try {
                const seen: Array<{ url: string; init?: RequestInit }> = [];
                fetchImpl = async (url, init) => {
                    seen.push({ url: String(url), init });
                    return jsonResponse(200, {
                        id: 'chatcmpl-1',
                        choices: [{ message: { role: 'assistant', content: 'pong' } }],
                        usage: { prompt_tokens: 3, completion_tokens: 5 },
                    });
                };

                const res = await postChat(
                    gateway.url,
                    { ...chatBody, temperature: 0.2 },
                    'user-1',
                );

                assert.strictEqual(res.status, 200);
                const body = (await res.json()) as {
                    choices: Array<{ message: { content: string } }>;
                };
                assert.strictEqual(body.choices[0].message.content, 'pong');

                assert.strictEqual(seen.length, 1, 'upstream fetched once');
                assert.strictEqual(seen[0].url, UPSTREAM_URL);
                const init = seen[0].init;
                assert.ok(init, 'upstream fetch should include init');
                assert.strictEqual(
                    (init.headers as Record<string, string>).Authorization,
                    'Bearer test-api-key',
                );
                const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
                assert.strictEqual(sent.model, 'gpt-4o-mini');
                assert.strictEqual(sent.temperature, 0.2);
            } finally {
                await closeGateway(gateway);
            }
        });

        it('logs usage after a successful request', async () => {
            const gateway = await startGateway();
            try {
                const res = await postChat(gateway.url, chatBody, 'user-7');
                assert.strictEqual(res.status, 200);

                const entries = gateway.logger.list();
                assert.strictEqual(entries.length, 1);
                const entry = entries[0];
                assert.strictEqual(entry.user_id, 'user-7');
                assert.strictEqual(entry.model, 'gpt-4o-mini');
                assert.strictEqual(entry.prompt_tokens, 3);
                assert.strictEqual(entry.completion_tokens, 5);
                assert.strictEqual(entry.cost_usd, 0);
                assert.ok(typeof entry.latency_ms === 'number' && entry.latency_ms >= 0);
                assert.ok(
                    typeof entry.timestamp === 'string' && entry.timestamp.length > 0,
                );

                const usageRes = await fetch(`${gateway.url}/v1/usage`);
                assert.strictEqual(usageRes.status, 200);
                const usageBody = (await usageRes.json()) as {
                    ok: boolean;
                    usage: Array<{ user_id: string }>;
                };
                assert.strictEqual(usageBody.ok, true);
                assert.strictEqual(usageBody.usage.length, 1);
                assert.strictEqual(usageBody.usage[0].user_id, 'user-7');
            } finally {
                await closeGateway(gateway);
            }
        });

        it('returns 429 with Retry-After when the rate limit is exceeded', async () => {
            const gateway = await startGateway(1);
            try {
                const first = await postChat(gateway.url, chatBody, 'user-9');
                assert.strictEqual(first.status, 200);

                const second = await postChat(gateway.url, chatBody, 'user-9');
                assert.strictEqual(second.status, 429);
                const retryAfter = second.headers.get('retry-after');
                assert.ok(retryAfter, 'Retry-After header present');
                const seconds = Number(retryAfter);
                assert.ok(Number.isInteger(seconds) && seconds >= 1);

                const body = (await second.json()) as { error: string };
                assert.strictEqual(body.error, 'Rate limit exceeded');

                // Only the first (allowed) request should be logged.
                assert.strictEqual(gateway.logger.list().length, 1);
            } finally {
                await closeGateway(gateway);
            }
        });

        it('returns 502 with a sanitized error when the upstream call fails', async () => {
            const gateway = await startGateway();
            try {
                fetchImpl = async () => {
                    throw new Error('ECONNREFUSED 127.0.0.1:4000');
                };

                const res = await postChat(gateway.url, chatBody);
                assert.strictEqual(res.status, 502);
                const body = (await res.json()) as { error: string };
                assert.strictEqual(body.error, 'Upstream request failed');
                assert.ok(
                    !body.error.includes('ECONNREFUSED'),
                    'internal error details must not leak',
                );
            } finally {
                await closeGateway(gateway);
            }
        });

        it('returns 502 with an upstream error message without leaking internals', async () => {
            const gateway = await startGateway();
            try {
                fetchImpl = async () =>
                    jsonResponse(503, {
                        error: { message: 'upstream is overloaded', code: 'overloaded' },
                    });

                const res = await postChat(gateway.url, chatBody);
                assert.strictEqual(res.status, 502);
                const body = (await res.json()) as { error: string };
                assert.strictEqual(body.error, 'upstream is overloaded');
            } finally {
                await closeGateway(gateway);
            }
        });
    });
});