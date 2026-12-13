/**
 * Work Log Storage
 *
 * Persists agent work logs to both a human-readable text file and a SQLite
 * database. The dual-write design keeps logs inspectable while also making them
 * queryable for crash recovery and resume.
 *
 * Notes:
 * - Uses Node.js 22's built-in `node:sqlite` module. The API is experimental;
 *   this module isolates all SQLite access so a future API change only touches
 *   one file.
 * - All public methods are async for a consistent API, even though
 *   `DatabaseSync` is synchronous.
 * - Internal failures are caught and logged to stderr; storage problems must
 *   not crash the agent, so public methods never throw.
 */

import { appendFile, mkdir } from "node:fs/promises";
import * as path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export type LogLevel = "debug" | "info" | "warn" | "error" | "checkpoint";

export type LogType =
    | "message"
    | "tool_call"
    | "tool_result"
    | "error"
    | "checkpoint"
    | "resume"
    | "custom";

export interface WorkLogEntry {
    id?: number;
    sessionId: string;
    timestamp: number;
    level: LogLevel;
    type: LogType;
    message: string;
    metadata?: Record<string, unknown>;
    stateSnapshot?: Record<string, unknown>;
}

export interface WorkLogStorageOptions {
    /** Stable identifier for the work session. */
    sessionId: string;
    /** Base directory under which per-session logs are stored. */
    baseDir: string;
}

interface Row {
    id: number;
    session_id: string;
    timestamp: number;
    level: string;
    type: string;
    message: string;
    metadata: string | null;
    state_snapshot: string | null;
}

export class WorkLogStorage {
    readonly sessionId: string;
    readonly dbPath: string;
    readonly logFilePath: string;

    #db: DatabaseSync | null = null;
    #initialized = false;
    #closed = false;
    #appendQueue: Promise<void> = Promise.resolve();

    constructor(sessionId: string, baseDir: string);
    constructor(options: WorkLogStorageOptions);
    constructor(
        sessionIdOrOptions: string | WorkLogStorageOptions,
        maybeBaseDir?: string,
    ) {
        const sessionId =
            typeof sessionIdOrOptions === "string"
                ? sessionIdOrOptions
                : sessionIdOrOptions.sessionId;
        const baseDir =
            typeof sessionIdOrOptions === "string"
                ? maybeBaseDir!
                : sessionIdOrOptions.baseDir;

        this.sessionId = sanitizeSessionId(sessionId);
        const dir = path.join(baseDir, "logs", this.sessionId);
        this.dbPath = path.join(dir, "work-log.sqlite");
        this.logFilePath = path.join(dir, "work-log.txt");
    }

