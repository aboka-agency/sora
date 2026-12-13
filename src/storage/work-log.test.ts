import assert from "node:assert";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { WorkLogStorage } from "./work-log.ts";

function makeTempDir(): string {
    return mkdtempSync(join(tmpdir(), "work-log-test-"));
}

describe("WorkLogStorage", () => {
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

    it("appends entries and retrieves them from SQLite", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "test-session", baseDir: dir });

            const first = await storage.append({
                level: "info",
                type: "message",
                message: "first entry",
                metadata: { tool: "read" },
            });
            const second = await storage.append({
                level: "checkpoint",
                type: "checkpoint",
                message: "checkpoint one",
                stateSnapshot: { activeFile: "a.ts" },
            });

            assert.strictEqual(first.sessionId, storage.sessionId);
            assert.strictEqual(typeof first.timestamp, "number");
            assert.strictEqual(second.message, "checkpoint one");

            const recent = await storage.getRecentEntries(10);
            assert.strictEqual(recent.length, 2);
            assert.strictEqual(recent[0].message, "checkpoint one");
            assert.strictEqual(recent[0].stateSnapshot?.activeFile, "a.ts");
            assert.strictEqual(recent[1].metadata?.tool, "read");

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

    it("filters entries by timestamp", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "test-session", baseDir: dir });
            const before = Date.now();
            await storage.append({ level: "info", type: "message", message: "old" });
            const middle = Date.now();
            await new Promise((resolve) => setTimeout(resolve, 10));
            await storage.append({ level: "info", type: "message", message: "new" });

            const since = await storage.getEntriesSince(middle);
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
});
