/**
 * AI Gateway — HTTP server.
 *
 * Exposes:
 *   POST /api/v1/chat/completions  — OpenAI-compatible proxy
 *   GET  /healthz                   — liveness check
 *
 * Routes to OpenRouter or LiteLLM based on the `x-ai-provider` header,
 * enforces per-user rate limiting, logs usage, and rejects requests to
 * non-allow-listed upstream hosts.
 *
 * Traceability: System Design §9 "AI Gateway".
 */

import http from 'node:http';
import type { ServerResponse, IncomingMessage } from 'node:http';
import { RateLimiter } from './rate-limiter.js';
import { createUsageLogger, type UsageLogger } from './usage-logger.js';
import { createAllowlistChecker, isAllowed, type AllowlistChecker } from './allowlist.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ChatMessage {
    role: string;
    content: string;
}

interface ChatCompletionRequest {
    model: string;
    messages: ChatMessage[];
    max_tokens?: number;
    temperature?: number;
    stream?: boolean;
}

interface GatewayOptions {
    env: NodeJS.ProcessEnv | Record<string, string | undefined>;
    /** Injectable for tests. Defaults to the global `fetch`. */
    fetchFn?: typeof fetch;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PROVIDER_URLS: Record<string, string> = {
    openrouter: 'https://api.openrouter.ai/api/v1/chat/completions',
    litellm: 'https://api.litellm.ai/v1/chat/completions',
};

function resolveApiKey(
    provider: string,
    env: Record<string, string | undefined>,
): string | null {
    if (provider === 'openrouter') return env.OPENROUTER_API_KEY ?? null;
    if (provider === 'litellm') return env.LITELLM_API_KEY ?? null;
    return null;
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            if (raw.trim() === '') {
                resolve({});
                return;
            }
            try {
                resolve(JSON.parse(raw));
            } catch (err) {
                reject(err);
            }
        });
        req.on('error', reject);
    });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
    if (res.headersSent) return;
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseChatRequest(body: unknown): { ok: true; value: ChatCompletionRequest } | { ok: false; error: string } {
    if (!isRecord(body)) return { ok: false, error: 'Body must be a JSON object' };
    const { model, messages } = body;
    if (typeof model !== 'string' || model.trim() === '') {
        return { ok: false, error: 'model is required' };
    }
    if (!Array.isArray(messages) || messages.length === 0) {
        return { ok: false, error: 'messages is required' };
    }
    for (const m of messages) {
        if (!isRecord(m) || typeof m.role !== 'string' || typeof m.content !== 'string') {
            return { ok: false, error: 'each message must have string role and content' };
        }
    }
    const value: ChatCompletionRequest = {
        model,
        messages: messages.map((m) => ({
            role: (m as Record<string, unknown>).role as string,
            content: (m as Record<string, unknown>).content as string,
        })),
        ...(body.max_tokens !== undefined ? { max_tokens: body.max_tokens as number } : {}),
        ...(body.temperature !== undefined ? { temperature: body.temperature as number } : {}),
        ...(body.stream !== undefined ? { stream: body.stream as boolean } : {}),
    };
    return { ok: true, value };
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createGateway(options: GatewayOptions): http.RequestListener {
    const { env, fetchFn = fetch } = options;
    const rateLimiter = new RateLimiter();
    const usageLogger: UsageLogger = createUsageLogger();
    const allowlistChecker: AllowlistChecker = createAllowlistChecker();

    return async (req, res) => {
        const url = req.url ?? '';

        // Health check
        if (req.method === 'GET' && url === '/healthz') {
            sendJson(res, 200, { status: 'ok' });
            return;
        }

        // Chat completions
        if (req.method === 'POST' && url === '/api/v1/chat/completions') {
            await handleChat(req, res, env, rateLimiter, usageLogger, allowlistChecker, fetchFn);
            return;
        }

        sendJson(res, 404, { error: 'Not found' });
    };
}

async function handleChat(
    req: IncomingMessage,
    res: ServerResponse,
    env: Record<string, string | undefined>,
    rateLimiter: RateLimiter,
    usageLogger: UsageLogger,
    allowlistChecker: AllowlistChecker,
    fetchFn: typeof fetch,
): Promise<void> {
    // ── Header validation ────────────────────────────────────────
    const provider = (req.headers['x-ai-provider'] as string | undefined)?.trim().toLowerCase();
    if (!provider || !(provider in PROVIDER_URLS)) {
        sendJson(res, 400, {
            error: provider
                ? `Unknown provider: ${provider}. Supported: openrouter, litellm`
                : 'Missing x-ai-provider header. Use: openrouter or litellm',
        });
        return;
    }

    const userId = (req.headers['x-sora-user-id'] as string | undefined)?.trim();
    if (!userId) {
        sendJson(res, 400, { error: 'Missing x-sora-user-id header' });
        return;
    }

    // ── Rate limit ───────────────────────────────────────────────
    const limit = rateLimiter.allow(userId);
    if (!limit.allowed) {
        res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
        sendJson(res, 429, { error: 'Rate limit exceeded' });
        return;
    }

    // ── Parse body ───────────────────────────────────────────────
    let rawBody: unknown;
    try {
        rawBody = await readJsonBody(req);
    } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' });
        return;
    }

    const parsed = parseChatRequest(rawBody);
    if (!parsed.ok) {
        sendJson(res, 400, { error: parsed.error });
        return;
    }
    const chat = parsed.value;

    // ── Upstream URL & allow-list check ──────────────────────────
    const upstreamUrl = PROVIDER_URLS[provider];
    if (!isAllowed(allowlistChecker, upstreamUrl)) {
        sendJson(res, 403, { error: 'Upstream host not allowed' });
        return;
    }

    // ── API key ──────────────────────────────────────────────────
    const apiKey = resolveApiKey(provider, env);
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
    };
    if (apiKey) {
        headers['Authorization'] = `Bearer ${apiKey}`;
    }

    // ── Proxy upstream ───────────────────────────────────────────
    const startedAt = Date.now();
    let upstreamRes: Response;
    try {
        upstreamRes = await fetchFn(upstreamUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(chat),
        });
    } catch (err) {
        const message = err instanceof Error ? err.message : 'Upstream unreachable';
        sendJson(res, 502, { error: message });
        return;
    }

    const latencyMs = Date.now() - startedAt;
    const upstreamBody = await upstreamRes.json().catch(() => null);

    if (!upstreamRes.ok) {
        const errorMsg =
            (isRecord(upstreamBody) && typeof upstreamBody.error === 'string')
                ? upstreamBody.error
                : (isRecord(upstreamBody) && isRecord(upstreamBody.error) && typeof upstreamBody.error.message === 'string')
                    ? upstreamBody.error.message
                    : `Upstream returned ${upstreamRes.status}`;
        sendJson(res, 502, { error: errorMsg });
        return;
    }

    // ── Usage logging ────────────────────────────────────────────
    const usage = (isRecord(upstreamBody) && isRecord(upstreamBody.usage))
        ? upstreamBody.usage as Record<string, unknown>
        : {};

    const promptTokens = typeof usage.prompt_tokens === 'number'
        ? usage.prompt_tokens
        : Number(usage.prompt_tokens ?? 0);
    const completionTokens = typeof usage.completion_tokens === 'number'
        ? usage.completion_tokens
        : Number(usage.completion_tokens ?? 0);

    usageLogger.log({
        user_id: userId,
        provider,
        model: chat.model,
        prompt_tokens: Number.isFinite(promptTokens) ? promptTokens : 0,
        completion_tokens: Number.isFinite(completionTokens) ? completionTokens : 0,
        latency_ms: latencyMs,
        cost_usd: 0,
    });

    // ── Respond ──────────────────────────────────────────────────
    sendJson(res, 200, upstreamBody);
}
