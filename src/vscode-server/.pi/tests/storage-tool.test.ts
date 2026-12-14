import assert from "node:assert";
import { existsSync, rmSync } from "node:fs";
import { describe, it, beforeEach, afterEach } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Model, Usage } from "@earendil-works/pi-ai";
import { WorkLogStorage, type WorkLogEntry, type RunMetricsInput } from "../lib/work-log.ts";
import storageToolExtension from "../extensions/storage-tool.ts";

const TELEMETRY_DIR = "/workspaces/Sora/.pi/telemetry";

interface GlobalMockState {
    calls: Array<{ method: string; args: unknown[] }>;
    appended: Array<Record<string, unknown>>;
    metrics: RunMetricsInput[];
    returns: {
        getLatestCheckpoint: WorkLogEntry | null;
        getRecentEntries: WorkLogEntry[];
    };
    lastStorage: WorkLogStorage | undefined;
}

interface MockHandlers {
    [key: string]: (event: unknown, ctx: ExtensionContext) => Promise<unknown>;
}

interface MockTool {
    name: string;
    execute: (...args: unknown[]) => Promise<unknown>;
}

let sessionCounter = 0;
let mockState: GlobalMockState;

const originalInit = WorkLogStorage.prototype.init;
const originalAppend = WorkLogStorage.prototype.append;
const originalGetLatestCheckpoint = WorkLogStorage.prototype.getLatestCheckpoint;
const originalGetRecentEntries = WorkLogStorage.prototype.getRecentEntries;
const originalRecordRunMetrics = WorkLogStorage.prototype.recordRunMetrics;
const originalClose = WorkLogStorage.prototype.close;

function installMocks(): void {
    WorkLogStorage.prototype.init = async function (this: WorkLogStorage) {
        mockState.calls.push({ method: "init", args: [] });
        mockState.lastStorage = this;
    };

    WorkLogStorage.prototype.append = async function (this: WorkLogStorage, entry: Record<string, unknown>) {
        mockState.calls.push({ method: "append", args: [entry] });
        mockState.appended.push(entry);
        return {
            ...entry,
            id: 1,
            sessionId: this.sessionId,
            timestamp: (entry.timestamp as number | undefined) ?? Date.now(),
        } as WorkLogEntry;
    };

    WorkLogStorage.prototype.getLatestCheckpoint = async function () {
        mockState.calls.push({ method: "getLatestCheckpoint", args: [] });
        return mockState.returns.getLatestCheckpoint;
    };

    WorkLogStorage.prototype.getRecentEntries = async function (limit?: number) {
        mockState.calls.push({ method: "getRecentEntries", args: [limit] });
        return mockState.returns.getRecentEntries;
    };

    WorkLogStorage.prototype.recordRunMetrics = async function (_metrics: RunMetricsInput) {
        // Mirror real implementation: compute total cost.
        const metrics = { ..._metrics };
        const totalCost =
            metrics.inputTokens * metrics.inputPrice +
            metrics.outputTokens * metrics.outputPrice +
            metrics.cacheReadTokens * metrics.cacheReadPrice +
            metrics.cacheWriteTokens * metrics.cacheWritePrice;
        mockState.calls.push({ method: "recordRunMetrics", args: [metrics] });
        mockState.metrics.push(metrics);
        return { ...metrics, totalCost };
    };

    WorkLogStorage.prototype.close = async function () {
        mockState.calls.push({ method: "close", args: [] });
    };
}

function restoreMocks(): void {
    WorkLogStorage.prototype.init = originalInit;
    WorkLogStorage.prototype.append = originalAppend;
    WorkLogStorage.prototype.getLatestCheckpoint = originalGetLatestCheckpoint;
    WorkLogStorage.prototype.getRecentEntries = originalGetRecentEntries;
    WorkLogStorage.prototype.recordRunMetrics = originalRecordRunMetrics;
    WorkLogStorage.prototype.close = originalClose;
}

