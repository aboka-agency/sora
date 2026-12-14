/**
 * Assistant Chatbot service entrypoint.
 *
 * Exposes:
 *   - POST /chat  { question: string } → { answer, sql, results }
 *
 * Pipeline:
 *   1. Fetch schema context from Data Catalogue.
 *   2. Build LLM prompt with system instructions + schema + question.
 *   3. Send prompt to AI Gateway.
 *   4. Validate returned SQL + inject group filter.
 *   5. Execute against BigQuery.
 *   6. Return answer, SQL, and results.
 *
 * All external dependencies are injectable so tests can mock them.
 */

import http from 'node:http';
import type { SchemaTable, PromptInput } from './prompt-builder.js';
import { buildPrompt } from './prompt-builder.js';
import { validateAndInject } from './sql-validator.js';

// ---- public types ----

/** Default HTTP port for the Chatbt service (AI Gateway owns 3001). */
export const DEFAULT_PORT = 3002;

export interface ChatbotDeps {
    /** Fetch the full schema context from the Data Catalogue. */
    fetchCatalogue: () => Promise<SchemaTable[]>;
    /** Send system + user prompts to the AI Gateway, return raw LLM response text. */
    fetchLLM: (systemPrompt: string, userPrompt: string) => Promise<string>;
    /** Execute a validated SQL query against BigQuery, return result rows. */
    executeQuery: (sql: string) => Promise<Record<string, unknown>[]>;
}

export interface ChatResponse {
    answer: string;
    sql: string;
    results: Record<string, unknown>[];
}

// ---- pipeline ----

/**
 * Core chatbot pipeline. Pure function of (question + deps) → response.
 * Testable without any network calls by injecting mock deps.
 */
export async function handleChat(
    question: string,
    deps: ChatbotDeps,
): Promise<ChatResponse> {
    // 1. Fetch schema context
    let schemaContext: SchemaTable[];
    try {
        schemaContext = await deps.fetchCatalogue();
    } catch {
        return {
            answer: 'I am unable to access the Data Catalogue right now. Please try again later.',
            sql: '',
            results: [],
        };
    }

    // 2. Build prompt
    const promptInput: PromptInput = { question, schemaContext };
    const { systemPrompt, userPrompt } = buildPrompt(promptInput);

    // 3. Send to AI Gateway (LLM)
    let llmResponse: string;
    try {
        llmResponse = await deps.fetchLLM(systemPrompt, userPrompt);
    } catch {
        return {
            answer: 'I was unable to reach the AI service. Please try again later.',
            sql: '',
            results: [],
        };
    }

    // Parse LLM response — expect JSON with { sql, explanation }
    let sql: string;
    let explanation: string;
    try {
        const parsed = JSON.parse(llmResponse);
        sql = typeof parsed.sql === 'string' ? parsed.sql.trim() : '';
        explanation =
            typeof parsed.explanation === 'string'
                ? parsed.explanation
                : 'No explanation provided.';
    } catch {
        return {
            answer: 'The AI returned an unexpected response format. Please rephrase your question.',
            sql: llmResponse,
            results: [],
        };
    }

    if (sql === '') {
        return {
            answer: explanation || 'I could not generate a query for that question.',
            sql: '',
            results: [],
        };
    }

    // 4. Validate SQL + inject group filter
    const validation = validateAndInject(sql, schemaContext);
    if (!validation.valid) {
        return {
            answer: `I generated this SQL but it did not pass validation: ${validation.errors.join('; ')}`,
            sql,
            results: [],
        };
    }

    const safeSql = validation.sql!;

    // 5. Execute against BigQuery
    let results: Record<string, unknown>[];
    try {
        results = await deps.executeQuery(safeSql);
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
            answer: `The query failed to execute: ${message}`,
            sql: safeSql,
            results: [],
        };
    }

    // 6. Return
    return {
        answer: explanation,
        sql: safeSql,
        results,
    };
}

// ---- HTTP handler ----

