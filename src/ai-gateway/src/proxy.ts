/**
 * AI Gateway proxy.
 *
 * Routes OpenAI-compatible `POST /v1/chat/completions` requests to OpenRouter
 * or LiteLLM, attaching the API key, enforcing per-user rate limits, logging
 * usage, and exposing a debug endpoint at `GET /v1/usage`.
 *
 * The handler is a dependency-injected factory so tests can supply a mock
 * `fetch` and fast rate limits without touching a real API key.
 */

import type http from 'node:http';
import type { UsageLogger, UsageLogInput } from './usage-logger.ts';
import { RateLimiter } from './rate-limiter.ts';

export interface UpstreamConfig {
    /** Full chat-completions URL for the upstream provider. */
    url: string;
    /** Bearer token attached as `Authorization`; `null` omits the header. */
    apiKey: string | null;
}

export interface ChatMessage {
    role: string;
    content: string;
}

export interface ChatRequest {
    model: string;
    messages: ChatMessage[];
    max_tokens?: number;
    temperature?: number;
    stream?: boolean;
}

export interface RequestHandlerOptions {
    upstream: UpstreamConfig;
    rateLimiter: RateLimiter;
    usageLogger: UsageLogger;
    /** Injectable for tests. Defaults to the global `fetch`. */
    fetchFn?: typeof fetch;
    /** Optional per-token cost calculation. Defaults to zero. */
    estimateCost?: (model: string, promptTokens: number, completionTokens: number) => number;
}

type ParseResult = { ok: true; value: ChatRequest } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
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

function parseChatRequest(body: unknown): ParseResult {
    if (!isRecord(body)) {
        return { ok: false, error: 'Body must be a JSON object' };
    }

    const { model, messages, max_tokens, temperature, stream } = body;

    if (typeof model !== 'string' || model.trim() === '') {
        return { ok: false, error: 'model is required and must be a non-empty string' };
    }
    if (!Array.isArray(messages) || messages.length === 0) {
        return { ok: false, error: 'messages is required and must be a non-empty array' };
    }
    for (const message of messages) {
        if (
            !isRecord(message) ||
            typeof message.role !== 'string' ||
            typeof message.content !== 'string'
        ) {
            return {
                ok: false,
                error: 'each message must be an object with string role and content',
            };
        }
    }
    if (max_tokens !== undefined && (typeof max_tokens !== 'number' || max_tokens < 0)) {
        return { ok: false, error: 'max_tokens must be a non-negative number' };
    }
    if (temperature !== undefined && (typeof temperature !== 'number' || temperature < 0)) {
        return { ok: false, error: 'temperature must be a non-negative number' };
    }
    if (stream !== undefined && typeof stream !== 'boolean') {
        return { ok: false, error: 'stream must be a boolean' };
    }

    const value: ChatRequest = {
        model,
        messages: messages.map((m) => ({
            role: (m as Record<string, unknown>).role as string,
            content: (m as Record<string, unknown>).content as string,
        })),
        ...(max_tokens !== undefined ? { max_tokens: max_tokens as number } : {}),
        ...(temperature !== undefined ? { temperature: temperature as number } : {}),
        ...(stream !== undefined ? { stream: stream as boolean } : {}),
    };

    return { ok: true, value };
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    if (res.headersSent) return;
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
}

/** Resolve the upstream target and API key from environment variables. */
export function resolveUpstream(env: NodeJS.ProcessEnv = process.env): UpstreamConfig {
    const apiKey = env.OPENROUTER_API_KEY ?? null;

    const litellmEndpoint = env.LITEELLM_ENDPOINT;
    if (litellmEndpoint) {
        const base = litellmEndpoint.replace(/\/+$/, '');
        return { url: `${base}/v1/chat/completions`, apiKey };
    }

    if (!apiKey) {
        throw new Error(
            'OPENROUTER_API_KEY is required when LITEELLM_ENDPOINT is not configured',
        );
    }
    return { url: 'https://openrouter.ai/api/v1/chat/completions', apiKey };
}