function createMockPi(): ExtensionAPI & { handlers: MockHandlers; tools: MockTool[]; toolNames: string[]; events: string[] } {
    const handlers: MockHandlers = {};
    const tools: MockTool[] = [];
    const toolNames: string[] = [];
    const events: string[] = [];
    return {
        on: (event: string, fn: (event: unknown, ctx: ExtensionContext) => Promise<unknown>) => {
            events.push(event);
            const existing = handlers[event];
            handlers[event] = async (e, c) => {
                if (existing) await existing(e, c);
                return fn(e, c);
            };
        },
        registerTool: (tool: { name: string; execute: (...args: unknown[]) => Promise<unknown> }) => {
            toolNames.push(tool.name);
            tools.push({ name: tool.name, execute: tool.execute });
        },
        handlers,
        tools,
        toolNames,
        events,
    } as unknown as ExtensionAPI & { handlers: MockHandlers; tools: MockTool[]; toolNames: string[]; events: string[] };
}

function makeCtx(overrides?: Partial<ExtensionContext> & { sessionFile?: string }): ExtensionContext {
    const sessionId = `session-${++sessionCounter}`;
    const sessionFile = overrides?.sessionFile ?? `/workspaces/Sora/.pi/sessions/${sessionId}.json`;
    const notifications: Array<{ message: string; type?: "info" | "warning" | "error" }> = [];

    return {
        cwd: "/workspaces/Sora",
        ui: {
            notify: (message: string, type?: "info" | "warning" | "error") => {
                notifications.push({ message, type });
            },
        },
        sessionManager: {
            getSessionFile: () => sessionFile,
            getEntries: () => [],
        },
        modelRegistry: {
            find: () => undefined,
        },
        model: undefined,
        getContextUsage: () => undefined,
        ...overrides,
        _notifications: notifications,
    } as unknown as ExtensionContext;
}

function getNotifications(ctx: ExtensionContext): Array<{ message: string; type?: "info" | "warning" | "error" }> {
    return (ctx as unknown as { _notifications: Array<{ message: string; type?: "info" | "warning" | "error" }> })._notifications;
}

function makeUsage(overrides?: Partial<Usage> & { cost?: Usage["cost"] | null }): Usage {
    const usage = {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            total: 0,
        },
        ...overrides,
    };
    return usage as unknown as Usage;
}

function makeModel(costMultiplier = 1): Partial<Model<string>> {
    return {
        name: "Fancy Model",
        cost: {
            input: 1_000_000 * costMultiplier,
            output: 2_000_000 * costMultiplier,
            cacheRead: 100_000 * costMultiplier,
            cacheWrite: 200_000 * costMultiplier,
            total: 0,
        },
    } as Partial<Model<string>>;
}

