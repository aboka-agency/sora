/**
 * One File Per Run Guardrail
 *
 * Enforces a limited-file focus for each agent run:
 * - Within one run the assistant may modify at most `MAX_FILES_PER_RUN`
 *   distinct files via the built-in `edit` or `write` tools.
 * - Additional file modifications are blocked and recorded as deferred
 *   mutations in the run state, so they can be picked up later instead of
 *   being silently dropped.
 */

import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { AgentStateStorage, getCurrentRunId } from "./agent-state.ts";

const MODIFICATION_TOOLS = new Set(["edit", "write"]);
const MAX_FILES_PER_RUN = 2;
const MAX_DEFERRED_MUTATIONS_PER_RUN = 10;

class RunState {
	activeFiles = new Set<string>();
	deferredMutationCount = 0;
}

const runStates = new Map<string, RunState>();
const lockSourceToolCallIds = new Map<string, { runId: string; path: string }>();
const pendingModifications = new Map<string, string>();

function getRunState(runId: string): RunState {
	let state = runStates.get(runId);
	if (!state) {
		state = new RunState();
		runStates.set(runId, state);
	}
	return state;
}

function resetRunState(): void {
	const runId = getCurrentRunId();
	if (!runId) return;

	runStates.delete(runId);
	for (const [toolCallId, lock] of lockSourceToolCallIds) {
		if (lock.runId === runId) lockSourceToolCallIds.delete(toolCallId);
	}
}

function normalizePath(filePath: string, ctx: ExtensionContext): string {
	return path.resolve(ctx.cwd, filePath);
}

function persistActiveFiles(ctx: ExtensionContext, state: RunState): void {
	const runId = getCurrentRunId();
	if (!runId) return;

	const storage = new AgentStateStorage(ctx.cwd);
	try {
		storage.update(ctx.cwd, { activeFiles: Array.from(state.activeFiles) }, runId);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		ctx.ui.notify(`Guardrail failed to persist active files: ${message}`, "error");
	} finally {
		storage.close();
	}
}

export default function oneFilePerRunGuardrail(pi: ExtensionAPI) {
	// Each new agent run starts with a clean file focus.
	pi.on("session_start", resetRunState);
	pi.on("agent_start", resetRunState);

	// Remind the model of the rule before every run.
	pi.on("before_agent_start", async (event) => {
		const rule =
			`Modify at most ${MAX_FILES_PER_RUN} distinct files per agent run. If you discover issues in other files, call \`record_issue\` to capture them, then finish the current files first.`;
		const guidelines = event.systemPromptOptions.promptGuidelines ?? [];
		if (!guidelines.includes(rule)) {
			event.systemPromptOptions.promptGuidelines = [...guidelines, rule];
		}
	});

	// Lock in the target file on the first mutation attempt of the run.
	pi.on("tool_call", async (event, ctx) => {
		if (!MODIFICATION_TOOLS.has(event.toolName)) return;

		const target = (event.input as { path?: string }).path;
		if (!target) return;

		const runId = getCurrentRunId();
		if (!runId) return;

		const normalizedTarget = normalizePath(target, ctx);
		pendingModifications.set(event.toolCallId, normalizedTarget);

		// Allow creating Markdown files outside the issues directory without
		// consuming the per-run file budget. This lets the agent produce
		// documentation, plans, or notes while staying focused on a small set of
		// source files. Issues/ files remain strictly one-at-a-time.
		const isMarkdownWrite =
			event.toolName === "write" &&
			path.extname(normalizedTarget).toLowerCase() === ".md";
		const issuesDir = path.join(path.resolve(ctx.cwd), "issues") + path.sep;
		if (isMarkdownWrite && !normalizedTarget.startsWith(issuesDir)) {
			return;
		}

		const state = getRunState(runId);

		if (state.activeFiles.has(normalizedTarget)) {
			return;
		}

		if (state.activeFiles.size < MAX_FILES_PER_RUN) {
			state.activeFiles.add(normalizedTarget);
			lockSourceToolCallIds.set(event.toolCallId, { runId, path: normalizedTarget });
			persistActiveFiles(ctx, state);
			return;
		}

		// Another distinct file wants attention beyond the budget. Persist it as a
		// deferred mutation so the problem is not lost, then block the call.
		const activeList = Array.from(state.activeFiles).join('", "');
		if (state.deferredMutationCount < MAX_DEFERRED_MUTATIONS_PER_RUN) {
			state.deferredMutationCount++;
			const storage = new AgentStateStorage(ctx.cwd);
			try {
				storage.addDeferredMutation(ctx.cwd, {
					target,
					reason: `One-file-per-run guardrail: run focused on "${activeList}"`,
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				ctx.ui.notify(`Guardrail failed to persist deferred mutation: ${message}`, "error");
			} finally {
				storage.close();
			}
			ctx.ui.notify(`One-file guardrail: recorded deferred mutation for ${target}`, "warning");
		}

		return {
			block: true,
			reason: `One-file-per-run guardrail: this run is already focused on "${activeList}". Finish those files before working on "${target}". A deferred mutation has been recorded in the run state.`,
			terminate: false,
		};
	});

	// Release the lock only if the call that established it failed or was blocked.
	// Successful modifications keep the run focused on the active files.
	pi.on("tool_execution_end", async (event) => {
		const pendingPath = pendingModifications.get(event.toolCallId);
		if (!pendingPath) return;

		pendingModifications.delete(event.toolCallId);

		const lock = lockSourceToolCallIds.get(event.toolCallId);
		if (event.isError && lock && lock.path === pendingPath) {
			const state = runStates.get(lock.runId);
			if (state) state.activeFiles.delete(lock.path);
			lockSourceToolCallIds.delete(event.toolCallId);
		}
	});
}
