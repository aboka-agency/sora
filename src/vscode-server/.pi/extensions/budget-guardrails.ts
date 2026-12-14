/**
 * Budget Guardrails Extension
 *
 * Enforces budget-friendly, context-efficient, cache-friendly behavior
 * through programmable checks rather than prompt text alone.
 *
 * Install:
 * - Project-local: copy to .pi/extensions/budget-guardrails.ts
 * - Global: copy to ~/.pi/agent/extensions/budget-guardrails.ts
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
	type AgentBeforeSettleEvent,
	type BeforeAgentStartEvent,
	type ExtensionAPI,
	type ExtensionContext,
	type SessionStartEvent,
	type ToolCallEvent,
	type ToolResultEvent,
	type TurnStartEvent,
	isToolCallEventType,
} from "@earendil-works/pi-coding-agent";
import { AgentStateStorage } from "./agent-state.ts";

/** Thresholds tuned to cut token burn without breaking real workflows. */
const LARGE_FILE_LINES = 200;
const MAX_READ_CHUNK_LINES = 200;
const MAX_TOOL_OUTPUT_LINES = 300;
const CONTEXT_COMPACT_RATIO = 0.75;
const EDIT_VS_WRITE_RATIO = 0.3;

const TEST_COMMAND_PATTERNS = [
	/^npm test\b/,
	/^yarn test\b/,
	/^pnpm test\b/,
	/^node --test\b/,
	/^jest\b/,
	/^vitest\b/,
	/^pytest\b/,
	/^cargo test\b/,
	/^go test\b/,
	/^make test\b/,
	/^mvn test\b/,
	/^gradle test\b/,
];

/** Lightweight reminders for rules that are hard to enforce purely in code. */
const PROMPT_REMINDERS: readonly string[] = [
	"Be terse. No preamble, summary, or meta-commentary unless the user asks.",
	"Batch related reads, edits, or bash probes in one tool-call block when possible.",
	"Avoid speculative refactors outside the requested scope.",
];

/** Per-session mutable state for budget guardrails. */
class SessionState {
	lastEditAt = -1;
	lastTestAt = -1;
	lastReminderAt = -1;
	testReminderCount = 0;
	autoCompactCount = 0;
	turnCounter = 0;
}

const sessions = new Map<string, SessionState>();

function getSessionState(ctx: ExtensionContext): SessionState {
	const sessionId = ctx.sessionManager.getSessionId();
	let state = sessions.get(sessionId);
	if (!state) {
		state = new SessionState();
		sessions.set(sessionId, state);
	}
	return state;
}

function resetSessionState(ctx: ExtensionContext): void {
	sessions.delete(ctx.sessionManager.getSessionId());
}

/** Hard limits to prevent runaway loops. */
const MAX_TEST_REMINDERS = 2;
const MAX_AUTO_COMPACTS = 2;

function countLines(text: string): number {
	return text.split("\n").length;
}

function resolvePath(inputPath: string, ctx: ExtensionContext): string {
	if (path.isAbsolute(inputPath)) return inputPath;
	return path.join(ctx.cwd, inputPath);
}

function lineChangeRatio(existing: string, proposed: string): number {
	const a = existing.split("\n");
	const b = proposed.split("\n");
	const maxLen = Math.max(a.length, b.length);
	if (maxLen === 0) return 0;

	let diff = Math.abs(a.length - b.length);
	for (let i = 0; i < Math.min(a.length, b.length); i++) {
		if (a[i] !== b[i]) diff++;
	}
	return diff / maxLen;
}

