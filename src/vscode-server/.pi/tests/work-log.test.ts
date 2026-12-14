import assert from "node:assert";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { WorkLogStorage } from "../lib/work-log.ts";

function makeTempDir(): string {
    return mkdtempSync(join(tmpdir(), "work-log-test-"));
}

describe("WorkLogStorage", () => {
    it("appends and retrieves entries", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "test-session", baseDir: dir });
            await storage.append({
                level: "info",
                type: "message",
                message: "first entry",
                metadata: { tool: "read" },
            });
            await storage.append({
                level: "checkpoint",
                type: "checkpoint",
                message: "checkpoint one",
                stateSnapshot: { activeFile: "a.ts" },
            });

            const recent = await storage.getRecentEntries(10);
            assert.strictEqual(recent.length, 2);
            assert.strictEqual(recent[0].message, "checkpoint one");
            assert.strictEqual(recent[0].stateSnapshot?.activeFile, "a.ts");
            assert.strictEqual(recent[1].metadata?.tool, "read");

            const checkpoint = await storage.getLatestCheckpoint();
            assert.ok(checkpoint);
            assert.strictEqual(checkpoint.message, "checkpoint one");

            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("filters entries by timestamp", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "test-session", baseDir: dir });
            await storage.append({ level: "info", type: "message", message: "old", timestamp: 1_000 });
            await storage.append({ level: "info", type: "message", message: "new", timestamp: 3_000 });

            const since = await storage.getEntriesSince(2_000);
            assert.strictEqual(since.length, 1);
            assert.strictEqual(since[0].message, "new");

            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("writes human-readable lines to the log file", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "test-session", baseDir: dir });
            await storage.append({ level: "error", type: "error", message: "OpenRoute timeout" });
            const text = await readFile(storage.logFilePath, "utf-8");
            assert.ok(text.includes("OpenRoute timeout"));
            assert.ok(text.includes("[error]"));
            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("throws when baseDir cannot become a directory", async () => {
        const dir = makeTempDir();
        try {
            const filePath = join(dir, "not-a-directory");
            writeFileSync(filePath, "");
            const storage = new WorkLogStorage({
                sessionId: "test-session",
                baseDir: filePath,
            });
            await assert.rejects(storage.init(), /ENOTDIR|not a directory/i);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("throws on append and recordRunMetrics after close", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "closed-session", baseDir: dir });
            await storage.init();
            await storage.close();

            await assert.rejects(
                storage.append({ level: "info", type: "message", message: "too late" }),
                /closed/i,
            );
            await assert.rejects(
                storage.recordRunMetrics({
                    entryId: "entry-closed",
                    sessionId: "closed-session",
                    timestamp: Date.now(),
                    modelId: "model-a",
                    provider: "provider-a",
                    inputTokens: 1,
                    outputTokens: 0,
                    cacheReadTokens: 0,
                    cacheWriteTokens: 0,
                    inputPrice: 0,
                    outputPrice: 0,
                    cacheReadPrice: 0,
                    cacheWritePrice: 0,
                }),
                /closed/i,
            );
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("handles read-only database gracefully", async () => {
        const dir = makeTempDir();
        try {
            const writable = new WorkLogStorage({ sessionId: "ro-session", baseDir: dir });
            await writable.init();
            await writable.close();
            chmodSync(writable.dbPath, 0o444);

            const storage = new WorkLogStorage({ sessionId: "ro-session", baseDir: dir });
            // append logs the failure internally and does not throw.
            const entry = await storage.append({
                level: "info",
                type: "message",
                message: "read-only append",
            });
            assert.strictEqual(entry.message, "read-only append");

            // recordRunMetrics surfaces the write failure.
            await assert.rejects(
                storage.recordRunMetrics({
                    entryId: "entry-ro",
                    sessionId: "ro-session",
                    timestamp: Date.now(),
                    modelId: "model-a",
                    provider: "provider-a",
                    inputTokens: 1,
                    outputTokens: 0,
                    cacheReadTokens: 0,
                    cacheWriteTokens: 0,
                    inputPrice: 0,
                    outputPrice: 0,
                    cacheReadPrice: 0,
                    cacheWritePrice: 0,
                }),
                /readonly/i,
            );

            // Reads still return safe defaults.
            assert.strictEqual(await storage.getSessionCost("ro-session"), 0);
            assert.deepStrictEqual(await storage.getSessionMetrics("ro-session"), []);

            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("is idempotent and safe to close multiple times", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "idempotent-session", baseDir: dir });
            await storage.init();
            await storage.close();
            await storage.close();
            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("returns safe defaults when run_metrics queries fail", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "missing-table-session", baseDir: dir });
            await storage.init();
            const db = new DatabaseSync(storage.dbPath);
            db.exec("DROP TABLE run_metrics");
            db.close();

            assert.strictEqual(await storage.getSessionCost("missing-table-session"), 0);
            assert.deepStrictEqual(await storage.getSessionMetrics("missing-table-session"), []);

            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("logs failures during close", async () => {
        const dir = makeTempDir();
        const storage = new WorkLogStorage({ sessionId: "close-fail-session", baseDir: dir });
        await storage.init();

        const originalClose = DatabaseSync.prototype.close;
        DatabaseSync.prototype.close = function () {
            throw new Error("close exploded");
        };
        try {
            await storage.close();
        } finally {
            DatabaseSync.prototype.close = originalClose;
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("creates database and log file on init", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "test-session", baseDir: dir });
            await storage.init();
            assert.ok(existsSync(storage.dbPath), "SQLite DB should exist after init");
            assert.ok(existsSync(storage.logFilePath), "log file should exist after init");
            const text = await readFile(storage.logFilePath, "utf-8");
            assert.ok(text.includes("Storage initialized"));
            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("returns checkpoints newest-first", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "test-session", baseDir: dir });
            const now = Date.now();
            await storage.append({
                level: "checkpoint",
                type: "checkpoint",
                message: "older checkpoint",
                timestamp: now - 1000,
                stateSnapshot: { version: 1 },
            });
            await storage.append({
                level: "info",
                type: "message",
                message: "noise",
                timestamp: now - 500,
            });
            await storage.append({
                level: "checkpoint",
                type: "checkpoint",
                message: "newer checkpoint",
                timestamp: now,
                stateSnapshot: { version: 2 },
            });

            const latest = await storage.getLatestCheckpoint();
            assert.ok(latest);
            assert.strictEqual(latest.message, "newer checkpoint");
            assert.strictEqual(latest.stateSnapshot?.version, 2);

            const recent = await storage.getRecentEntries(10);
            const checkpointMessages = recent
                .filter((entry) => entry.type === "checkpoint")
                .map((entry) => entry.message);
            assert.deepStrictEqual(checkpointMessages, ["newer checkpoint", "older checkpoint"]);

            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("returns recent entries sorted newest-first", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "test-session", baseDir: dir });
            const now = Date.now();
            await storage.append({ level: "info", type: "message", message: "oldest", timestamp: now - 20 });
            await storage.append({ level: "info", type: "message", message: "middle", timestamp: now - 10 });
            await storage.append({ level: "info", type: "message", message: "newest", timestamp: now });

            const recent = await storage.getRecentEntries(2);
            assert.strictEqual(recent.length, 2);
            assert.deepStrictEqual(recent.map((entry) => entry.message), ["newest", "middle"]);

            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("Run metrics", () => {
    it("records run metrics and calculates total cost", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "metrics-session", baseDir: dir });
            await storage.recordRunMetrics({
                entryId: "entry-1",
                sessionId: "metrics-session",
                timestamp: Date.now(),
                modelId: "gpt-4o",
                modelName: "GPT-4o",
                provider: "openai",
                inputTokens: 100,
                outputTokens: 50,
                cacheReadTokens: 10,
                cacheWriteTokens: 5,
                inputPrice: 0.000005,
                outputPrice: 0.000015,
                cacheReadPrice: 0.000001,
                cacheWritePrice: 0.000002,
            });

            const cost = await storage.getSessionCost("metrics-session");
            const expected =
                100 * 0.000005 +
                50 * 0.000015 +
                10 * 0.000001 +
                5 * 0.000002;
            assert.strictEqual(cost, expected);

            const metrics = await storage.getSessionMetrics("metrics-session");
            assert.strictEqual(metrics.length, 1);
            assert.strictEqual(metrics[0].modelId, "gpt-4o");
            assert.strictEqual(metrics[0].modelName, "GPT-4o");
            assert.strictEqual(metrics[0].totalCost, expected);

            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("ignores duplicate entry ids", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "dup-session", baseDir: dir });
            const metrics = {
                entryId: "entry-dup",
                sessionId: "dup-session",
                timestamp: Date.now(),
                modelId: "model-a",
                provider: "provider-a",
                inputTokens: 10,
                outputTokens: 5,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                inputPrice: 0.000001,
                outputPrice: 0.000002,
                cacheReadPrice: 0,
                cacheWritePrice: 0,
            };
            await storage.recordRunMetrics(metrics);
            await storage.recordRunMetrics(metrics);

            const cost = await storage.getSessionCost("dup-session");
            assert.strictEqual(cost, 10 * 0.000001 + 5 * 0.000002);

            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
