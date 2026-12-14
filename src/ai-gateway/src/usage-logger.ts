/**
 * Usage logger — emits structured JSON to stdout (newline-delimited).
 *
 * Every log call writes one JSON line. No prompt or response content is
 * ever logged — only metadata: timestamp, user_id, provider, model,
 * token counts, latency, and cost.
 *
 * Traceability: System Design §9 "AI Gateway" — usage logging;
 *   NFR "audit logging".
 */

export interface UsageLogEntry {
    timestamp: string;
    user_id: string;
    provider: string;
    model: string;
    prompt_tokens: number;
    completion_tokens: number;
    latency_ms: number;
    cost_usd: number;
}

export type UsageLogInput = Omit<UsageLogEntry, 'timestamp'>;

export interface UsageLogger {
    log(input: UsageLogInput): void;
    /** Optional ring-buffer accessor for debug endpoints. */
    list?(): UsageLogEntry[];
}

// ---------------------------------------------------------------------------
// Stdout-only logger (for tests that don't need list())
// ---------------------------------------------------------------------------

class StdoutUsageLogger implements UsageLogger {
    log(input: UsageLogInput): void {
        const safe: UsageLogEntry = {
            timestamp: new Date().toISOString(),
            user_id: input.user_id,
            provider: input.provider,
            model: input.model,
            prompt_tokens: input.prompt_tokens,
            completion_tokens: input.completion_tokens,
            latency_ms: input.latency_ms,
            cost_usd: input.cost_usd,
        };
        process.stdout.write(JSON.stringify(safe) + '\n');
    }
}

export function createUsageLogger(): UsageLogger {
    return new StdoutUsageLogger();
}

// ---------------------------------------------------------------------------
// Buffered logger (for production /debug endpoint)
// ---------------------------------------------------------------------------

export class BufferedUsageLogger implements UsageLogger {
    private readonly capacity: number;
    private buffer: UsageLogEntry[] = [];

    constructor(capacity = 1000) {
        if (!Number.isInteger(capacity) || capacity <= 0) {
            throw new Error('BufferedUsageLogger capacity must be a positive integer');
        }
        this.capacity = capacity;
    }

    log(input: UsageLogInput): void {
        const entry: UsageLogEntry = {
            timestamp: new Date().toISOString(),
            user_id: input.user_id,
            provider: input.provider,
            model: input.model,
            prompt_tokens: input.prompt_tokens,
            completion_tokens: input.completion_tokens,
            latency_ms: input.latency_ms,
            cost_usd: input.cost_usd,
        };
        this.buffer.push(entry);
        if (this.buffer.length > this.capacity) {
            this.buffer = this.buffer.slice(-this.capacity);
        }
        process.stdout.write(JSON.stringify(entry) + '\n');
    }

    list(): UsageLogEntry[] {
        return [...this.buffer];
    }
}