describe("storageToolExtension", () => {
    beforeEach(() => {
        mockState = {
            calls: [],
            appended: [],
            metrics: [],
            returns: { getLatestCheckpoint: null, getRecentEntries: [] },
            lastStorage: undefined,
        };
        installMocks();
    });

    afterEach(() => {
        restoreMocks();
        if (existsSync(TELEMETRY_DIR)) {
            rmSync(TELEMETRY_DIR, { recursive: true, force: true });
        }
    });

    it("registers lifecycle hooks and both tools", () => {
        const pi = createMockPi();
        storageToolExtension(pi);

        assert.deepStrictEqual(pi.events, ["session_start", "agent_before_settle", "agent_settled"]);
        assert.deepStrictEqual(pi.toolNames, ["save_work_log", "load_work_state"]);
    });

    it("save_work_log appends an entry and reports the saved id", async () => {
        const pi = createMockPi();
        storageToolExtension(pi);
        const tool = pi.tools.find((t) => t.name === "save_work_log");
        assert.ok(tool);

        const ctx = makeCtx();
        const result = await tool!.execute(
            "call-1",
            {
                message: "checkpoint reached",
                level: "checkpoint",
                type: "checkpoint",
                metadata: { file: "foo.ts" },
                stateSnapshot: { cursor: 42 },
            },
            undefined,
            undefined,
            ctx,
        );

        const appendCalls = mockState.calls.filter((c) => c.method === "append");
        assert.strictEqual(appendCalls.length, 1);
        const appended = appendCalls[0].args[0] as Record<string, unknown>;
        assert.strictEqual(appended.message, "checkpoint reached");
        assert.strictEqual(appended.level, "checkpoint");
        assert.strictEqual(appended.type, "checkpoint");
        assert.deepStrictEqual(appended.metadata, { file: "foo.ts" });
        assert.deepStrictEqual(appended.stateSnapshot, { cursor: 42 });

        const text = (result as { content: Array<{ type: string; text: string }> }).content[0].text;
        assert.ok(text.includes("Saved work log entry"));
        assert.ok(text.includes("session-"));
    });

    it("load_work_state formats the latest checkpoint and recent entries", async () => {
        const pi = createMockPi();
        storageToolExtension(pi);
        const tool = pi.tools.find((t) => t.name === "load_work_state");
        assert.ok(tool);

        const checkpoint: WorkLogEntry = {
            id: 1,
            sessionId: "session-x",
            timestamp: 1_700_000_000_000,
            level: "checkpoint",
            type: "checkpoint",
            message: "last known good",
            stateSnapshot: { activeFile: "bar.ts" },
        };
        const recent: WorkLogEntry[] = [
            {
                id: 2,
                sessionId: "session-x",
                timestamp: 1_700_000_001_000,
                level: "info",
                type: "message",
                message: "later",
                metadata: { foo: 1 },
            },
        ];
        mockState.returns.getLatestCheckpoint = checkpoint;
        mockState.returns.getRecentEntries = recent;

        const ctx = makeCtx();
        const result = (await tool!.execute("call-1", { limit: 5, includeDetails: true }, undefined, undefined, ctx)) as {
            content: Array<{ type: string; text: string }>;
            details: { checkpoint: WorkLogEntry; recent: WorkLogEntry[] };
        };

        assert.ok(result.content[0].text.includes("# Resume Checkpoint"));
        assert.ok(result.content[0].text.includes("last known good"));
        assert.ok(result.content[0].text.includes("bar.ts"));
        assert.ok(result.content[0].text.includes("Recent entries (1)"));
        assert.ok(result.content[0].text.includes('metadata: {"foo":1}'));
        assert.strictEqual(result.details.checkpoint?.message, "last known good");
        assert.strictEqual(result.details.recent.length, 1);
    });

    it("session_start resume surfaces the checkpoint and appends a resume entry", async () => {
        const pi = createMockPi();
        storageToolExtension(pi);

        mockState.returns.getLatestCheckpoint = {
            id: 1,
            sessionId: "session-x",
            timestamp: 1_700_000_000_000,
            level: "checkpoint",
            type: "checkpoint",
            message: "resume here",
        };

        const ctx = makeCtx();
        await pi.handlers["session_start"]?.({ reason: "resume" }, ctx);

        const appendCalls = mockState.calls.filter((c) => c.method === "append");
        assert.strictEqual(appendCalls.length, 1);
        const appendedEntry = appendCalls[0].args[0] as Record<string, unknown>;
        assert.ok(String(appendedEntry.message).includes("Session resumed"));

        const notify = getNotifications(ctx).find((n) => n.message.includes("Resuming session"));
        assert.ok(notify);
        assert.strictEqual(notify!.type, "info");
    });

    it("session_start non-resume does nothing", async () => {
        const pi = createMockPi();
        storageToolExtension(pi);

        const ctx = makeCtx();
        await pi.handlers["session_start"]?.({ reason: "startup" }, ctx);

        assert.strictEqual(mockState.lastStorage, undefined);
        assert.strictEqual(mockState.calls.length, 0);
    });

    it("agent_before_settle persists an error entry on error outcome", async () => {
        const pi = createMockPi();
        storageToolExtension(pi);

        const ctx = makeCtx({
            getContextUsage: () => ({ inputTokens: 10, outputTokens: 5 } as unknown as NonNullable<ReturnType<ExtensionContext["getContextUsage"]>>),
        });

        await pi.handlers["agent_before_settle"]?.(
            {
                outcome: "error",
                continue: false,
                context: { pendingMessages: [{ role: "user" }] },
            } as unknown as Record<string, unknown>,
            ctx,
        );

        const appendCalls = mockState.calls.filter((c) => c.method === "append");
        assert.strictEqual(appendCalls.length, 1);
        const appended = appendCalls[0].args[0] as Record<string, unknown>;
        assert.strictEqual(appended.level, "error");
        assert.strictEqual(appended.type, "error");
        assert.strictEqual(appended.message, "Agent run ended with error outcome (possible provider/OpenRoute failure)");
        assert.deepStrictEqual((appended.metadata as Record<string, unknown>).outcome, "error");
        assert.deepStrictEqual((appended.stateSnapshot as Record<string, unknown>).continue, false);

        const notify = getNotifications(ctx).find((n) => n.message.includes("Work log saved"));
        assert.ok(notify);
        assert.strictEqual(notify!.type, "warning");
    });

    it("agent_before_settle ignores non-error outcomes", async () => {
        const pi = createMockPi();
        storageToolExtension(pi);

        const ctx = makeCtx();
        await pi.handlers["agent_before_settle"]?.(
            {
                outcome: "success",
                continue: true,
                context: { pendingMessages: [] },
            } as unknown as Record<string, unknown>,
            ctx,
        );

        assert.strictEqual(mockState.lastStorage, undefined);
        assert.strictEqual(mockState.calls.length, 0);
    });

    it("extractUsageEntries handles standalone usage entries and skips zero-token entries", async () => {
        const pi = createMockPi();
        storageToolExtension(pi);

        const usage = makeUsage({ input: 100, output: 50, totalTokens: 150 });
        const zeroUsage = makeUsage({ input: 0, output: 0, totalTokens: 0 });

        const entries = [
            {
                type: "usage",
                id: "usage-1",
                timestamp: "2024-01-01T00:00:00.000Z",
                provider: "openai",
                model: "gpt-4o",
                usage,
            },
            {
                type: "usage",
                id: "usage-zero",
                timestamp: "2024-01-01T00:00:00.000Z",
                provider: "openai",
                model: "gpt-4o",
                usage: zeroUsage,
            },
        ];

        const ctx = makeCtx({
            sessionManager: {
                getSessionFile: () => "/workspaces/Sora/.pi/sessions/s1.json",
                getEntries: () => entries as unknown as ReturnType<ExtensionContext["sessionManager"]["getEntries"]>,
            },
        } as Partial<ExtensionContext>);

        await pi.handlers["agent_settled"]?.({ aborted: false }, ctx);

        assert.strictEqual(mockState.metrics.length, 1);
        assert.strictEqual(mockState.metrics[0].entryId, "usage-1");
        assert.strictEqual(mockState.metrics[0].inputTokens, 100);
        assert.strictEqual(mockState.metrics[0].outputTokens, 50);
    });

    it("extractUsageEntries handles nested assistant message entries", async () => {
        const pi = createMockPi();
        storageToolExtension(pi);

        const entries = [
            {
                type: "message",
                id: "msg-1",
                timestamp: "2024-01-01T00:00:00.000Z",
                message: {
                    role: "assistant",
                    provider: "anthropic",
                    model: "claude-3-5-sonnet",
                    usage: makeUsage({ input: 200, output: 100, cacheRead: 10, cacheWrite: 5, totalTokens: 310 }),
                },
            },
            {
                type: "message",
                id: "msg-2",
                timestamp: "2024-01-01T00:00:00.000Z",
                message: {
                    role: "user",
                    content: "hi",
                },
            },
        ];

        const ctx = makeCtx({
            sessionManager: {
                getSessionFile: () => "/workspaces/Sora/.pi/sessions/s2.json",
                getEntries: () => entries as unknown as ReturnType<ExtensionContext["sessionManager"]["getEntries"]>,
            },
        } as Partial<ExtensionContext>);

        await pi.handlers["agent_settled"]?.({ aborted: false }, ctx);

        assert.strictEqual(mockState.metrics.length, 1);
        assert.strictEqual(mockState.metrics[0].entryId, "msg-1");
        assert.strictEqual(mockState.metrics[0].provider, "anthropic");
        assert.strictEqual(mockState.metrics[0].modelId, "claude-3-5-sonnet");
        assert.strictEqual(mockState.metrics[0].inputTokens, 200);
        assert.strictEqual(mockState.metrics[0].outputTokens, 100);
        assert.strictEqual(mockState.metrics[0].cacheReadTokens, 10);
        assert.strictEqual(mockState.metrics[0].cacheWriteTokens, 5);
    });

    it("perMillionToPerToken converts catalog costs to per-token prices", async () => {
        const pi = createMockPi();
        storageToolExtension(pi);

        const entries = [
            {
                type: "usage",
                id: "cost-1",
                timestamp: "2024-01-01T00:00:00.000Z",
                provider: "openai",
                model: "gpt-4o",
                usage: makeUsage({ input: 1_000_000, output: 1_000_000, totalTokens: 2_000_000, cost: null as unknown as undefined }),
            },
        ];

        const ctx = makeCtx({
            sessionManager: {
                getSessionFile: () => "/workspaces/Sora/.pi/sessions/s3.json",
                getEntries: () => entries as unknown as ReturnType<ExtensionContext["sessionManager"]["getEntries"]>,
            },
            modelRegistry: {
                find: (_provider: string, modelId: string) => {
                    if (modelId === "gpt-4o") {
                        return makeModel(2.5) as Model<string>;
                    }
                    return undefined;
                },
            } as unknown as ExtensionContext["modelRegistry"],
        } as Partial<ExtensionContext>);

        await pi.handlers["agent_settled"]?.({ aborted: false }, ctx);

        assert.strictEqual(mockState.metrics.length, 1);
        assert.strictEqual(mockState.metrics[0].inputPrice, 2.5);
        assert.strictEqual(mockState.metrics[0].outputPrice, 5);
        assert.strictEqual(mockState.metrics[0].cacheReadPrice, 0.25);
        assert.strictEqual(mockState.metrics[0].cacheWritePrice, 0.5);
    });

    it("uses provider-reported costs over catalog costs when available", async () => {
        const pi = createMockPi();
        storageToolExtension(pi);

        const usage = makeUsage({
            input: 1_000,
            output: 500,
            totalTokens: 1_500,
            cost: {
                input: 0.01,
                output: 0.02,
                cacheRead: 0.003,
                cacheWrite: 0.004,
                total: 0.034,
            },
        });

        const entries = [
            {
                type: "usage",
                id: "cost-2",
                timestamp: "2024-01-01T00:00:00.000Z",
                provider: "openai",
                model: "gpt-4o",
                usage,
            },
        ];

        const ctx = makeCtx({
            sessionManager: {
                getSessionFile: () => "/workspaces/Sora/.pi/sessions/s4.json",
                getEntries: () => entries as unknown as ReturnType<ExtensionContext["sessionManager"]["getEntries"]>,
            },
            modelRegistry: {
                find: () => makeModel(1) as Model<string>,
            } as unknown as ExtensionContext["modelRegistry"],
        } as Partial<ExtensionContext>);

        await pi.handlers["agent_settled"]?.({ aborted: false }, ctx);

        assert.strictEqual(mockState.metrics.length, 1);
        assert.strictEqual(mockState.metrics[0].inputPrice, 0.01 / 1_000);
        assert.strictEqual(mockState.metrics[0].outputPrice, 0.02 / 500);
    });

    it("closes storage after each hook and tool call", async () => {
        const pi = createMockPi();
        storageToolExtension(pi);

        const saveTool = pi.tools.find((t) => t.name === "save_work_log")!;
        const loadTool = pi.tools.find((t) => t.name === "load_work_state")!;

        const ctx = makeCtx();
        await saveTool.execute("call-1", { message: "x" }, undefined, undefined, ctx);
        assert.strictEqual(mockState.calls.filter((c) => c.method === "close").length, 1);

        await loadTool.execute("call-2", {}, undefined, undefined, ctx);
        assert.strictEqual(mockState.calls.filter((c) => c.method === "close").length, 2);
    });
});
