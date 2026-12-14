/**
 * AI Gateway service entrypoint.
 *
 * Boots a minimal HTTP server (no framework) exposing:
 *   - POST /v1/chat/completions  (OpenAI-compatible, proxied upstream)
 *   - GET  /v1/usage             (debug: recent usage records)
 *
 * Upstream routing and API keys come from the environment; see `resolveUpstream`.
 */

import http from 'node:http';
import { createRequestHandler, resolveUpstream } from './proxy.ts';
import { RateLimiter } from './rate-limiter.ts';
import { BufferedUsageLogger } from './usage-logger.ts';

const port = parseInt(process.env.PORT ?? '3001', 10);
const upstream = resolveUpstream(process.env);

const rateLimiter = new RateLimiter(
    parseInt(process.env.RATE_LIMIT_MAX ?? '30', 10),
    parseInt(process.env.RATE_LIMIT_WINDOW_MS ?? '60000', 10),
);

const usageLogger = new BufferedUsageLogger(
    parseInt(process.env.USAGE_BUFFER_SIZE ?? '1000', 10),
);

const promptPrice = Number(process.env.PROMPT_PRICE_PER_1K ?? 0);
const completionPrice = Number(process.env.COMPLETION_PRICE_PER_1K ?? 0);

const handler = createRequestHandler({
    upstream,
    rateLimiter,
    usageLogger,
    estimateCost: (_model, promptTokens, completionTokens) => {
        if (promptPrice === 0 && completionPrice === 0) return 0;
        return (
            (promptTokens / 1000) * promptPrice +
            (completionTokens / 1000) * completionPrice
        );
    },
});

const server = http.createServer(handler);

server.listen(port, () => {
    console.log(`AI Gateway listening on port ${port} -> ${upstream.url}`);
});