export function createRequestHandler(options: RequestHandlerOptions): http.RequestListener {
    return (req, res) => {
        const route = req.url ?? '';

        if (req.method === 'GET' && route === '/v1/usage') {
            const logger = options.usageLogger as UsageLogger & { list?: () => unknown[] };
            sendJson(res, 200, { ok: true, usage: logger.list?.() ?? [] });
            return;
        }

        if (req.method === 'POST' && route === '/v1/chat/completions') {
            handleChat(req, res, options).catch((err: unknown) => {
                const message =
                    err instanceof Error ? err.message : 'Internal server error';
                if (res.headersSent) {
                    res.destroy();
                } else {
                    sendJson(res, 500, { error: message });
                }
            });
            return;
        }

        sendJson(res, 404, { error: 'Not found' });
    };
}

async function handleChat(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    options: RequestHandlerOptions,
): Promise<void> {
    const startedAt = Date.now();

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

    const userId = resolveUserId(req);
    const limit = options.rateLimiter.allow(userId);
    if (!limit.allowed) {
        res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
        sendJson(res, 429, { error: 'Rate limit exceeded' });
        return;
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.upstream.apiKey) {
        headers.Authorization = `Bearer ${options.upstream.apiKey}`;
    }

    const upstreamBody: Record<string, unknown> = {
        model: chat.model,
        messages: chat.messages,
    };
    if (chat.max_tokens !== undefined) upstreamBody.max_tokens = chat.max_tokens;
    if (chat.temperature !== undefined) upstreamBody.temperature = chat.temperature;
    if (chat.stream) upstreamBody.stream = true;

    let upstream: Response;
    try {
        const doFetch = options.fetchFn ?? fetch;
        upstream = await doFetch(options.upstream.url, {
            method: 'POST',
            headers,
            body: JSON.stringify(upstreamBody),
        });
    } catch {
        sendJson(res, 502, { error: 'Upstream request failed' });
        return;
    }

    const latencyMs = Date.now() - startedAt;

    if (chat.stream) {
        await streamUpstreamResponse(res, upstream);
        options.usageLogger.log({
            user_id: userId,
            provider: 'openrouter',
            model: chat.model,
            prompt_tokens: 0,
            completion_tokens: 0,
            latency_ms: latencyMs,
            cost_usd: 0,
        });
        return;
    }

    if (!upstream.ok) {
        sendJson(res, 502, { error: sanitizeUpstreamError(await readUpstreamBody(upstream)) });
        return;
    }

    const data = await readUpstreamBody(upstream);
    if (!isRecord(data)) {
        sendJson(res, 502, { error: 'Invalid upstream response' });
        return;
    }

    const usage = isRecord(data.usage) ? data.usage : {};
    const promptTokens = readTokenCount(usage.prompt_tokens);
    const completionTokens = readTokenCount(usage.completion_tokens);
    const costUsd =
        options.estimateCost?.(chat.model, promptTokens, completionTokens) ?? 0;

    options.usageLogger.log({
        user_id: userId,
        provider: 'openrouter',
        model: chat.model,
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        latency_ms: latencyMs,
        cost_usd: costUsd,
    });

    sendJson(res, 200, data);
}

function resolveUserId(req: http.IncomingMessage): string {
    const header = req.headers['x-user-id'];
    if (typeof header === 'string' && header.trim() !== '') return header.trim();
    return 'anonymous';
}

function readTokenCount(value: unknown): number {
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

async function readUpstreamBody(response: Response): Promise<unknown> {
    const text = await response.text();
    if (text.trim() === '') return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function sanitizeUpstreamError(body: unknown): string {
    if (isRecord(body) && 'error' in body) {
        const error = body.error;
        if (isRecord(error) && typeof error.message === 'string') return error.message;
        if (typeof error === 'string') return error;
    }
    return 'Upstream error';
}

async function streamUpstreamResponse(
    res: http.ServerResponse,
    upstream: Response,
): Promise<void> {
    res.statusCode = upstream.status;
    res.setHeader(
        'Content-Type',
        upstream.headers.get('content-type') ?? 'text/event-stream',
    );
    if (upstream.body) {
        for await (const chunk of upstream.body) {
            res.write(chunk);
        }
    }
    res.end();
}