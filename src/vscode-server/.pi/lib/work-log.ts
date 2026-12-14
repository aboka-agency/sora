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
 * - Internal failures are logged to stderr and swallowed; storage problems
 *   must not crash the agent.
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

export interface RunMetrics {
    id?: number;
    entryId: string;
    sessionId: string;
    timestamp: number;
    modelId: string;
    modelName?: string;
    provider: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    inputPrice: number;
    outputPrice: number;
    cacheReadPrice: number;
    cacheWritePrice: number;
    totalCost: number;
}

export interface RunMetricsInput {
    entryId: string;
    sessionId: string;
    timestamp: number;
    modelId: string;
    modelName?: string;
    provider: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    inputPrice: number;
    outputPrice: number;
    cacheReadPrice: number;
    cacheWritePrice: number;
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

interface MetricsRow {
    id: number;
    entry_id: string;
    session_id: string;
    timestamp: number;
    model_id: string;
    model_name: string | null;
    provider: string;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
    input_price: number;
    output_price: number;
    cache_read_price: number;
    cache_write_price: number;
    total_cost: number;
}

export class WorkLogStorage {
    readonly sessionId: string;
    readonly dbPath: string;
    readonly logFilePath: string;

    #db: DatabaseSync | null = null;
    #initialized = false;
    #closed = false;
    #appendQueue: Promise<void> = Promise.resolve();

    constructor(options: WorkLogStorageOptions) {
        this.sessionId = sanitizeSessionId(options.sessionId);
        const dir = path.join(options.baseDir, "logs", this.sessionId);
        this.dbPath = path.join(dir, "work-log.sqlite");
        this.logFilePath = path.join(dir, "work-log.txt");
    }

    /**
     * Ensures the log directory, SQLite database, and schema exist.
     * Safe to call multiple times.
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

                CREATE TABLE IF NOT EXISTS run_metrics (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    entry_id TEXT UNIQUE NOT NULL,
                    session_id TEXT NOT NULL,
                    timestamp INTEGER NOT NULL,
                    model_id TEXT NOT NULL,
                    model_name TEXT,
                    provider TEXT NOT NULL,
                    input_tokens INTEGER NOT NULL DEFAULT 0,
                    output_tokens INTEGER NOT NULL DEFAULT 0,
                    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
                    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
                    input_price REAL NOT NULL DEFAULT 0,
                    output_price REAL NOT NULL DEFAULT 0,
                    cache_read_price REAL NOT NULL DEFAULT 0,
                    cache_write_price REAL NOT NULL DEFAULT 0,
                    total_cost REAL NOT NULL DEFAULT 0,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS idx_run_metrics_session
                    ON run_metrics(session_id);
                CREATE INDEX IF NOT EXISTS idx_run_metrics_entry_id
                    ON run_metrics(entry_id);
            `);
            this.#initialized = true;
            await this.#writeLogLine("[system] Storage initialized", {
                dbPath: this.dbPath,
            });
        } catch (error) {
            logFailure("WorkLogStorage.init failed", error);
            throw error;
        }
    }

    /**
     * Append a log entry to both SQLite and the text log.
     * Returns the fully materialized entry (with sessionId and timestamp).
     */
    async append(
        entry: Omit<WorkLogEntry, "id" | "sessionId" | "timestamp"> & Partial<Pick<WorkLogEntry, "timestamp">>,
    ): Promise<WorkLogEntry> {
        if (this.#closed) {
            throw new Error("WorkLogStorage is closed");
        }

        await this.init();

        const fullEntry: WorkLogEntry = {
            sessionId: this.sessionId,
            timestamp: entry.timestamp ?? Date.now(),
            level: entry.level,
            type: entry.type,
            message: entry.message,
            metadata: entry.metadata,
            stateSnapshot: entry.stateSnapshot,
        };

        await this.#appendQueue;
        this.#appendQueue = this.#persist(fullEntry).catch((error) => {
            logFailure("WorkLogStorage.append failed", error);
        });
        await this.#appendQueue;

