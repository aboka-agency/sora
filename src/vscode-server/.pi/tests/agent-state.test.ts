import assert from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, beforeEach, afterEach } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import agentStateExtension, {
	AgentStateStorage,
	getCurrentRunId,
} from "../extensions/agent-state.ts";

function makeTempBase(): string {
	return mkdtempSync(join(tmpdir(), "agent-state-test-"));
}

interface MockHandlers {
	[key: string]: (event: unknown, ctx: ExtensionContext) => Promise<unknown>;
}

function createMockPi(): ExtensionAPI & { handlers: MockHandlers } {
	const handlers: MockHandlers = {};
	return {
		on: (event: string, fn: (event: unknown, ctx: ExtensionContext) => Promise<unknown>) => {
			const existing = handlers[event];
			handlers[event] = async (e, c) => {
				if (existing) await existing(e, c);
				return fn(e, c);
			};
		},
		handlers,
	} as unknown as ExtensionAPI & { handlers: MockHandlers };
}

function makeCtx(baseDir: string, notify = (_msg: string, _level: string) => {}): ExtensionContext {
	return {
		cwd: baseDir,
		ui: { notify: notify as () => void },
	} as unknown as ExtensionContext;
}

describe("AgentStateStorage", () => {
	it("creates the state database on first use", () => {
		const baseDir = makeTempBase();
		try {
			const storage = new AgentStateStorage(baseDir);
			const state = storage.loadCurrent(baseDir);
			assert.strictEqual(state, undefined);
			storage.close();
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("saves and loads the current run state", () => {
		const baseDir = makeTempBase();
		try {
			const storage = new AgentStateStorage(baseDir);
			const state = {
				cwd: baseDir,
				runId: "run-001",
				runType: "main" as const,
				startedAt: "2026-12-13T00:00:00.000Z",
				updatedAt: "2026-12-13T00:00:00.000Z",
				activeFiles: [],
				currentTaskId: "task-001",
				lastAction: "session_start",
				nextAction: "process user request",
			};
			storage.save(state);

			const loaded = storage.loadCurrent(baseDir);
			assert.notStrictEqual(loaded, undefined);
			assert.strictEqual(loaded!.runId, "run-001");
			assert.strictEqual(loaded!.runType, "main");
			assert.strictEqual(loaded!.currentTaskId, "task-001");
			assert.deepStrictEqual(loaded!.activeFiles, []);
			storage.close();
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("returns the most recent run when multiple runs exist", () => {
		const baseDir = makeTempBase();
		try {
			const storage = new AgentStateStorage(baseDir);
			storage.save({
				cwd: baseDir,
				runId: "run-older",
				runType: "main",
				startedAt: "2026-12-12T00:00:00.000Z",
				updatedAt: "2026-12-12T00:00:00.000Z",
				activeFiles: [],
			});
			storage.save({
				cwd: baseDir,
				runId: "run-newer",
				runType: "task",
				startedAt: "2026-12-13T00:00:00.000Z",
				updatedAt: "2026-12-13T00:00:00.000Z",
				activeFiles: ["src/core.ts"],
				currentTaskId: "task-007",
			});

			const loaded = storage.loadCurrent(baseDir);
			assert.strictEqual(loaded!.runId, "run-newer");
			assert.strictEqual(loaded!.runType, "task");
			assert.strictEqual(loaded!.currentTaskId, "task-007");
			assert.deepStrictEqual(loaded!.activeFiles, ["src/core.ts"]);
			storage.close();
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("loads a specific run by id", () => {
		const baseDir = makeTempBase();
		try {
			const storage = new AgentStateStorage(baseDir);
			storage.save({
				cwd: baseDir,
				runId: "run-a",
				runType: "main",
				startedAt: "2026-12-13T00:00:00.000Z",
				updatedAt: "2026-12-13T00:00:00.000Z",
				activeFiles: [],
			});
			storage.save({
				cwd: baseDir,
				runId: "run-b",
				runType: "issue",
				startedAt: "2026-12-13T00:00:01.000Z",
				updatedAt: "2026-12-13T00:00:01.000Z",
				activeFiles: [],
				currentIssueId: "I-001",
			});

			const loaded = storage.loadRun(baseDir, "run-b");
			assert.strictEqual(loaded!.runId, "run-b");
			assert.strictEqual(loaded!.currentIssueId, "I-001");
			assert.strictEqual(storage.loadRun(baseDir, "missing"), undefined);
			storage.close();
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("updates the current state without losing unrelated fields", () => {
		const baseDir = makeTempBase();
		try {
			const storage = new AgentStateStorage(baseDir);
			storage.save({
				cwd: baseDir,
				runId: "run-update",
				runType: "issue",
				startedAt: "2026-12-13T00:00:00.000Z",
				updatedAt: "2026-12-13T00:00:00.000Z",
				activeFiles: [],
				currentIssueId: "I-020",
				lastAction: "session_start",
			});

			const updated = storage.update(baseDir, { lastAction: "read issue file" });
			assert.strictEqual(updated.runId, "run-update");
			assert.strictEqual(updated.runType, "issue");
			assert.strictEqual(updated.currentIssueId, "I-020");
			assert.strictEqual(updated.lastAction, "read issue file");
			assert.ok(updated.updatedAt >= "2026-12-13T00:00:00.000Z");

			const loaded = storage.loadCurrent(baseDir);
			assert.strictEqual(loaded!.lastAction, "read issue file");
			storage.close();
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("updates a specific run when runId is provided", () => {
		const baseDir = makeTempBase();
		try {
			const storage = new AgentStateStorage(baseDir);
			storage.save({
				cwd: baseDir,
				runId: "run-x",
				runType: "main",
				startedAt: "2026-12-13T00:00:00.000Z",
				updatedAt: "2026-12-13T00:00:00.000Z",
				activeFiles: [],
			});
			storage.save({
				cwd: baseDir,
				runId: "run-y",
				runType: "main",
				startedAt: "2026-12-13T00:00:01.000Z",
				updatedAt: "2026-12-13T00:00:01.000Z",
				activeFiles: [],
			});

			storage.update(baseDir, { lastAction: "targeted" }, "run-x");
			assert.strictEqual(storage.loadRun(baseDir, "run-x")!.lastAction, "targeted");
			assert.strictEqual(storage.loadRun(baseDir, "run-y")!.lastAction, undefined);
			storage.close();
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("setActiveFiles replaces the active file list", () => {
		const baseDir = makeTempBase();
		try {
			const storage = new AgentStateStorage(baseDir);
			storage.save({
				cwd: baseDir,
				runId: "run-files",
				runType: "main",
				startedAt: "2026-12-13T00:00:00.000Z",
				updatedAt: "2026-12-13T00:00:00.000Z",
				activeFiles: [],
			});

			storage.setActiveFiles(baseDir, ["a.ts", "b.ts"]);
			const loaded = storage.loadCurrent(baseDir);
			assert.deepStrictEqual(loaded!.activeFiles, ["a.ts", "b.ts"]);
			storage.close();
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("addDeferredMutation appends to the existing list", () => {
		const baseDir = makeTempBase();
		try {
			const storage = new AgentStateStorage(baseDir);
			storage.save({
				cwd: baseDir,
				runId: "run-def",
				runType: "main",
				startedAt: "2026-12-13T00:00:00.000Z",
				updatedAt: "2026-12-13T00:00:00.000Z",
				activeFiles: [],
			});

			storage.addDeferredMutation(baseDir, { target: "a.ts", reason: "budget" });
			storage.addDeferredMutation(baseDir, { target: "b.ts", reason: "budget", issueId: "I-010" });
			const loaded = storage.loadCurrent(baseDir);
			assert.strictEqual(loaded!.deferredMutations!.length, 2);
			assert.strictEqual(loaded!.deferredMutations![1].issueId, "I-010");
			storage.close();
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("migrates an old database without the deferred_mutations column", () => {
		const baseDir = makeTempBase();
		try {
			mkdirSync(join(baseDir, "work"), { recursive: true });
			const dbPath = join(baseDir, "work", "agent-state.sqlite");
			const db = new DatabaseSync(dbPath);
			db.exec(`
				CREATE TABLE agent_state (
					cwd TEXT NOT NULL,
					run_id TEXT NOT NULL,
					run_type TEXT NOT NULL,
					parent_run_id TEXT,
					started_at TEXT NOT NULL,
					updated_at TEXT NOT NULL,
					active_files TEXT NOT NULL DEFAULT '[]',
					current_task_id TEXT,
					current_issue_id TEXT,
					last_action TEXT,
					next_action TEXT,
					PRIMARY KEY (cwd, run_id)
				);
			`);
			db.close();

			const storage = new AgentStateStorage(baseDir);
			storage.save({
				cwd: baseDir,
				runId: "run-migrated",
				runType: "main",
				startedAt: "2026-12-13T00:00:00.000Z",
				updatedAt: "2026-12-13T00:00:00.000Z",
				activeFiles: [],
				deferredMutations: [{ target: "x.ts", reason: "r" }],
			});

			const loaded = storage.loadCurrent(baseDir);
			assert.strictEqual(loaded!.runId, "run-migrated");
			assert.strictEqual(loaded!.deferredMutations!.length, 1);
			storage.close();
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("falls back to empty arrays when stored JSON is corrupt", () => {
		const baseDir = makeTempBase();
		try {
			mkdirSync(join(baseDir, "work"), { recursive: true });
			const dbPath = join(baseDir, "work", "agent-state.sqlite");
			const db = new DatabaseSync(dbPath);
			db.exec(`
				CREATE TABLE agent_state (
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
				INSERT INTO agent_state (cwd, run_id, run_type, started_at, updated_at, active_files, deferred_mutations)
				VALUES ('${baseDir}', 'run-corrupt', 'main', '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z', 'not-json', '{invalid');
			`);
			db.close();

			const storage = new AgentStateStorage(baseDir);
			const loaded = storage.loadCurrent(baseDir);
			assert.deepStrictEqual(loaded!.activeFiles, []);
			assert.deepStrictEqual(loaded!.deferredMutations, []);
			storage.close();
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("survives a DatabaseSync close error", () => {
		const baseDir = makeTempBase();
		try {
			const storage = new AgentStateStorage(baseDir);
			storage.init();
			const originalClose = DatabaseSync.prototype.close;
			DatabaseSync.prototype.close = function () {
				originalClose.call(this);
				throw new Error("close boom");
			};
			try {
				storage.close();
				assert.ok(true);
			} finally {
				DatabaseSync.prototype.close = originalClose;
			}
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("close is safe to call multiple times", () => {
		const baseDir = makeTempBase();
		try {
			const storage = new AgentStateStorage(baseDir);
			storage.close();
			storage.close();
			assert.ok(true);
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("handles concurrent updates from separate storage instances", async () => {
		const baseDir = makeTempBase();
		const storageA = new AgentStateStorage(baseDir);
		const storageB = new AgentStateStorage(baseDir);
		try {
			storageA.save({
				cwd: baseDir,
				runId: "run-concurrent",
				runType: "main",
				startedAt: "2026-12-13T00:00:00.000Z",
				updatedAt: "2026-12-13T00:00:00.000Z",
				activeFiles: [],
			});

			const actionsA = Array.from({ length: 10 }, (_, i) => `action-a-${i}`);
			const actionsB = Array.from({ length: 10 }, (_, i) => `action-b-${i}`);

			await assert.doesNotReject(
				Promise.all([
					(async () => {
						for (const action of actionsA) {
							storageA.update(baseDir, { lastAction: action }, "run-concurrent");
						}
					})(),
					(async () => {
						for (const action of actionsB) {
							storageB.update(baseDir, { lastAction: action }, "run-concurrent");
						}
					})(),
				]),
			);

			const loaded = storageA.loadRun(baseDir, "run-concurrent");
			assert.ok(loaded);
			assert.ok(loaded!.lastAction?.startsWith("action-"));
		} finally {
			storageA.close();
			storageB.close();
			rmSync(baseDir, { recursive: true, force: true });
		}
	});
});

describe("agentStateExtension", () => {
	let baseDir: string;
	let pi: ReturnType<typeof createMockPi>;
	let ctx: ExtensionContext;
	let notifications: { msg: string; level: string }[];

	beforeEach(() => {
		baseDir = makeTempBase();
		pi = createMockPi();
		agentStateExtension(pi);
		notifications = [];
		ctx = makeCtx(baseDir, (msg: string, level: string) => {
			notifications.push({ msg, level });
		});
	});

	afterEach(() => {
		rmSync(baseDir, { recursive: true, force: true });
	});

	it("initializes state on session_start and exposes currentRunId", async () => {
		const previousWorkType = process.env.PI_WORKTYPE;
		delete process.env.PI_WORKTYPE;
		try {
			await pi.handlers["session_start"]({ reason: "startup" }, ctx);
			const runId = getCurrentRunId();
			assert.ok(runId);

			const storage = new AgentStateStorage(baseDir);
			const loaded = storage.loadCurrent(baseDir);
			assert.strictEqual(loaded!.runId, runId);
			assert.strictEqual(loaded!.runType, "main");
			assert.deepStrictEqual(loaded!.activeFiles, []);
			assert.strictEqual(loaded!.lastAction, "session_start");
			storage.close();
		} finally {
			if (previousWorkType !== undefined) {
				process.env.PI_WORKTYPE = previousWorkType;
			} else {
				delete process.env.PI_WORKTYPE;
			}
		}
	});

	it("detects issue/task run context from environment variables", async () => {
		process.env.PI_WORKTYPE = "issue";
		process.env.PI_ISSUE_PATH = "/workspaces/Sora/issues/I-042.md";
		process.env.PI_PARENT_RUN_ID = "parent-123";
		try {
			await pi.handlers["session_start"]({ reason: "startup" }, ctx);
			const storage = new AgentStateStorage(baseDir);
			const loaded = storage.loadCurrent(baseDir);
			assert.strictEqual(loaded!.runType, "issue");
			assert.strictEqual(loaded!.currentIssueId, "I-042");
			assert.strictEqual(loaded!.parentRunId, "parent-123");
			assert.strictEqual(loaded!.nextAction, "solve issue");
			storage.close();
		} finally {
			delete process.env.PI_WORKTYPE;
			delete process.env.PI_ISSUE_PATH;
			delete process.env.PI_PARENT_RUN_ID;
		}
	});

	it("detects task run context from environment variables", async () => {
		process.env.PI_WORKTYPE = "task";
		process.env.PI_TASK_ID = "task-007";
		try {
			await pi.handlers["session_start"]({ reason: "startup" }, ctx);
			const storage = new AgentStateStorage(baseDir);
			const loaded = storage.loadCurrent(baseDir);
			assert.strictEqual(loaded!.runType, "task");
			assert.strictEqual(loaded!.currentTaskId, "task-007");
			assert.strictEqual(loaded!.nextAction, "execute task");
			storage.close();
		} finally {
			delete process.env.PI_WORKTYPE;
			delete process.env.PI_TASK_ID;
		}
	});

	it("seeds subagent state from parent run environment variables", async () => {
		process.env.PI_WORKTYPE = "task";
		process.env.PI_TASK_ID = "task-008";
		process.env.PI_PARENT_RUN_ID = "parent-run-123";
		process.env.PI_PARENT_ACTIVE_FILES = JSON.stringify(["src/a.ts", "src/b.ts"]);
		process.env.PI_PARENT_DEFERRED_MUTATIONS = JSON.stringify([
			{ target: "src/c.ts", reason: "budget", issueId: "I-007" },
		]);
		try {
			await pi.handlers["session_start"]({ reason: "startup" }, ctx);
			const storage = new AgentStateStorage(baseDir);
			const loaded = storage.loadCurrent(baseDir);
			assert.strictEqual(loaded!.runType, "task");
			assert.strictEqual(loaded!.currentTaskId, "task-008");
			assert.strictEqual(loaded!.parentRunId, "parent-run-123");
			assert.deepStrictEqual(loaded!.activeFiles, ["src/a.ts", "src/b.ts"]);
			assert.strictEqual(loaded!.deferredMutations!.length, 1);
			assert.strictEqual(loaded!.deferredMutations![0].target, "src/c.ts");
			assert.strictEqual(loaded!.deferredMutations![0].issueId, "I-007");
			storage.close();
		} finally {
			delete process.env.PI_WORKTYPE;
			delete process.env.PI_TASK_ID;
			delete process.env.PI_PARENT_RUN_ID;
			delete process.env.PI_PARENT_ACTIVE_FILES;
			delete process.env.PI_PARENT_DEFERRED_MUTATIONS;
		}
	});

	it("falls back to empty arrays when parent env JSON is invalid", async () => {
		process.env.PI_WORKTYPE = "issue";
		process.env.PI_PARENT_RUN_ID = "parent-run-456";
		process.env.PI_PARENT_ACTIVE_FILES = "not-json";
		process.env.PI_PARENT_DEFERRED_MUTATIONS = "{invalid";
		try {
			await pi.handlers["session_start"]({ reason: "startup" }, ctx);
			const storage = new AgentStateStorage(baseDir);
			const loaded = storage.loadCurrent(baseDir);
			assert.strictEqual(loaded!.runType, "issue");
			assert.strictEqual(loaded!.parentRunId, "parent-run-456");
			assert.deepStrictEqual(loaded!.activeFiles, []);
			assert.deepStrictEqual(loaded!.deferredMutations, []);
			assert.ok(
				notifications.some(
					(n) => n.level === "warning" && n.msg.includes("active files") && n.msg.includes("empty list"),
				),
			);
			assert.ok(
				notifications.some(
					(n) => n.level === "warning" && n.msg.includes("deferred mutations") && n.msg.includes("empty list"),
				),
			);
			storage.close();
		} finally {
			delete process.env.PI_WORKTYPE;
			delete process.env.PI_PARENT_RUN_ID;
			delete process.env.PI_PARENT_ACTIVE_FILES;
			delete process.env.PI_PARENT_DEFERRED_MUTATIONS;
		}
	});

	it("updates lastAction on tool_result", async () => {
		await pi.handlers["session_start"]({ reason: "startup" }, ctx);
		await pi.handlers["tool_result"](
			{
				toolName: "read",
				isError: false,
				content: [{ type: "text", text: "file content" }],
			},
			ctx,
		);

		const storage = new AgentStateStorage(baseDir);
		const loaded = storage.loadCurrent(baseDir);
		assert.match(loaded!.lastAction!, /read success/);
		assert.match(loaded!.lastAction!, /file content/);
		storage.close();
	});

	it("updates lastAction on error tool_result", async () => {
		await pi.handlers["session_start"]({ reason: "startup" }, ctx);
		await pi.handlers["tool_result"](
			{
				toolName: "bash",
				isError: true,
				content: [{ type: "text", text: "command not found" }],
			},
			ctx,
		);

		const storage = new AgentStateStorage(baseDir);
		const loaded = storage.loadCurrent(baseDir);
		assert.match(loaded!.lastAction!, /bash error/);
		assert.match(loaded!.lastAction!, /command not found/);
		storage.close();
	});

	it("handles non-text and non-array content in tool_result", async () => {
		await pi.handlers["session_start"]({ reason: "startup" }, ctx);
		await pi.handlers["tool_result"](
			{
				toolName: "read",
				isError: false,
				content: [{ type: "image", url: "x" }],
			},
			ctx,
		);

		const storage = new AgentStateStorage(baseDir);
		const loaded = storage.loadCurrent(baseDir);
		assert.strictEqual(loaded!.lastAction, "read success");
		storage.close();
	});

	it("notifies when tool_result state update fails", async () => {
		await pi.handlers["session_start"]({ reason: "startup" }, ctx);

		const badDir = mkdtempSync(join(tmpdir(), "agent-state-bad-"));
		writeFileSync(join(badDir, "work"), "not a directory");
		const notes: { msg: string; level: string }[] = [];
		const badCtx = {
			cwd: badDir,
			ui: { notify: (msg: string, level: string) => notes.push({ msg, level }) },
		} as unknown as ExtensionContext;

		try {
			await pi.handlers["tool_result"](
				{ toolName: "read", isError: false, content: [{ type: "text", text: "x" }] },
				badCtx,
			);
			assert.ok(notes.some((n) => n.level === "error" && n.msg.includes("Agent state update failed")));
		} finally {
			rmSync(badDir, { recursive: true, force: true });
		}
	});

	it("notifies on initialization failure without throwing", async () => {
		// Create a file named "work" so mkdirSync for the state DB fails.
		writeFileSync(join(baseDir, "work"), "not a directory");
		await pi.handlers["session_start"]({ reason: "startup" }, ctx);
		assert.ok(notifications.some((n) => n.level === "error" && n.msg.includes("Agent state initialization failed")));
	});
});
