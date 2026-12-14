/**
 * Agent State Extension
 *
 * Maintains a shared, queryable record of where the current agent run is:
 * run id, run type (main/task/issue), parent run, current task/issue,
 * last action, and next intended action. The state lives in a SQLite database
 * at `<cwd>/work/agent-state.sqlite` so parent agents and subagents alike can
 * read it without needing the same in-memory object.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const DEFAULT_BASE_DIR = "/workspaces/Sora";
const STATE_DB_PATH = "work/agent-state.sqlite";

export type RunType = "main" | "task" | "issue";

export interface DeferredMutation {
	/** File path that was blocked. */
	target: string;
	/** Why it was deferred. */
	reason: string;
	/** Issue id recorded for the deferred change, if any. */
	issueId?: string;
}

export interface AgentState {
	/** Workspace directory this state belongs to. */
	cwd: string;
	/** Unique identifier for this run. */
	runId: string;
	/** Kind of run: main agent, task subagent, or issue-solving subagent. */
	runType: RunType;
	/** Run that spawned this one, if any. */
	parentRunId?: string;
	/** ISO timestamp when the run started. */
	startedAt: string;
	/** ISO timestamp of the last update. */
	updatedAt: string;
	/** Paths currently being modified in this run. */
	activeFiles: string[];
	/** Mutations blocked by the one-file-per-run guardrail. */
	deferredMutations?: DeferredMutation[];
	/** Current task id, if this run is a task subagent. */
	currentTaskId?: string;
	/** Current issue id, if this run is solving an issue. */
	currentIssueId?: string;
	/** Short description of the last thing that happened. */
	lastAction?: string;
	/** Hint about what the run should do next. */
	nextAction?: string;
}

const DEFAULT_STATE: Omit<AgentState, "cwd" | "runId" | "startedAt" | "updatedAt"> = {
	runType: "main",
	activeFiles: [],
	deferredMutations: [],
};

export class AgentStateStorage {
	readonly dbPath: string;
	#db: DatabaseSync | null = null;
	#initialized = false;

	constructor(baseDir?: string) {
		this.dbPath = path.join(baseDir ?? DEFAULT_BASE_DIR, STATE_DB_PATH);
	}