        return fullEntry;
    }

    /**
     * Returns the most recent checkpoint entry, or null if none exists.
     */
    async getLatestCheckpoint(): Promise<WorkLogEntry | null> {
        await this.init();
        return this.#queryOne(
            `SELECT * FROM work_logs
             WHERE session_id = ? AND type = 'checkpoint'
             ORDER BY timestamp DESC, id DESC
             LIMIT 1`,
            this.sessionId,
        );
    }

    /**
     * Returns the newest `limit` entries for this session.
     */
    async getRecentEntries(limit = 20): Promise<WorkLogEntry[]> {
        await this.init();
        return this.#queryMany(
            `SELECT * FROM work_logs
             WHERE session_id = ?
             ORDER BY timestamp DESC, id DESC
             LIMIT ?`,
            this.sessionId,
            limit,
        );
    }

    /**
     * Returns entries with timestamp >= `timestamp`.
     */
    async getEntriesSince(timestamp: number): Promise<WorkLogEntry[]> {
        await this.init();
        return this.#queryMany(
            `SELECT * FROM work_logs
             WHERE session_id = ? AND timestamp >= ?
             ORDER BY timestamp ASC, id ASC`,
            this.sessionId,
            timestamp,
        );
    }

    /**
     * Record per-run model usage metrics and pricing.
     * Idempotent by entry_id: duplicate entries are ignored.
     */
    async recordRunMetrics(metrics: RunMetricsInput): Promise<RunMetrics> {
        if (this.#closed) {
            throw new Error("WorkLogStorage is closed");
        }

        await this.init();

        const totalCost =
            metrics.inputTokens * metrics.inputPrice +
            metrics.outputTokens * metrics.outputPrice +
            metrics.cacheReadTokens * metrics.cacheReadPrice +
            metrics.cacheWriteTokens * metrics.cacheWritePrice;

        const record: RunMetrics = {
            ...metrics,
            totalCost,
        };

        try {
            this.#db!
                .prepare(
                    `INSERT OR IGNORE INTO run_metrics
                     (entry_id, session_id, timestamp, model_id, model_name, provider,
                      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
                      input_price, output_price, cache_read_price, cache_write_price, total_cost)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(
                    record.entryId,
                    record.sessionId,
                    record.timestamp,
                    record.modelId,
                    record.modelName ?? null,
                    record.provider,
                    record.inputTokens,
                    record.outputTokens,
                    record.cacheReadTokens,
                    record.cacheWriteTokens,
                    record.inputPrice,
                    record.outputPrice,
                    record.cacheReadPrice,
                    record.cacheWritePrice,
                    record.totalCost,
                );
        } catch (error) {
            logFailure("WorkLogStorage.recordRunMetrics failed", error);
            throw error;
        }

        return record;
    }

    /**
     * Returns the summed total cost for a session.
     */
    async getSessionCost(sessionId: string): Promise<number> {
        await this.init();
        try {
            const row = this.#db!
                .prepare(
                    `SELECT COALESCE(SUM(total_cost), 0) AS total_cost FROM run_metrics WHERE session_id = ?`,
                )
                .get(sanitizeSessionId(sessionId)) as { total_cost: number } | undefined;
            return row?.total_cost ?? 0;
        } catch (error) {
            logFailure("WorkLogStorage.getSessionCost failed", error);
            return 0;
        }
    }

    /**
     * Returns all run metrics for a session, newest first.
     */
    async getSessionMetrics(sessionId: string): Promise<RunMetrics[]> {
        await this.init();
        try {
            const rows = this.#db!
                .prepare(
                    `SELECT * FROM run_metrics WHERE session_id = ? ORDER BY timestamp DESC, id DESC`,
                )
                .all(sanitizeSessionId(sessionId)) as unknown as MetricsRow[];
            return rows.map(rowToMetrics);
        } catch (error) {
            logFailure("WorkLogStorage.getSessionMetrics failed", error);
            return [];
        }
    }

    /**
     * Close the SQLite connection. Further operations throw.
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
        const metadataJson = entry.metadata ? JSON.stringify(entry.metadata) : null;
        const stateJson = entry.stateSnapshot ? JSON.stringify(entry.stateSnapshot) : null;

        this.#db!
            .prepare(
                `INSERT INTO work_logs (session_id, timestamp, level, type, message, metadata, state_snapshot)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
                entry.sessionId,
                entry.timestamp,
                entry.level,
                entry.type,
                entry.message,
                metadataJson,
                stateJson,
            );

        await this.#writeLogLine(
            `[${new Date(entry.timestamp).toISOString()}] [${entry.level}] [${entry.type}] ${entry.message}`,
            {
                metadata: entry.metadata,
                stateSnapshot: entry.stateSnapshot,
            },
        );
    }

    async #writeLogLine(headline: string, details?: Record<string, unknown>): Promise<void> {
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
        const row = this.#db!.prepare(sql).get(...params) as unknown as Row | undefined;
        return row ? rowToEntry(row) : null;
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
        metadata: row.metadata ? (JSON.parse(row.metadata) as Record<string, unknown>) : undefined,
        stateSnapshot: row.state_snapshot ? (JSON.parse(row.state_snapshot) as Record<string, unknown>) : undefined,
    };
}

function rowToMetrics(row: MetricsRow): RunMetrics {
    return {
        id: row.id,
        entryId: row.entry_id,
        sessionId: row.session_id,
        timestamp: row.timestamp,
        modelId: row.model_id,
        modelName: row.model_name ?? undefined,
        provider: row.provider,
        inputTokens: row.input_tokens,
        outputTokens: row.output_tokens,
        cacheReadTokens: row.cache_read_tokens,
        cacheWriteTokens: row.cache_write_tokens,
        inputPrice: row.input_price,
        outputPrice: row.output_price,
        cacheReadPrice: row.cache_read_price,
        cacheWritePrice: row.cache_write_price,
        totalCost: row.total_cost,
    };
}

function sanitizeSessionId(id: string): string {
    // Keep only safe filename characters.
    return id.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 128);
}

function logFailure(context: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[storage-tool] ${context}: ${message}`);
}
