/**
 * Storage Tool Extension
 *
 * Makes agent work durable across OpenRoute / provider failures by saving work
 * logs to both a SQLite database and a human-readable log file, then lets the
 * agent resume from the last checkpoint.
 *
 * Tools:
 *   - save_work_log: manually persist a log entry / checkpoint.
 *   - load_work_state: retrieve the latest checkpoint plus recent entries.
 *
 * Hooks:
 *   - agent_before_settle with outcome "error" auto-saves an error entry.
 *   - agent_settled records per-run model usage metrics and cost.
 *   - session_start with reason "resume" surfaces the last checkpoint.
 */

import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import type { Usage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { WorkLogStorage, type LogLevel, type LogType } from "../lib/work-log.ts";

const BASE_DIR = "/workspaces/Sora/.pi/telemetry";
const FALLBACK_SESSION_ID = "default";

function getSessionId(ctx: ExtensionContext): string {
    const sessionFile = ctx.sessionManager.getSessionFile();
    if (!sessionFile) return FALLBACK_SESSION_ID;
    return path.basename(sessionFile, path.extname(sessionFile));
}

function getStorage(ctx: ExtensionContext): WorkLogStorage {
    return new WorkLogStorage({ sessionId: getSessionId(ctx), baseDir: BASE_DIR });
}

interface UsageEntryLike {
    type: "usage";
    id: string;
    timestamp: string;
    provider: string;
    model: string;
    usage: Usage;
}

/** Convert catalog prices (USD per 1M tokens) to per-token prices. */
function perMillionToPerToken(price: number): number {
    return price / 1_000_000;
}

function hasTokenUsage(usage: Usage): boolean {
    return (
        (usage.input ?? 0) +
        (usage.output ?? 0) +
        (usage.cacheRead ?? 0) +
        (usage.cacheWrite ?? 0)
    ) > 0;
}

/**
 * Extract usage records from session entries.
 *
 * Pi stores usage either as standalone `type: "usage"` entries or, more
 * commonly, nested inside `type: "message"` assistant entries. We normalize
 * both to a common shape so cost recording works regardless of the session
 * serialization format.
 */
function extractUsageEntries(entries: unknown[]): UsageEntryLike[] {
    const result: UsageEntryLike[] = [];

    for (const entry of entries) {
        if (!entry || typeof entry !== "object") continue;
        const e = entry as Record<string, unknown>;

        if (e.type === "usage") {
            const usage = e.usage as Usage | undefined;
            if (usage && hasTokenUsage(usage)) {
                result.push({
                    type: "usage",
                    id: String(e.id ?? crypto.randomUUID()),
                    timestamp: String(e.timestamp ?? new Date().toISOString()),
                    provider: String(e.provider ?? "unknown"),
                    model: String(e.model ?? "unknown"),
                    usage,
                });
            }
            continue;
        }

        if (e.type === "message") {
            const msg = e.message as Record<string, unknown> | undefined;
            if (!msg || msg.role !== "assistant") continue;

            const usage = msg.usage as Usage | undefined;
            if (usage && hasTokenUsage(usage)) {
                result.push({
                    type: "usage",
                    id: String(e.id ?? crypto.randomUUID()),
                    timestamp: String(e.timestamp ?? new Date().toISOString()),
                    provider: String(msg.provider ?? e.provider ?? "unknown"),
                    model: String(msg.model ?? e.model ?? "unknown"),
                    usage,
                });
            }
        }
    }

    return result;
}

function derivePerTokenPrices(usage: Usage, tokens: ReturnType<typeof extractTokenCounts>) {
    if (!usage.cost) return null;

    return {
        inputPrice: tokens.inputTokens > 0 ? usage.cost.input / tokens.inputTokens : 0,
        outputPrice: tokens.outputTokens > 0 ? usage.cost.output / tokens.outputTokens : 0,
        cacheReadPrice:
            tokens.cacheReadTokens > 0 ? usage.cost.cacheRead / tokens.cacheReadTokens : 0,
        cacheWritePrice:
            tokens.cacheWriteTokens > 0 ? usage.cost.cacheWrite / tokens.cacheWriteTokens : 0,
    };
}

function formatWorkState(
    checkpoint: import("../lib/work-log.ts").WorkLogEntry | null,
    recent: import("../lib/work-log.ts").WorkLogEntry[],
    includeDetails: boolean,
): string {
    const lines: string[] = [];

    if (checkpoint) {
        lines.push("# Resume Checkpoint");
        lines.push(`- Time: ${new Date(checkpoint.timestamp).toISOString()}`);
        lines.push(`- Message: ${checkpoint.message}`);
        if (checkpoint.stateSnapshot && Object.keys(checkpoint.stateSnapshot).length > 0) {
            lines.push("- State:");
            for (const [key, value] of Object.entries(checkpoint.stateSnapshot)) {
                lines.push(`  - ${key}: ${JSON.stringify(value)}`);
            }
        }
    } else {
        lines.push("# No checkpoint found");
    }

    lines.push("");
    lines.push(`# Recent entries (${recent.length})`);
    for (const entry of recent) {
        const time = new Date(entry.timestamp).toISOString();
        lines.push(`- [${time}] [${entry.level}] [${entry.type}] ${entry.message}`);
        if (includeDetails && entry.metadata && Object.keys(entry.metadata).length > 0) {
            lines.push(`  metadata: ${JSON.stringify(entry.metadata)}`);
        }
    }

    return lines.join("\n");
}

function extractTokenCounts(usage: Usage): {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
} {
    return {
        inputTokens: usage.input ?? 0,
        outputTokens: usage.output ?? 0,
        cacheReadTokens: usage.cacheRead ?? 0,
        cacheWriteTokens: usage.cacheWrite ?? 0,
    };
}

async function persistUsageMetrics(ctx: ExtensionContext, storage: WorkLogStorage): Promise<void> {
    const sessionId = getSessionId(ctx);
    const entries = ctx.sessionManager.getEntries();
    const usageEntries = extractUsageEntries(entries);

    for (const usageEntry of usageEntries) {
        const usage = usageEntry.usage;
        const tokenCounts = extractTokenCounts(usage);
        const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = tokenCounts;

        // Skip zero-token entries; nothing to bill.
        if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens === 0) continue;

        const model = ctx.modelRegistry.find(usageEntry.provider, usageEntry.model);
        const modelName = model?.name ?? usageEntry.model;
        const catalogCost = model?.cost;

        // Prefer provider-reported costs to derive exact per-token prices.
        // Fall back to catalog rates (already stored per 1M tokens).
        const derivedPrices = derivePerTokenPrices(usage, tokenCounts);
        const fallbackPrices = catalogCost
            ? {
                  inputPrice: perMillionToPerToken(catalogCost.input),
                  outputPrice: perMillionToPerToken(catalogCost.output),
                  cacheReadPrice: perMillionToPerToken(catalogCost.cacheRead),
                  cacheWritePrice: perMillionToPerToken(catalogCost.cacheWrite),
              }
            : null;

        await storage.recordRunMetrics({
            entryId: usageEntry.id,
            sessionId,
            timestamp: Date.parse(usageEntry.timestamp) || Date.now(),
            modelId: usageEntry.model,
            modelName,
            provider: usageEntry.provider,
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
            inputPrice: derivedPrices?.inputPrice ?? fallbackPrices?.inputPrice ?? 0,
            outputPrice: derivedPrices?.outputPrice ?? fallbackPrices?.outputPrice ?? 0,
            cacheReadPrice: derivedPrices?.cacheReadPrice ?? fallbackPrices?.cacheReadPrice ?? 0,
            cacheWritePrice: derivedPrices?.cacheWritePrice ?? fallbackPrices?.cacheWritePrice ?? 0,
        });
    }
}

