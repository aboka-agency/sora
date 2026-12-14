/**
 * Task Orchestrator Extension
 *
 * Provides two tools:
 *   - task_scheduler: queue, list, load, and manage background tasks.
 *   - task_runner: execute queued tasks by spawning clean pi subprocesses
 *     with isolated context windows.
 *
 * Tasks can be loaded from /work/tasks/T**.md files or added inline.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { runTask, type RunResult } from "./runner.ts";
import { TaskScheduler, type Task, type WorkType } from "./scheduler.ts";
import { AgentStateStorage, type AgentState } from "../agent-state.ts";
import { readPackageScripts, runChecks } from "../done.ts";

const DEFAULT_QUEUE_FILE = "/work/tasks/queue.json";
const DEFAULT_TASKS_DIR = "/work/tasks";
const DEFAULT_MAX_PARALLEL = 3;

// One shared scheduler per process. Persists to disk so queue survives /reload.
const scheduler = new TaskScheduler(DEFAULT_QUEUE_FILE);

const TaskItemSchema = Type.Object({
	id: Type.Optional(Type.String({ description: "Optional stable task id" })),
	agent: Type.String({ description: "Agent name or role" }),
	prompt: Type.String({ description: "Instruction for the agent" }),
	cwd: Type.Optional(Type.String({ description: "Working directory for the subagent" })),
	priority: Type.Optional(Type.Number({ description: "Higher numbers run earlier", default: 0 })),
	dependsOn: Type.Optional(Type.Array(Type.String(), { description: "Task ids that must complete first", default: [] })),
	exclusiveResources: Type.Optional(
		Type.Array(Type.String(), { description: "Resource identifiers this task needs exclusive access to", default: [] }),
	),
	worktype: Type.Optional(
		StringEnum(["issue", "task"] as const, {
			description: "Whether this subagent fixes an issue (cannot create issues) or does general work",
			default: "task",
		}),
	),
});

const SchedulerParams = Type.Object({
	action: StringEnum(["add", "load", "list", "remove", "clear"] as const, {
		description: "Action to perform on the task queue",
	}),
	task: Type.Optional(TaskItemSchema),
	id: Type.Optional(Type.String({ description: "Task id for remove" })),
	dir: Type.Optional(Type.String({ description: "Directory to load tasks from", default: DEFAULT_TASKS_DIR })),
	defaultAgent: Type.Optional(Type.String({ description: "Default agent for loaded tasks", default: "worker" })),
});

const RunnerParams = Type.Object({
	action: StringEnum(["run", "status"] as const, { description: "Run queued tasks or check status" }),
	maxParallel: Type.Optional(Type.Number({ description: "Max concurrent subagents", default: DEFAULT_MAX_PARALLEL })),
	agentScope: Type.Optional(
		StringEnum(["user", "project", "both"] as const, {
			description: "Where to look for agent definitions",
			default: "user",
		}),
	),
	continueOnFailure: Type.Optional(
		Type.Boolean({ description: "Whether to keep running dependents of failed tasks", default: false }),
	),
});

async function mapWithConcurrencyLimit<TIn, TOut>(
	items: TIn[],
	concurrency: number,
	fn: (item: TIn) => Promise<TOut>,
): Promise<TOut[]> {
	if (items.length === 0) return [];
	const limit = Math.max(1, Math.min(concurrency, items.length));
	const results: TOut[] = new Array(items.length);
	let nextIndex = 0;

	const workers = new Array(limit).fill(null).map(async () => {
		while (true) {
			const current = nextIndex++;
			if (current >= items.length) return;
			results[current] = await fn(items[current]);
		}
	});

	await Promise.all(workers);
	return results;
}

function isEditingTask(task: { worktype?: WorkType; exclusiveResources: string[] }): boolean {
	return task.worktype === "issue" || task.exclusiveResources.length > 0;
}

function resourcesOverlap(a: string[], b: string[]): boolean {
	if (a.length === 0 || b.length === 0) return false;
	for (const r of a) {
		if (b.includes(r)) return true;
	}
	return false;
}

/** Build a batch of ready tasks that respects exclusive-resource conflicts. */
function buildBatch(ready: Task[], maxParallel: number): Task[] {
	const batch: Task[] = [];
	const selectedResources: string[] = [];
	for (const task of ready) {
		if (batch.length >= maxParallel) break;
		if (resourcesOverlap(task.exclusiveResources, selectedResources)) continue;
		batch.push(task);
		selectedResources.push(...task.exclusiveResources);
	}
	return batch;
}

