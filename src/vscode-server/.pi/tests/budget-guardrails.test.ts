import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it, beforeEach } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import budgetGuardrailsExtension from "../extensions/budget-guardrails.ts";
import { AgentStateStorage } from "../extensions/agent-state.ts";

interface MockHandlers {
	[key: string]: (event: unknown, ctx: ExtensionContext) => Promise<unknown>;
}

let sessionCounter = 0;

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

function makeCtx(overrides?: Partial<ExtensionContext>): ExtensionContext {
	const sessionId = `session-${++sessionCounter}`;
	return {
		cwd: "/workspaces/Sora",
		ui: {
			notify: () => {},
		},
		sessionManager: {
			getSessionId: () => sessionId,
		},
		model: undefined,
		getContextUsage: () => undefined,
		compact: () => {},
		...overrides,
	} as unknown as ExtensionContext;
}

describe("budgetGuardrailsExtension", () => {
	let pi: ReturnType<typeof createMockPi>;

	beforeEach(() => {
		pi = createMockPi();
		budgetGuardrailsExtension(pi);
	});

	it("injects prompt reminders on before_agent_start", async () => {
		const event = { systemPromptOptions: { promptGuidelines: [] as string[] } };
		await pi.handlers["before_agent_start"]?.(event, makeCtx());
		assert.ok(
			event.systemPromptOptions.promptGuidelines.some((g: string) =>
				g.includes("Be terse"),
			),
			"expected terse reminder",
		);
		assert.ok(
			event.systemPromptOptions.promptGuidelines.some((g: string) =>
				g.includes("Batch related reads"),
			),
			"expected batch reminder",
		);
	});

	it("does not duplicate prompt reminders", async () => {
		const rule = "Be terse. No preamble, summary, or meta-commentary unless the user asks.";
		const event = { systemPromptOptions: { promptGuidelines: [rule] } };
		await pi.handlers["before_agent_start"]?.(event, makeCtx());
		assert.strictEqual(event.systemPromptOptions.promptGuidelines.length, 3);
	});

	it("reminds to run tests after an edit and before settle", async () => {
		const ctx = makeCtx();
		await pi.handlers["session_start"]?.({}, ctx);
		await pi.handlers["tool_result"]?.(
			{ toolName: "edit", input: {}, content: [] },
			ctx,
		);

		const event = { entries: [] as unknown[] };
		const result = (await pi.handlers["agent_before_settle"]?.(event, ctx)) as {
			entries: unknown[];
			continue: boolean;
		};

		assert.ok(result, "expected reminder result");
		assert.strictEqual(result.entries.length, 1);
		assert.strictEqual(result.continue, true);
	});

	it("does not remind when tests ran after the latest edit", async () => {
		const ctx = makeCtx();
		await pi.handlers["session_start"]?.({}, ctx);
		await pi.handlers["tool_result"]?.(
			{ toolName: "edit", input: {}, content: [] },
			ctx,
		);
		await pi.handlers["tool_result"]?.(
			{ toolName: "bash", input: { command: "npm test" }, content: [] },
			ctx,
		);

		const event = { entries: [] as unknown[] };
		const result = await pi.handlers["agent_before_settle"]?.(event, ctx);

		assert.strictEqual(result, undefined);
	});

	it("caps test reminders at MAX_TEST_REMINDERS", async () => {
		const ctx = makeCtx();
		await pi.handlers["session_start"]?.({}, ctx);

		for (let i = 0; i < 4; i++) {
			await pi.handlers["tool_result"]?.(
				{ toolName: "edit", input: {}, content: [] },
				ctx,
			);
			const event = { entries: [] as unknown[] };
			await pi.handlers["agent_before_settle"]?.(event, ctx);
		}

		// Only the first two settle attempts should produce reminders.
		let reminders = 0;
		for (let i = 0; i < 4; i++) {
			await pi.handlers["tool_result"]?.(
				{ toolName: "edit", input: {}, content: [] },
				ctx,
			);
			const event = { entries: [] as unknown[] };
			const result = await pi.handlers["agent_before_settle"]?.(event, ctx);
			if (result) reminders++;
		}
		assert.strictEqual(reminders, 0);
	});

	it("keeps each session's counters isolated", async () => {
		const ctxA = makeCtx();
		const ctxB = makeCtx();

		await pi.handlers["session_start"]?.({}, ctxA);
		await pi.handlers["session_start"]?.({}, ctxB);

		await pi.handlers["tool_result"]?.(
			{ toolName: "edit", input: {}, content: [] },
			ctxA,
		);

		// Session B should not see session A's edit.
		const eventB = { entries: [] as unknown[] };
		const resultB = await pi.handlers["agent_before_settle"]?.(eventB, ctxB);
		assert.strictEqual(resultB, undefined);

		// Session A should still be reminded.
		const eventA = { entries: [] as unknown[] };
		const resultA = await pi.handlers["agent_before_settle"]?.(eventA, ctxA);
		assert.ok(resultA);
	});

	it("injects active files and open issue ids into auto-compact instructions", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-guardrails-test-"));
		const issuesDir = path.join(tmpDir, "issues");
		fs.mkdirSync(issuesDir, { recursive: true });

		const issueFile = (id: string, status: string) => `---
id: ${id}
timestamp: 2024-01-01T00:00:00Z
status: ${status}
---

# ${id}

## What Went Wrong
x

## When It Happened
x

## Conditions During the Run
x

## Error Message
\`\`\`
x
\`\`\`

## Traceback / Stack Trace
\`\`\`
x
\`\`\`
`;

		fs.writeFileSync(path.join(issuesDir, "I-001.md"), issueFile("I-001", "OPEN"), "utf8");
		fs.writeFileSync(path.join(issuesDir, "I-002.md"), issueFile("I-002", "RESOLVED"), "utf8");
		fs.writeFileSync(path.join(issuesDir, "I-003.md"), issueFile("I-003", "OPEN"), "utf8");

		const storage = new AgentStateStorage(tmpDir);
		storage.save({
			cwd: tmpDir,
			runId: "run-test",
			runType: "main",
			startedAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			activeFiles: ["src/foo.ts", "src/bar.ts"],
			lastAction: "edit success: patched foo.ts",
		});
		storage.close();

		let compactInstructions: string | undefined;
		const ctx = makeCtx({
			cwd: tmpDir,
			model: { contextWindow: 10000 } as ExtensionContext["model"],
			getContextUsage: () => ({ tokens: 8000, contextWindow: 10000, percent: 80 }),
			compact: (options: { customInstructions?: string }) => {
				compactInstructions = options.customInstructions;
			},
		});

		await pi.handlers["turn_start"]?.({}, ctx);

		try {
			assert.ok(compactInstructions, "expected compact to be called with customInstructions");
			assert.ok(compactInstructions.includes("src/foo.ts"), "expected active file src/foo.ts");
			assert.ok(compactInstructions.includes("src/bar.ts"), "expected active file src/bar.ts");
			assert.ok(compactInstructions.includes("I-001"), "expected open issue I-001");
			assert.ok(compactInstructions.includes("I-003"), "expected open issue I-003");
			assert.ok(!compactInstructions.includes("I-002"), "expected resolved issue I-002 to be excluded");
			assert.ok(compactInstructions.includes("IMMUTABLE"), "expected critical facts marker");
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
