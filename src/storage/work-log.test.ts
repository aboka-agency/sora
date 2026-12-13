import assert from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

    it("swallows init failure when baseDir cannot become a directory", async () => {
        const dir = makeTempDir();
        try {
            const filePath = join(dir, "not-a-directory");
            writeFileSync(filePath, "");
            const storage = new WorkLogStorage({
                sessionId: "test-session",
                baseDir: filePath,
            });
            await storage.init();
            // The failure is logged and swallowed; subsequent reads return safe defaults.
            assert.strictEqual(await storage.getLatestCheckpoint(), null);
            assert.deepStrictEqual(await storage.getRecentEntries(), []);
            assert.deepStrictEqual(await storage.getEntriesSince(0), []);
            await storage.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("does not throw on append after close", async () => {
        const dir = makeTempDir();
        try {
            const storage = new WorkLogStorage({ sessionId: "closed-session", baseDir: dir });
            await storage.init();
            await storage.close();

            const entry = await storage.append({
                level: "info",
                type: "message",
                message: "too late",
            });
            assert.strictEqual(entry.message, "too late");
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
            const entry = await storage.append({
                level: "info",
                type: "message",
                message: "read-only append",
            });
            assert.strictEqual(entry.message, "read-only append");
            assert.strictEqual(await storage.getLatestCheckpoint(), null);
            assert.deepStrictEqual(await storage.getRecentEntries(), []);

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

    it("returns safe defaults when queries fail", async () => {
        const dir = makeTempDir();
        try {
            const dbDir = join(dir, "logs", "failing-session");
            mkdirSync(dbDir, { recursive: true });
            const dbPath = join(dbDir, "work-log.sqlite");
            writeFileSync(dbPath, "");
            chmodSync(dbPath, 0o444);

            const storage = new WorkLogStorage({ sessionId: "failing-session", baseDir: dir });
            await storage.init();
            await storage.append({ level: "info", type: "message", message: "x" });
            assert.strictEqual(await storage.getLatestCheckpoint(), null);
            assert.deepStrictEqual(await storage.getRecentEntries(), []);
            assert.deepStrictEqual(await storage.getEntriesSince(0), []);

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
});