	/**
	 * Ensures the SQLite database and schema exist. Safe to call multiple times.
	 */
	init(): void {
		if (this.#initialized) return;

		fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
		this.#db = new DatabaseSync(this.dbPath);
		this.#enableConcurrencyPragmas();
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS agent_state (
				cwd TEXT NOT NULL,
				run_id TEXT NOT NULL,
				run_type TEXT NOT NULL,
				parent_run_id TEXT,
				started_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				active_files TEXT NOT NULL DEFAULT '[]',
				deferred_mutations TEXT,
				current_task_id TEXT,
				current_issue_id TEXT,
				last_action TEXT,
				next_action TEXT,
				PRIMARY KEY (cwd, run_id)
			);

			CREATE INDEX IF NOT EXISTS idx_agent_state_cwd_started
				ON agent_state(cwd, started_at DESC);
		`);
		this.#migrate();
		this.#initialized = true;
	}

	/**
	 * Applies lightweight schema migrations that are not covered by
	 * CREATE TABLE IF NOT EXISTS.
	 */
	#migrate(): void {
		const columns = this.#db!
			.prepare(`PRAGMA table_info(agent_state)`)
			.all() as Array<{ name: string }>;
		const hasDeferred = columns.some((c) => c.name === "deferred_mutations");
		if (!hasDeferred) {
			this.#db!.exec(`ALTER TABLE agent_state ADD COLUMN deferred_mutations TEXT;`);
		}
	}

	/**
	 * Enables WAL mode and a busy timeout so concurrent writers can be
	 * serialized instead of failing immediately with SQLITE_BUSY.
	 */
	#enableConcurrencyPragmas(): void {
		try {
			this.#db!.exec(`PRAGMA journal_mode = WAL;`);
			this.#db!.exec(`PRAGMA busy_timeout = 5000;`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`Failed to configure SQLite for concurrent access: ${message}`);
		}
	}

	/**
	 * Runs fn inside a BEGIN IMMEDIATE ... COMMIT transaction, rolling back
	 * on error so the connection is not left in a transaction.
	 */
	#withImmediateTransaction<T>(fn: () => T): T {
		this.init();
		this.#db!.exec(`BEGIN IMMEDIATE;`);
		try {
			const result = fn();
			this.#db!.exec(`COMMIT;`);
			return result;
		} catch (error) {
			try {
				this.#db!.exec(`ROLLBACK;`);
			} catch {
				// best-effort rollback
			}
			throw error;
		}
	}

	/**
	 * Returns the most recent state row for the given workspace.
	 */
	loadCurrent(cwd: string): AgentState | undefined {
		this.init();
		const row = this.#db!
			.prepare(
				`SELECT * FROM agent_state
				 WHERE cwd = ?
				 ORDER BY started_at DESC, run_id DESC
				 LIMIT 1`,
			)
			.get(cwd) as AgentStateRow | undefined;
		return row ? rowToState(row) : undefined;
	}

	/**
	 * Returns a specific run's state, or undefined if not present.
	 */
	loadRun(cwd: string, runId: string): AgentState | undefined {
		this.init();
		const row = this.#db!
			.prepare(`SELECT * FROM agent_state WHERE cwd = ? AND run_id = ?`)
			.get(cwd, runId) as AgentStateRow | undefined;
		return row ? rowToState(row) : undefined;
	}

	/**
	 * Upserts a complete state row.
	 */
	save(state: AgentState): void {
		this.#withImmediateTransaction(() => this.#insertState(state));
	}

	/**
	 * Writes a complete state row. Must be called inside a transaction.
	 */
	#insertState(state: AgentState): void {
		this.#db!
			.prepare(
				`INSERT OR REPLACE INTO agent_state (
					cwd, run_id, run_type, parent_run_id, started_at, updated_at,
					active_files, deferred_mutations, current_task_id, current_issue_id,
					last_action, next_action
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				state.cwd,
				state.runId,
				state.runType,
				state.parentRunId ?? null,
				state.startedAt,
				state.updatedAt,
				JSON.stringify(state.activeFiles),
				state.deferredMutations ? JSON.stringify(state.deferredMutations) : null,
				state.currentTaskId ?? null,
				state.currentIssueId ?? null,
				state.lastAction ?? null,
				state.nextAction ?? null,
			);
	}

	/**
	 * Loads the state for `cwd` and `runId` (or the current run if `runId` is omitted),
	 * applies `patch`, and saves it back. If no state exists yet, a fresh one is
	 * created using `fallbackRunId`.
	 */
	update(
		cwd: string,
		patch: Partial<Omit<AgentState, "cwd">>,
		runId?: string,
		fallbackRunId?: string,
	): AgentState {
		return this.#withImmediateTransaction(() => {
			const now = new Date().toISOString();
			const existing = runId ? this.loadRun(cwd, runId) : this.loadCurrent(cwd);
			const updated: AgentState = {
				cwd,
				runId: existing?.runId ?? runId ?? fallbackRunId ?? `run-${Date.now()}`,
				runType: existing?.runType ?? "main",
				parentRunId: existing?.parentRunId,
				startedAt: existing?.startedAt ?? now,
				updatedAt: now,
				activeFiles: existing?.activeFiles ?? [],
				deferredMutations: existing?.deferredMutations ?? [],
				currentTaskId: existing?.currentTaskId,
				currentIssueId: existing?.currentIssueId,
				lastAction: existing?.lastAction,
				nextAction: existing?.nextAction,
				...patch,
			};
			this.#insertState(updated);
			return updated;
		});
	}

	/**
	 * Replaces the active-files list for the current run.
	 */
	setActiveFiles(cwd: string, files: string[]): AgentState {
		return this.update(cwd, { activeFiles: files });
	}

	/**
	 * Appends a deferred mutation to the current run's state.
	 */
	addDeferredMutation(cwd: string, mutation: DeferredMutation): AgentState {
		const current = this.loadCurrent(cwd);
		const existing = current?.deferredMutations ?? [];
		return this.update(cwd, { deferredMutations: [...existing, mutation] }, current?.runId);
	}

	/**
	 * Closes the database connection. Safe to call multiple times.
	 */
	close(): void {
		if (!this.#db) return;
		try {
			this.#db.close();
		} catch {
			// ignore close errors
		}
		this.#db = null;
		this.#initialized = false;
	}
}

interface AgentStateRow {
	cwd: string;
	run_id: string;
	run_type: RunType;
	parent_run_id: string | null;
	started_at: string;
	updated_at: string;
	active_files: string;
	deferred_mutations: string | null;
	current_task_id: string | null;
	current_issue_id: string | null;
	last_action: string | null;
	next_action: string | null;
}

function rowToState(row: AgentStateRow): AgentState {
	return {
		cwd: row.cwd,
		runId: row.run_id,
		runType: row.run_type,
		parentRunId: row.parent_run_id ?? undefined,
		startedAt: row.started_at,
		updatedAt: row.updated_at,
		activeFiles: parseJsonArray(row.active_files),
		deferredMutations: parseDeferredMutations(row.deferred_mutations),
		currentTaskId: row.current_task_id ?? undefined,
		currentIssueId: row.current_issue_id ?? undefined,
		lastAction: row.last_action ?? undefined,
		nextAction: row.next_action ?? undefined,
	};
}