    /**
     * Ensures the log directory, SQLite database, and schema exist.
     * Safe to call multiple times. Failures are logged and swallowed.
     */
    async init(): Promise<void> {
        if (this.#initialized || this.#closed) return;

        try {
            await mkdir(path.dirname(this.dbPath), { recursive: true });
            this.#db = new DatabaseSync(this.dbPath);
            this.#db.exec(`
                CREATE TABLE IF NOT EXISTS work_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id TEXT NOT NULL,
                    timestamp INTEGER NOT NULL,
                    level TEXT NOT NULL,
                    type TEXT NOT NULL,
                    message TEXT NOT NULL,
                    metadata TEXT,
                    state_snapshot TEXT,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS idx_work_logs_session_timestamp
                    ON work_logs(session_id, timestamp);
                CREATE INDEX IF NOT EXISTS idx_work_logs_type
                    ON work_logs(type);
            `);
            this.#initialized = true;
            await this.#writeLogLine("[system] Storage initialized", {
                dbPath: this.dbPath,
            });
        } catch (error) {
            logFailure("WorkLogStorage.init failed", error);
        }
    }

    /**
     * Append a log entry to both SQLite and the text log.
     * Returns the fully materialized entry (with sessionId and timestamp).
     * Failures during persistence are logged and swallowed.
     */
    async append(
        entry: Omit<WorkLogEntry, "id" | "sessionId" | "timestamp"> &
            Partial<Pick<WorkLogEntry, "timestamp">>,
    ): Promise<WorkLogEntry> {
        const fullEntry: WorkLogEntry = {
            sessionId: this.sessionId,
            timestamp: entry.timestamp ?? Date.now(),
            level: entry.level,
            type: entry.type,
            message: entry.message,
            metadata: entry.metadata,
            stateSnapshot: entry.stateSnapshot,
        };

        if (this.#closed) {
            logFailure(
                "WorkLogStorage.append skipped: storage is closed",
                undefined,
            );
            return fullEntry;
        }

        await this.init();

        await this.#appendQueue;
        this.#appendQueue = this.#persist(fullEntry).catch((error) => {
            logFailure("WorkLogStorage.append failed", error);
        });
        await this.#appendQueue;

        return fullEntry;
    }

    /**
     * Returns the most recent checkpoint entry, or null if none exists or the
     * query fails.
     */
    async getLatestCheckpoint(): Promise<WorkLogEntry | null> {
        try {
            await this.init();
            if (!this.#db) return null;
            return this.#queryOne(
                `SELECT * FROM work_logs
                 WHERE session_id = ? AND type = 'checkpoint'
                 ORDER BY timestamp DESC, id DESC
                 LIMIT 1`,
                this.sessionId,
            );
        } catch (error) {
            logFailure("WorkLogStorage.getLatestCheckpoint failed", error);
            return null;
        }
    }

    /**
     * Returns the newest `limit` entries for this session. Returns an empty
     * array if the query fails.
     */
    async getRecentEntries(limit = 20): Promise<WorkLogEntry[]> {
        try {
            await this.init();
            if (!this.#db) return [];
            return this.#queryMany(
                `SELECT * FROM work_logs
                 WHERE session_id = ?
                 ORDER BY timestamp DESC, id DESC
                 LIMIT ?`,
                this.sessionId,
                limit,
            );
        } catch (error) {
            logFailure("WorkLogStorage.getRecentEntries failed", error);
            return [];
        }
    }

    /**
     * Returns entries with timestamp >= `timestamp`. Returns an empty array if
     * the query fails.
     */
    async getEntriesSince(timestamp: number): Promise<WorkLogEntry[]> {
        try {
            await this.init();
            if (!this.#db) return [];
            return this.#queryMany(
                `SELECT * FROM work_logs
                 WHERE session_id = ? AND timestamp >= ?
                 ORDER BY timestamp ASC, id ASC`,
                this.sessionId,
                timestamp,
            );
        } catch (error) {
            logFailure("WorkLogStorage.getEntriesSince failed", error);
            return [];
        }
    }

    /**
     * Close the SQLite connection. Pending appends are flushed first.
     * Failures are logged and swallowed.
     */
    async close(): Promise<void> {
        if (this.#closed) return;
        this.#closed = true;
        await this.#appendQueue;
        try {
            this.#db?.close();
        } catch (error) {
            logFailure("WorkLogStorage.close failed", error);
        }
        this.#db = null;
    }

    // -------------------------------------------------------------------------
    // Internal helpers
    // -------------------------------------------------------------------------

    async #persist(entry: WorkLogEntry): Promise<void> {
        const metadataJson = entry.metadata
            ? JSON.stringify(entry.metadata)
            : null;
        const stateJson = entry.stateSnapshot
            ? JSON.stringify(entry.stateSnapshot)
            : null;

        const result = this.#db!
            .prepare(
                `INSERT INTO work_logs (session_id, timestamp, level, type, message, metadata, state_snapshot)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 RETURNING id`,
            )
            .get(
                entry.sessionId,
                entry.timestamp,
                entry.level,
                entry.type,
                entry.message,
                metadataJson,
                stateJson,
            ) as { id: number } | undefined;

        if (result) {
            entry.id = result.id;
        }

        await this.#writeLogLine(
            `[${new Date(entry.timestamp).toISOString()}] [${entry.level}] [${entry.type}] ${entry.message}`,
            {
                metadata: entry.metadata,
                stateSnapshot: entry.stateSnapshot,
            },
        );
    }

    async #writeLogLine(
        headline: string,
        details?: Record<string, unknown>,
    ): Promise<void> {
        let line = headline;
        if (details) {
            const json = JSON.stringify(details, null, 2);
            if (json !== "{}") {
                const indented = json
                    .split("\n")
                    .map((l) => `  ${l}`)
                    .join("\n");
                line += `\n${indented}`;
            }
        }
        await appendFile(this.logFilePath, `${line}\n`, "utf-8");
    }

    #queryOne(sql: string, ...params: SQLInputValue[]): WorkLogEntry | null {
        const row = this.#db!.prepare(sql).get(...params) as
            | unknown
            | Row
            | undefined;
        return row ? rowToEntry(row as Row) : null;
    }

    #queryMany(sql: string, ...params: SQLInputValue[]): WorkLogEntry[] {
        const rows = this.#db!.prepare(sql).all(...params) as unknown as Row[];
        return rows.map(rowToEntry);
    }
}

function rowToEntry(row: Row): WorkLogEntry {
    return {
        id: row.id,
        sessionId: row.session_id,
        timestamp: row.timestamp,
        level: row.level as LogLevel,
        type: row.type as LogType,
        message: row.message,
        metadata: row.metadata
            ? (JSON.parse(row.metadata) as Record<string, unknown>)
            : undefined,
        stateSnapshot: row.state_snapshot
            ? (JSON.parse(row.state_snapshot) as Record<string, unknown>)
            : undefined,
    };
}

function sanitizeSessionId(id: string): string {
    // Keep only safe filename characters.
    return id.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 128);
}

function logFailure(context: string, error: unknown): void {
    if (error === undefined) {
        console.error(`[storage-tool] ${context}`);
        return;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[storage-tool] ${context}: ${message}`);
}