function looksLikeTestCommand(command: string): boolean {
	const trimmed = command.trim();
	return TEST_COMMAND_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/**
 * Returns ids of issues in `issuesDir` whose front-matter status is OPEN.
 * Tolerates missing directories or malformed files.
 */
function loadOpenIssueIds(issuesDir: string): string[] {
	try {
		const names = fs.readdirSync(issuesDir);
		const ids: string[] = [];
		for (const name of names) {
			if (!/^I-\d{3,}\.md$/.test(name)) continue;
			const filePath = path.join(issuesDir, name);
			let content: string;
			try {
				content = fs.readFileSync(filePath, "utf8");
			} catch {
				continue;
			}
			const frontmatter = content.match(/^---\n([\s\S]*?)\n---/);
			if (!frontmatter) continue;
			const status = frontmatter[1].match(/^status:\s*(\S+)$/m)?.[1];
			if (status === "OPEN") {
				ids.push(name.replace(/\.md$/, ""));
			}
		}
		return ids.sort();
	} catch {
		return [];
	}
}

function buildCriticalFactsInstruction(activeFiles: string[], lastAction: string | undefined, openIssueIds: string[]): string {
	const lines = [
		"The following critical facts are IMMUTABLE and MUST survive compaction exactly:",
		"",
		`- Active files: ${activeFiles.length > 0 ? activeFiles.join(", ") : "(none)"}`,
	];
	if (lastAction !== undefined && lastAction.trim().length > 0) {
		lines.push(`- Last action: ${lastAction}`);
	}
	lines.push(`- Open issue ids: ${openIssueIds.length > 0 ? openIssueIds.join(", ") : "(none)"}`);
	lines.push("");
	lines.push("Preserve recent decisions, file changes, and test outcomes. Drop old tool output details.");
	return lines.join("\n");
}

function getTextContent(content: unknown[]): { text: string; item: { type: string; text: string } } | undefined {
	for (const item of content) {
		if (item && typeof item === "object" && "type" in item && (item as { type: string }).type === "text" && "text" in item) {
			return { text: (item as { text: string }).text, item: item as { type: string; text: string } };
		}
	}
	return undefined;
}

export default function budgetGuardrailsExtension(pi: ExtensionAPI) {
	// Reset per-session loop counters so a fresh session gets a fresh budget.
	pi.on("session_start", async (_event: SessionStartEvent, ctx: ExtensionContext) => {
		resetSessionState(ctx);
	});

	// Inject lightweight behavioral reminders.
	pi.on("before_agent_start", async (event: BeforeAgentStartEvent) => {
		const existing = event.systemPromptOptions.promptGuidelines ?? [];
		const missing = PROMPT_REMINDERS.filter((rule) => !existing.includes(rule));
		if (missing.length > 0) {
			event.systemPromptOptions.promptGuidelines = [...existing, ...missing];
		}
	});

	// ---- Rule: read large files with offset/limit ---------------------------------
	pi.on("tool_call", async (event: ToolCallEvent, ctx: ExtensionContext) => {
		if (!isToolCallEventType("read", event)) return;

		const { path: filePath, offset, limit } = event.input;
		if (offset !== undefined || limit !== undefined) return;

		const fullPath = resolvePath(filePath, ctx);
		let stats: fs.Stats;
		try {
			stats = fs.statSync(fullPath);
		} catch {
			return;
		}
		if (!stats.isFile()) return;

		const content = fs.readFileSync(fullPath, "utf8");
		if (countLines(content) > LARGE_FILE_LINES) {
			event.input.offset = 0;
			event.input.limit = MAX_READ_CHUNK_LINES;
			ctx.ui.notify(`Guardrail: chunked read of ${filePath}`, "info");
		}
	});

	// ---- Rule: prefer exact edit over full-file rewrite ---------------------------
	pi.on("tool_call", async (event: ToolCallEvent, ctx: ExtensionContext) => {
		if (!isToolCallEventType("write", event)) return;

		const { path: filePath, content: proposed } = event.input;
		const fullPath = resolvePath(filePath, ctx);

		let existing: string;
		try {
			existing = fs.readFileSync(fullPath, "utf8");
		} catch {
			return;
		}

		if (lineChangeRatio(existing, proposed) < EDIT_VS_WRITE_RATIO) {
			return {
				block: true,
				reason: `Guardrail: ${filePath} already exists and the change is small (${Math.round(lineChangeRatio(existing, proposed) * 100)}% diff). Use edit instead of write to keep context and diffs small.`,
				terminate: false,
			};
		}
	});

	// ---- Rule: track edits vs tests -----------------------------------------------
	pi.on("tool_result", async (event: ToolResultEvent, ctx: ExtensionContext) => {
		const state = getSessionState(ctx);
		if (event.toolName === "edit" || event.toolName === "write") {
			state.lastEditAt = state.turnCounter;
			return;
		}

		if (event.toolName === "bash") {
			const command = (event.input as { command?: string }).command ?? "";
			if (looksLikeTestCommand(command)) {
				state.lastTestAt = state.turnCounter;
			}
		}
	});

	// ---- Rule: truncate oversized tool results ------------------------------------
	pi.on("tool_result", async (event: ToolResultEvent, ctx: ExtensionContext) => {
		if (event.isError) return;

		const found = getTextContent(event.content as unknown[]);
		if (!found) return;

		const lines = found.text.split("\n");
		if (lines.length <= MAX_TOOL_OUTPUT_LINES) return;

		const head = lines.slice(0, 200).join("\n");
		const tail = lines.slice(-50).join("\n");
		const omitted = lines.length - 250;
		const note = `\n\n[Guardrail: output truncated; ${omitted} lines omitted. Narrow the command or use offset/limit to fetch the rest.]\n`;
		found.item.text = `${head}\n\n... ${omitted} lines omitted ...\n\n${tail}${note}`;

		ctx.ui.notify(`Guardrail: truncated ${event.toolName} output (${lines.length} lines)`, "info");
	});

	// ---- Rule: warm the prompt cache whenever possible ----------------------------
	pi.on("cache_warming_decision", async () => {
		return { action: "warm" as const };
	});

	// ---- Rule: compact automatically when context fills up ------------------------
	pi.on("turn_start", async (_event: TurnStartEvent, ctx: ExtensionContext) => {
		const state = getSessionState(ctx);
		state.turnCounter++;

		const usage = ctx.getContextUsage();
		const model = ctx.model;
		if (!usage || !model?.contextWindow) return;

		const threshold = model.contextWindow * CONTEXT_COMPACT_RATIO;
		if (usage.tokens != null && usage.tokens > threshold) {
			if (state.autoCompactCount >= MAX_AUTO_COMPACTS) {
				ctx.ui.notify(`Guardrail: context at ${usage.tokens}/${model.contextWindow} tokens; auto-compact cap reached.`, "warning");
				return;
			}
			state.autoCompactCount++;
			ctx.ui.notify(`Guardrail: context at ${usage.tokens}/${model.contextWindow} tokens; compacting (${state.autoCompactCount}/${MAX_AUTO_COMPACTS}).`, "warning");

			let customInstructions: string;
			const storage = new AgentStateStorage(ctx.cwd);
			try {
				const agentState = storage.loadCurrent(ctx.cwd);
				const activeFiles = agentState?.activeFiles ?? [];
				const lastAction = agentState?.lastAction;
				const issuesDir = path.join(ctx.cwd, "issues");
				const openIssueIds = loadOpenIssueIds(issuesDir);
				customInstructions = buildCriticalFactsInstruction(activeFiles, lastAction, openIssueIds);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				ctx.ui.notify(`Guardrail: failed to load critical facts for compaction: ${message}`, "error");
				customInstructions = "Preserve recent decisions, file changes, and test outcomes. Drop old tool output details.";
			} finally {
				storage.close();
			}

			ctx.compact({ customInstructions });
		}
	});

	// ---- Rule: remind to run tests after edits before settling --------------------
	pi.on("agent_before_settle", async (event: AgentBeforeSettleEvent, ctx: ExtensionContext) => {
		const state = getSessionState(ctx);
		if (state.lastEditAt <= state.lastTestAt) return;
		if (state.lastReminderAt >= state.lastEditAt) return;
		if (state.testReminderCount >= MAX_TEST_REMINDERS) return;

		state.testReminderCount++;
		state.lastReminderAt = state.turnCounter;

		return {
			entries: [
				...event.entries,
				{
					type: "custom_message",
					customType: "budget-guardrail-reminder",
					content: "You have edited files since the last test run. Run the relevant tests before finishing.",
					display: false,
				},
			],
			continue: true,
		};
	});
}