function parseJsonArray(value: string): string[] {
	try {
		const parsed = JSON.parse(value);
		if (Array.isArray(parsed)) return parsed as string[];
	} catch {
		// fall through
	}
	return [];
}

function parseDeferredMutations(value: string | null): DeferredMutation[] {
	if (!value) return [];
	try {
		const parsed = JSON.parse(value);
		if (Array.isArray(parsed)) return parsed as DeferredMutation[];
	} catch {
		// fall through
	}
	return [];
}

function detectRunType(): RunType {
	if (process.env.PI_WORKTYPE === "issue") return "issue";
	if (process.env.PI_WORKTYPE === "task") return "task";
	return "main";
}

function detectCurrentIssueId(): string | undefined {
	const issuePath = process.env.PI_ISSUE_PATH;
	if (!issuePath) return undefined;
	const base = path.basename(issuePath);
	return base.replace(/\.md$/, "");
}

function detectCurrentTaskId(): string | undefined {
	return process.env.PI_TASK_ID;
}

function detectParentRunId(): string | undefined {
	return process.env.PI_PARENT_RUN_ID;
}

function parseParentJsonArray<T>(
	value: string | undefined,
	fieldName: string,
	notify: (message: string, type?: "error" | "info" | "warning") => void,
): T[] {
	if (!value) return [];
	try {
		const parsed = JSON.parse(value);
		if (Array.isArray(parsed)) return parsed as T[];
	} catch {
		// fall through
	}
	notify(`Failed to parse ${fieldName} from parent run; using empty list`, "warning");
	return [];
}

let currentRunId: string | undefined;

export function getCurrentRunId(): string | undefined {
	return currentRunId;
}

function extractText(content: unknown[]): string {
	if (!Array.isArray(content)) return "";
	return content
		.filter((item): item is { type: string; text: string } => {
			if (!item || typeof item !== "object") return false;
			const typed = item as Record<string, unknown>;
			return typed.type === "text" && typeof typed.text === "string";
		})
		.map((item) => item.text)
		.join("\n");
}

export default function agentStateExtension(pi: ExtensionAPI) {
	pi.on("session_start", async (event, ctx: ExtensionContext) => {
		const storage = new AgentStateStorage(ctx.cwd);
		try {
			const now = new Date().toISOString();
			const runId = `run-${Date.now()}`;
			const runType = detectRunType();
			const parentRunId = process.env.PI_PARENT_RUN_ID;
			const inheritContext = (runType === "task" || runType === "issue") && parentRunId !== undefined;
			const state: AgentState = {
				cwd: ctx.cwd,
				runId,
				runType,
				parentRunId: inheritContext ? parentRunId : detectParentRunId(),
				startedAt: now,
				updatedAt: now,
				activeFiles: inheritContext
					? parseParentJsonArray<string>(process.env.PI_PARENT_ACTIVE_FILES, "active files", ctx.ui.notify)
					: [],
				deferredMutations: inheritContext
					? parseParentJsonArray<DeferredMutation>(
							process.env.PI_PARENT_DEFERRED_MUTATIONS,
							"deferred mutations",
							ctx.ui.notify,
						)
					: [],
				currentTaskId: detectCurrentTaskId(),
				currentIssueId: detectCurrentIssueId(),
				lastAction: "session_start",
				nextAction: runType === "issue" ? "solve issue" : runType === "task" ? "execute task" : "process user request",
			};
			storage.save(state);
			currentRunId = runId;
			// Project-local extensions only load after the project is trusted. Record that
			// fact so subprocesses like task_runner subagents can inherit the decision.
			process.env.PI_APPROVED = "true";
			ctx.ui.notify(`Agent state initialized for ${runId} (${runType})`, "info");
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`Agent state initialization failed: ${message}`, "error");
		} finally {
			storage.close();
		}
	});

	pi.on("tool_result", async (event, ctx: ExtensionContext) => {
		const storage = new AgentStateStorage(ctx.cwd);
		try {
			const summary = event.isError
				? `${event.toolName} error`
				: `${event.toolName} success`;
			const detail = extractText(event.content).slice(0, 200);
			storage.update(
				ctx.cwd,
				{
					lastAction: detail ? `${summary}: ${detail}` : summary,
					nextAction: "continue current objective",
				},
				currentRunId,
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`Agent state update failed: ${message}`, "error");
		} finally {
			storage.close();
		}
	});
}