/** Build the request body validation and response helpers. */
function parseRequestBody(req: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
        let body = '';
        req.on('data', (chunk: Buffer) => {
            body += chunk.toString();
            // Limit body size to 64 KB
            if (body.length > 65_536) {
                req.destroy();
                reject(new Error('Request body too large'));
            }
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(body));
            } catch {
                reject(new Error('Invalid JSON'));
            }
        });
        req.on('error', reject);
    });
}

function sendJson(
    res: http.ServerResponse,
    status: number,
    body: unknown,
): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

/**
 * Create an HTTP request handler for the chatbot service.
 *
 * @param deps — injectable external dependencies (catalogue, LLM, BigQuery).
 */
export function createChatHandler(deps: ChatbotDeps): http.RequestListener {
    return async (req, res) => {
        // Only POST /chat is supported
        if (req.method !== 'POST' || req.url !== '/chat') {
            return sendJson(res, 404, {
                ok: false,
                error: 'Not found. POST /chat is the only endpoint.',
            });
        }

        let body: unknown;
        try {
            body = await parseRequestBody(req);
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Bad request';
            return sendJson(res, 400, { ok: false, error: message });
        }

        if (
            body === null ||
            typeof body !== 'object' ||
            typeof (body as Record<string, unknown>).question !== 'string'
        ) {
            return sendJson(res, 400, {
                ok: false,
                error: 'Request body must include { question: string }.',
            });
        }

        const question = (body as { question: string }).question.trim();
        if (question === '') {
            return sendJson(res, 400, {
                ok: false,
                error: 'Question must not be empty.',
            });
        }

        try {
            const response = await handleChat(question, deps);
            sendJson(res, 200, { ok: true, data: response });
        } catch {
            sendJson(res, 500, {
                ok: false,
                error: 'Internal server error.',
            });
        }
    };
}

// ---- start ----

// Only start listening when run directly (not imported by tests)
if (process.argv[1] === new URL(import.meta.url).pathname) {
    const port = parseInt(process.env.PORT || String(DEFAULT_PORT), 10);

    // Production deps — read from environment
    const catalogueUrl =
        process.env.CATALOGUE_URL || 'http://localhost:3000/api/catalogue';

    const aiGatewayUrl =
        process.env.AI_GATEWAY_URL || 'http://localhost:8787/v1/chat/completions';

    const deps: ChatbotDeps = {
        fetchCatalogue: async () => {
            const res = await fetch(catalogueUrl);
            if (!res.ok) throw new Error(`Catalogue returned ${res.status}`);
            const json = (await res.json()) as {
                ok: boolean;
                data?: { models?: SchemaTable[]; sources?: SchemaTable[] };
            };
            if (!json.ok || !json.data) throw new Error('Catalogue response invalid');
            return [...(json.data.models ?? []), ...(json.data.sources ?? [])];
        },

        fetchLLM: async (systemPrompt, userPrompt) => {
            const res = await fetch(aiGatewayUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: process.env.LLM_MODEL || 'deepseek/deepseek-v4-pro',
                    messages: [
                        { role: 'system', content: systemPrompt },
                        { role: 'user', content: userPrompt },
                    ],
                }),
            });
            if (!res.ok) throw new Error(`AI Gateway returned ${res.status}`);
            const json = (await res.json()) as {
                choices?: { message?: { content?: string } }[];
            };
            const content = json.choices?.[0]?.message?.content;
            if (!content) throw new Error('AI Gateway response missing content');
            return content;
        },

        executeQuery: async (sql: string) => {
            // In production, use the BigQuery client library.
            // For now log and return an empty result set (real BigQuery integration
            // is tracked as a separate task).
            console.log('[chatbot] Would execute:', sql.slice(0, 200));
            return [];
        },
    };

    const handler = createChatHandler(deps);

    const server = http.createServer(handler);
    server.listen(port, () => {
        console.log(`Assistant Chatbot listening on port ${port}`);
    });
}