interface TaskResultManifest {
	taskId: string;
	status: string;
	output?: string;
	usage: RunResult["usage"];
	changedFiles: string[];
}

async function readResultManifest(cwd: string, taskId: string): Promise<TaskResultManifest | undefined> {
	try {
		const raw = await fs.promises.readFile(path.join(cwd, "work/results", `${taskId}.json`), "utf8");
		return JSON.parse(raw) as TaskResultManifest;
	} catch {
		return undefined;
	}
}

export default function taskOrchestratorExtension(pi: ExtensionAPI) {
	// Reset transient running states on session start; pending/completed states
	// are restored from disk by the shared scheduler.
	pi.on("session_start", async () => {
		for (const task of scheduler.list()) {
			if (task.status === "running") {
				scheduler.markFailed(task.id, "Session restarted while task was running.");
			}
		}
	});

	pi.registerTool({
		name: "task_scheduler",
		label: "Task Scheduler",
		description: "Manage a queue of background tasks. Load from /work/tasks/T**.md, add inline, list, remove, or clear tasks.",
		parameters: SchedulerParams,

		async execute(_toolCallId, params, _signal, _onUpdate, _ctx): Promise<AgentToolResult<unknown>> {
			switch (params.action) {
				case "add": {
					if (!params.task) return { isError: true, content: [{ type: "text", text: "Missing task" }], details: {} };
					const entry = scheduler.add({
						...params.task,
						priority: params.task.priority ?? 0,
						dependsOn: params.task.dependsOn ?? [],
						exclusiveResources: params.task.exclusiveResources ?? [],
						worktype: (params.task.worktype as WorkType | undefined) ?? "task",
					});
					return {
						content: [{ type: "text", text: `Scheduled task ${entry.id} (${entry.agent})` }],
						details: { task: entry },
					};
				}

				case "load": {
					const dir = params.dir ?? DEFAULT_TASKS_DIR;
					const added = scheduler.loadFromDirectory(dir, params.defaultAgent ?? "worker");
					return {
						content: [{ type: "text", text: `Loaded ${added} tasks from ${dir}` }],
						details: {},
					};
				}

				case "list": {
					const tasks = scheduler.list();
					if (tasks.length === 0) {
						return { content: [{ type: "text", text: "Queue is empty." }], details: {} };
					}
					const lines = tasks.map((t) => `- [${t.status}] ${t.id}: ${t.agent} (priority ${t.priority})`);
					return {
						content: [{ type: "text", text: lines.join("\n") }],
						details: { tasks },
					};
				}

				case "remove": {
					if (!params.id) return { isError: true, content: [{ type: "text", text: "Missing id" }], details: {} };
					const removed = scheduler.remove(params.id);
					return {
						content: [{ type: "text", text: removed ? `Removed ${params.id}` : `Task ${params.id} not found` }],
						details: {},
					};
				}

				case "clear": {
					scheduler.clear();
					return { content: [{ type: "text", text: "Queue cleared." }], details: {} };
				}

				default: {
					return { isError: true, content: [{ type: "text", text: `Unknown action: ${params.action}` }], details: {} };
				}
			}
		},
	});

	pi.registerTool({
		name: "task_runner",
		label: "Task Runner",
		description: "Run queued tasks by spawning isolated pi subagents. Supports parallel execution and dependency ordering.",
		parameters: RunnerParams,

		async execute(_toolCallId, params, signal, onUpdate, ctx): Promise<AgentToolResult<unknown>> {
			if (params.action === "status") {
				const tasks = scheduler.list();
				const pending = tasks.filter((t) => t.status === "pending").length;
				const running = tasks.filter((t) => t.status === "running").length;
				const completed = tasks.filter((t) => t.status === "completed").length;
				const failed = tasks.filter((t) => t.status === "failed" || t.status === "skipped").length;
				return {
					content: [
						{
							type: "text",
							text: `Queue status: ${pending} pending, ${running} running, ${completed} completed, ${failed} failed/skipped (total ${tasks.length})`,
						},
					],
					details: { tasks },
				};
			}

			const agentScope: "user" | "project" | "both" =
				params.agentScope === "user" || params.agentScope === "project" || params.agentScope === "both"
					? params.agentScope
					: "user";
			const parentModel = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;

			const parentStorage = new AgentStateStorage(ctx.cwd);
			let parentState: AgentState | undefined;
			try {
				parentState = parentStorage.loadCurrent(ctx.cwd);
			} finally {
				parentStorage.close();
			}

			const results: Record<string, RunResult> = {};

			while (!scheduler.isDone()) {
				if (signal?.aborted) {
					return { isError: true, content: [{ type: "text", text: "Task run aborted by user." }], details: {} };
				}

				const ready = scheduler.ready();
				if (ready.length === 0) {
					// No ready tasks but queue not done means a dependency cycle or missing deps.
					const stuck = scheduler.pending();
					for (const t of stuck) scheduler.markSkipped(t.id, "Dependencies unsatisfied or cycle detected.");
					break;
				}

				const batchMax = Math.max(
					1,
					params.maxParallel ?? (ready.some(isEditingTask) ? 1 : DEFAULT_MAX_PARALLEL),
				);
				const batch = buildBatch(ready, batchMax);
				for (const task of batch) scheduler.markRunning(task.id);

				const batchResults = await mapWithConcurrencyLimit(batch, batchMax, async (task) => {
					const runResult = await runTask(task, {
						parentCwd: ctx.cwd,
						parentModel,
						agentScope,
						signal,
						parentRunId: parentState?.runId,
						parentActiveFiles: parentState?.activeFiles,
						parentDeferredMutations: parentState?.deferredMutations,
					});

					if (runResult.status === "completed") {
						scheduler.markCompleted(task.id, runResult.output);
					} else if (runResult.status === "aborted") {
						scheduler.markSkipped(task.id, runResult.output);
					} else {
						scheduler.markFailed(task.id, runResult.output);
					}

					onUpdate?.({
						content: [{ type: "text", text: `[${task.id}] ${runResult.status}: ${runResult.output.slice(0, 200)}` }],
						details: { result: runResult },
					});

					return runResult;
				});

				for (const r of batchResults) results[r.taskId] = r;

				// Optionally skip dependents of failed tasks.
				if (!params.continueOnFailure) {
					const failedIds = new Set(batchResults.filter((r) => r.status !== "completed").map((r) => r.taskId));
					for (const t of scheduler.pending()) {
						if (t.dependsOn.some((dep) => failedIds.has(dep))) {
							scheduler.markSkipped(t.id, `Dependency ${t.dependsOn.find((dep) => failedIds.has(dep))} failed.`);
						}
					}
				}
			}

			let checkResults;
			let checkSummary = "";
			if (!signal?.aborted) {
				const scripts = await readPackageScripts(ctx.cwd);
				checkResults = await runChecks(pi, ctx.cwd, scripts);
				if (checkResults.length > 0) {
					checkSummary =
						"\n\nProject checks:\n" +
						checkResults
							.map((r) => `- [${r.ok ? "PASS" : "FAIL"}] ${r.label} (exit ${r.code})`)
							.join("\n");
				}
			}
			const checksFailed = checkResults?.some((r) => !r.ok) ?? false;

			const tasks = scheduler.list();
			const manifests: TaskResultManifest[] = [];
			for (const task of tasks) {
				const manifest = await readResultManifest(ctx.cwd, task.id);
				if (manifest) manifests.push(manifest);
			}

			const summary = tasks
				.map((t) => {
					const manifest = manifests.find((m) => m.taskId === t.id);
					let line = `- [${t.status}] ${t.id}: ${t.agent}${t.result ? " — " + t.result.slice(0, 120) : ""}`;
					if (manifest) {
						const files = Array.isArray(manifest.changedFiles)
							? manifest.changedFiles.join(", ") || "none"
							: "none";
						const cost = typeof manifest.usage?.cost === "number" ? manifest.usage.cost : 0;
						const turns = typeof manifest.usage?.turns === "number" ? manifest.usage.turns : 0;
						line += `\n    changed: ${files}; usage: $${cost.toFixed(4)}, ${turns} turns`;
					}
					return line;
				})
				.join("\n");

			const totalCost = Object.values(results).reduce((sum, r) => sum + r.usage.cost, 0);
			const totalTurns = Object.values(results).reduce((sum, r) => sum + r.usage.turns, 0);

			return {
				isError: checksFailed,
				content: [
					{
						type: "text",
						text: `Finished ${tasks.length} tasks. Cost: $${totalCost.toFixed(4)}, turns: ${totalTurns}${checkSummary}\n${summary}`,
					},
				],
				details: { results: Object.values(results), manifests, checks: checkResults },
			};
		},
	});
}