export default function storageToolExtension(pi: ExtensionAPI) {
    // Surface the last checkpoint when Pi resumes a session.
    pi.on("session_start", async (event, ctx) => {
        if (event.reason !== "resume") return;

        const storage = getStorage(ctx);
        await storage.init();
        try {
            const checkpoint = await storage.getLatestCheckpoint();
            if (checkpoint) {
                ctx.ui.notify(
                    `Resuming session from checkpoint at ${new Date(checkpoint.timestamp).toISOString()}`,
                    "info",
                );
                await storage.append({
                    level: "info",
                    type: "resume",
                    message: `Session resumed. Last checkpoint: ${checkpoint.message}`,
                    metadata: { resumedAt: Date.now() },
                });
            }
        } finally {
            await storage.close();
        }
    });

    // Auto-persist error state when an agent run fails (e.g. OpenRoute error).
    pi.on("agent_before_settle", async (event, ctx) => {
        if (event.outcome !== "error") return;

        const storage = getStorage(ctx);
        await storage.init();
        try {
            const contextUsage = ctx.getContextUsage();
            await storage.append({
                level: "error",
                type: "error",
                message: "Agent run ended with error outcome (possible provider/OpenRoute failure)",
                metadata: {
                    outcome: event.outcome,
                    contextUsage,
                },
                stateSnapshot: {
                    continue: event.continue,
                    pendingMessages: event.context.pendingMessages.length,
                },
            });
            ctx.ui.notify("Work log saved due to agent error.", "warning");
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            ctx.ui.notify(`Storage tool failed to save error log: ${message}`, "error");
        } finally {
            await storage.close();
        }
    });

    // Record model usage and cost after each agent run settles.
    pi.on("agent_settled", async (_event, ctx) => {
        const storage = getStorage(ctx);
        await storage.init();
        try {
            await persistUsageMetrics(ctx, storage);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            ctx.ui.notify(`Storage tool failed to record run metrics: ${message}`, "error");
        } finally {
            await storage.close();
        }
    });

    // ---- save_work_log -------------------------------------------------------
    pi.registerTool({
        name: "save_work_log",
        label: "Save Work Log",
        description:
            "Persist a work log entry to the SQLite database and log file. Use level 'checkpoint' and include a stateSnapshot when you want to be able to resume from this point after a crash.",
        parameters: Type.Object({
            message: Type.String({ description: "Log message" }),
            level: Type.Optional(
                StringEnum(["debug", "info", "warn", "error", "checkpoint"] as const, {
                    description: "Log level",
                    default: "info",
                }),
            ),
            type: Type.Optional(
                StringEnum(
                    [
                        "message",
                        "tool_call",
                        "tool_result",
                        "error",
                        "checkpoint",
                        "resume",
                        "custom",
                    ] as const,
                    { description: "Entry type", default: "custom" },
                ),
            ),
            metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "Optional structured metadata" })),
            stateSnapshot: Type.Optional(
                Type.Record(Type.String(), Type.Unknown(), {
                    description: "Optional resumable state snapshot",
                }),
            ),
        }),

        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
            const storage = getStorage(ctx);
            await storage.init();
            try {
                const entry = await storage.append({
                    level: (params.level as LogLevel | undefined) ?? "info",
                    type: (params.type as LogType | undefined) ?? "custom",
                    message: params.message,
                    metadata: params.metadata,
                    stateSnapshot: params.stateSnapshot,
                });
                return {
                    content: [
                        { type: "text", text: `Saved work log entry ${entry.id} for session ${entry.sessionId}.` },
                    ],
                    details: { entry },
                };
            } finally {
                await storage.close();
            }
        },
    });

    // ---- load_work_state -----------------------------------------------------
    pi.registerTool({
        name: "load_work_state",
        label: "Load Work State",
        description:
            "Load the latest checkpoint and recent work log entries so the agent can resume work after a crash or provider error.",
        parameters: Type.Object({
            limit: Type.Optional(Type.Number({ description: "Number of recent entries to include", default: 20 })),
            includeDetails: Type.Optional(
                Type.Boolean({ description: "Include metadata for each recent entry", default: false }),
            ),
        }),

        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
            const storage = getStorage(ctx);
            await storage.init();
            try {
                const checkpoint = await storage.getLatestCheckpoint();
                const recent = await storage.getRecentEntries(params.limit ?? 20);
                const text = formatWorkState(checkpoint, recent, params.includeDetails ?? false);
                return {
                    content: [{ type: "text", text }],
                    details: { checkpoint, recent },
                };
            } finally {
                await storage.close();
            }
        },
    });
}
