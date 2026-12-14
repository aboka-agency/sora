import assert from "node:assert";
import { chmodSync, existsSync, readdirSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, beforeEach, afterEach } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import agentStateExtension from "../extensions/agent-state.ts";
import oneFilePerRunGuardrail from "../extensions/one-file-per-run.ts";
import { AgentStateStorage } from "../extensions/agent-state.ts";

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

function makeCtx(baseDir: string): ExtensionContext {
	return {
		cwd: baseDir,
		ui: { notify: () => {} },
	} as unknown as ExtensionContext;
}

function makeToolCall(toolName: string, filePath: string, toolCallId: string) {
	return {
		toolName,
		input: { path: filePath },
		toolCallId,
	};
}

function makeSessionStartEvent(): { reason: string } {
	return { reason: "startup" };
}

describe("one-file-per-run guardrail state integration", () => {
	let baseDir: string;
	let pi: ReturnType<typeof createMockPi>;
	let ctx: ExtensionContext;
	let storage: AgentStateStorage;

	beforeEach(async () => {
		baseDir = mkdtempSync(join(tmpdir(), "guardrail-test-"));
		pi = createMockPi();
		agentStateExtension(pi);
		oneFilePerRunGuardrail(pi);
		const messages: { msg: string; level: string }[] = [];
		ctx = {
			cwd: baseDir,
			ui: {
				notify: (msg: string, level: string) => {
					messages.push({ msg, level });
				},
			},
		} as unknown as ExtensionContext;
		storage = new AgentStateStorage(baseDir);

		// Reset guardrail state and initialize agent state for a new run.
		assert.ok(pi.handlers["agent_start"], "agent_start handler not registered");
		assert.ok(pi.handlers["session_start"], "session_start handler not registered");
		await pi.handlers["agent_start"]?.({}, ctx);
		await pi.handlers["session_start"]?.(makeSessionStartEvent(), ctx);
		const problems = messages.filter((m) => m.level === "error" || m.level === "warning");
		if (problems.length > 0) {
			throw new Error(`Extension problems during setup: ${problems.map((m) => m.msg).join("; ")}`);
		}
	});

	afterEach(() => {
		storage.close();
		rmSync(baseDir, { recursive: true, force: true });
	});

	it("allows the first two distinct files and persists them as active", async () => {
		const first = await pi.handlers["tool_call"](makeToolCall("edit", "src/a.ts", "tc1"), ctx);
		const second = await pi.handlers["tool_call"](makeToolCall("write", "src/b.ts", "tc2"), ctx);

		assert.strictEqual(first, undefined);
		assert.strictEqual(second, undefined);

		const state = storage.loadCurrent(baseDir);
		assert.notStrictEqual(state, undefined);
		assert.deepStrictEqual(state!.activeFiles.sort(), [join(baseDir, "src/a.ts"), join(baseDir, "src/b.ts")].sort());
		assert.deepStrictEqual(state!.deferredMutations, []);
	});

	it("blocks a third distinct file and records a deferred mutation", async () => {
		await pi.handlers["tool_call"](makeToolCall("edit", "src/a.ts", "tc1"), ctx);
		await pi.handlers["tool_call"](makeToolCall("edit", "src/b.ts", "tc2"), ctx);

		const third = await pi.handlers["tool_call"](makeToolCall("edit", "src/c.ts", "tc3"), ctx);
		assert.notStrictEqual(third, undefined);
		assert.strictEqual((third as { block: boolean }).block, true);

		const issuesDir = join(baseDir, "issues");
		assert.strictEqual(existsSync(issuesDir), false, "expected no issues directory");

		const state = storage.loadCurrent(baseDir);
		assert.strictEqual(state!.activeFiles.length, 2);
		assert.strictEqual(state!.deferredMutations?.length, 1);
		assert.strictEqual(state!.deferredMutations![0].target, "src/c.ts");
		assert.strictEqual(state!.deferredMutations![0].issueId, undefined);
	});

	it("does not double-count edits to the same active file", async () => {
		await pi.handlers["tool_call"](makeToolCall("edit", "src/a.ts", "tc1"), ctx);
		await pi.handlers["tool_call"](makeToolCall("edit", "src/a.ts", "tc2"), ctx);
		const second = await pi.handlers["tool_call"](makeToolCall("edit", "src/b.ts", "tc3"), ctx);

		assert.strictEqual(second, undefined);

		const state = storage.loadCurrent(baseDir);
		assert.strictEqual(state!.activeFiles.length, 2);
		assert.deepStrictEqual(state!.deferredMutations, []);
	});

	it("exempts new markdown writes outside issues from the active-file budget", async () => {
		await pi.handlers["tool_call"](makeToolCall("edit", "src/a.ts", "tc1"), ctx);
		const md = await pi.handlers["tool_call"](makeToolCall("write", "docs/plan.md", "tc2"), ctx);
		const second = await pi.handlers["tool_call"](makeToolCall("edit", "src/b.ts", "tc3"), ctx);

		assert.strictEqual(md, undefined);
		assert.strictEqual(second, undefined);

		const state = storage.loadCurrent(baseDir);
		assert.strictEqual(state!.activeFiles.length, 2);
		assert.ok(!state!.activeFiles.some((f) => f.endsWith("docs/plan.md")));
	});

	it("injects the one-file-per-run rule into system prompt guidelines", async () => {
		const event = { systemPromptOptions: { promptGuidelines: [] as string[] } };
		await pi.handlers["before_agent_start"]?.(event, ctx);
		assert.ok(
			event.systemPromptOptions.promptGuidelines.some((g) =>
				g.includes("Modify at most 2 distinct files per agent run"),
			),
			"expected rule in prompt guidelines",
		);
	});

	it("does not duplicate the rule if it is already present", async () => {
		const rule =
			"Modify at most 2 distinct files per agent run. If you discover issues in other files, call `record_issue` to capture them, then finish the current files first.";
		const event = { systemPromptOptions: { promptGuidelines: [rule] } };
		await pi.handlers["before_agent_start"]?.(event, ctx);
		assert.strictEqual(event.systemPromptOptions.promptGuidelines.length, 1);
	});

	it("notifies when persisting active files fails", async () => {
		const messages: { msg: string; level: string }[] = [];
		const errorCtx = {
			...ctx,
			ui: { notify: (msg: string, level: string) => messages.push({ msg, level }) },
		} as unknown as ExtensionContext;
		const dbPath = join(baseDir, "work", "agent-state.sqlite");
		chmodSync(dbPath, 0o444);
		try {
			await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/a.ts", "tc1"), errorCtx);
			const error = messages.find((m) => m.msg.includes("Guardrail failed to persist active files"));
			assert.ok(error, "expected persist active files error notification");
			assert.strictEqual(error.level, "error");
		} finally {
			chmodSync(dbPath, 0o644);
		}
	});

	it("notifies when persisting a deferred mutation fails", async () => {
		const messages: { msg: string; level: string }[] = [];
		const errorCtx = {
			...ctx,
			ui: { notify: (msg: string, level: string) => messages.push({ msg, level }) },
		} as unknown as ExtensionContext;
		await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/a.ts", "tc1"), errorCtx);
		await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/b.ts", "tc2"), errorCtx);
		const dbPath = join(baseDir, "work", "agent-state.sqlite");
		chmodSync(dbPath, 0o444);
		try {
			await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/c.ts", "tc3"), errorCtx);
			const error = messages.find((m) => m.msg.includes("Guardrail failed to persist deferred mutation"));
			assert.ok(error, "expected persist deferred mutation error notification");
			assert.strictEqual(error.level, "error");
		} finally {
			chmodSync(dbPath, 0o644);
		}
	});

	it("releases the active-file lock when the locking tool call errors", async () => {
		await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/a.ts", "tc1"), ctx);
		// Unknown tool call id should return early without changes.
		await pi.handlers["tool_execution_end"]?.({ toolCallId: "unknown", isError: true }, ctx);
		// Error on the call that established the lock should release the file.
		await pi.handlers["tool_execution_end"]?.({ toolCallId: "tc1", isError: true }, ctx);
		// Now two new distinct files should be allowed because a.ts was released.
		const second = await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/b.ts", "tc2"), ctx);
		const third = await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/c.ts", "tc3"), ctx);
		assert.strictEqual(second, undefined);
		assert.strictEqual(third, undefined);
	});

	it("ignores non-modification tool calls", async () => {
		const result = await pi.handlers["tool_call"]?.(makeToolCall("read", "src/a.ts", "tc1"), ctx);
		assert.strictEqual(result, undefined);
		const state = storage.loadCurrent(baseDir);
		assert.deepStrictEqual(state!.activeFiles, []);
	});

	it("ignores modification tool calls without a path", async () => {
		const result = await pi.handlers["tool_call"]?.(
			{ toolName: "edit", input: {}, toolCallId: "tc1" },
			ctx,
		);
		assert.strictEqual(result, undefined);
		const state = storage.loadCurrent(baseDir);
		assert.deepStrictEqual(state!.activeFiles, []);
	});

	it("counts markdown writes inside the issues directory toward the budget", async () => {
		await pi.handlers["tool_call"]?.(makeToolCall("write", "issues/plan.md", "tc1"), ctx);
		await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/a.ts", "tc2"), ctx);
		const third = await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/b.ts", "tc3"), ctx);
		assert.notStrictEqual(third, undefined);
		assert.strictEqual((third as { block: boolean }).block, true);
	});

	it("stops recording deferred mutations after the per-run limit", async () => {
		await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/a.ts", "tc1"), ctx);
		await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/b.ts", "tc2"), ctx);
		for (let i = 0; i < 12; i++) {
			await pi.handlers["tool_call"]?.(makeToolCall("edit", `src/extra-${i}.ts`, `tc-extra-${i}`), ctx);
		}
		const issuesDir = join(baseDir, "issues");
		assert.strictEqual(existsSync(issuesDir), false, "expected no issues directory");
		const state = storage.loadCurrent(baseDir);
		assert.strictEqual(state!.deferredMutations?.length, 10);
	});

	it("keeps the active-file lock when the locking tool call succeeds", async () => {
		await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/a.ts", "tc1"), ctx);
		await pi.handlers["tool_execution_end"]?.({ toolCallId: "tc1", isError: false }, ctx);
		const second = await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/b.ts", "tc2"), ctx);
		assert.strictEqual(second, undefined);
	});

	it("does not release a lock when an error comes from a call that did not establish it", async () => {
		await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/a.ts", "tc1"), ctx);
		await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/a.ts", "tc2"), ctx);
		await pi.handlers["tool_execution_end"]?.({ toolCallId: "tc2", isError: true }, ctx);
		const second = await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/b.ts", "tc3"), ctx);
		assert.strictEqual(second, undefined);
	});

	it("gives each run its own active-file budget", async () => {
		// Fill the budget for the first run.
		await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/a.ts", "tc1"), ctx);
		await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/b.ts", "tc2"), ctx);
		const blockedInFirst = await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/c.ts", "tc3"), ctx);
		assert.strictEqual((blockedInFirst as { block: boolean }).block, true);

		// Start a second run and verify it has a fresh budget.
		await pi.handlers["agent_start"]?.({}, ctx);
		await pi.handlers["session_start"]?.(makeSessionStartEvent(), ctx);

		const firstInSecond = await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/x.ts", "tc4"), ctx);
		const secondInSecond = await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/y.ts", "tc5"), ctx);
		const blockedInSecond = await pi.handlers["tool_call"]?.(makeToolCall("edit", "src/z.ts", "tc6"), ctx);

		assert.strictEqual(firstInSecond, undefined);
		assert.strictEqual(secondInSecond, undefined);
		assert.strictEqual((blockedInSecond as { block: boolean }).block, true);
	});
});
