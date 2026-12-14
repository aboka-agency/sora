/**
 * Task runner: spawn clean pi subprocesses for queued tasks.
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { splitFrontmatter, type Task } from "./scheduler.ts";
import { AgentStateStorage, type AgentState, type DeferredMutation } from "../agent-state.ts";

export interface RunResult {
	taskId: string;
	status: "completed" | "failed" | "aborted";
	output: string;
	stderr: string;
	exitCode: number | null;
	signal: NodeJS.Signals | null;
	usage: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		cost: number;
		turns: number;
	};
}

export interface AgentDefinition {
	name: string;
	description?: string;
	systemPrompt: string;
	tools?: string[];
	model?: string;
}

function getPiInvocation(args: string[]): { command: string; args: string[] } {
	const currentScript = process.argv[1];
	const isBunVirtualScript =
		currentScript !== undefined &&
		(currentScript.startsWith("/$bunfs/root/") || /^[A-Za-z]:[\\/]~BUN[\\/]root[\\/]/.test(currentScript));

	if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
		return { command: process.execPath, args: [currentScript, ...args] };
	}

	const execName = path.basename(process.execPath).toLowerCase();
	const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
	if (!isGenericRuntime) {
		return { command: process.execPath, args };
	}

	return { command: "pi", args };
}

function discoverAgents(cwd: string, scope: "user" | "project" | "both"): AgentDefinition[] {
	const agents: AgentDefinition[] = [];
	const seen = new Set<string>();

	const dirs: string[] = [];
	if (scope === "user" || scope === "both") {
		dirs.push(path.join(os.homedir(), ".pi", "agent", "agents"));
	}
	if (scope === "project" || scope === "both") {
		dirs.push(path.join(cwd, ".pi", "agents"));
	}

	for (const dir of dirs) {
		if (!fs.existsSync(dir)) continue;
		for (const name of fs.readdirSync(dir)) {
			if (!name.endsWith(".md")) continue;
			const filePath = path.join(dir, name);
			if (!fs.statSync(filePath).isFile()) continue;
			const agentName = name.replace(/\.md$/, "");
			if (seen.has(agentName)) continue;
			seen.add(agentName);

			const raw = fs.readFileSync(filePath, "utf8");
			const { frontmatter, body } = splitFrontmatter(raw);
			agents.push({
				name: agentName,
				description: frontmatter.description as string | undefined,
				systemPrompt: body.trim(),
				tools: frontmatter.tools as string[] | undefined,
				model: frontmatter.model as string | undefined,
			});
		}
	}

	return agents;
}

async function writeTempPrompt(agentName: string, prompt: string): Promise<{ dir: string; filePath: string }> {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-task-"));
	const safeName = agentName.replace(/[^\w.-]+/g, "_");
	const filePath = path.join(tmpDir, `${safeName}-system.md`);
	await fs.promises.writeFile(filePath, prompt, { encoding: "utf-8", mode: 0o600 });
	return { dir: tmpDir, filePath };
}

export async function runTask(
	task: Task,
	options: {
		parentCwd: string;
		parentModel?: string;
		agentScope: "user" | "project" | "both";
		signal?: AbortSignal;
		parentRunId?: string;
		parentActiveFiles?: string[];
		parentDeferredMutations?: DeferredMutation[];
	},
): Promise<RunResult> {
	const agent = discoverAgents(options.parentCwd, options.agentScope).find((a) => a.name === task.agent);
	const effectiveCwd = task.cwd ? path.resolve(options.parentCwd, task.cwd) : options.parentCwd;

	const args: string[] = ["--mode", "json", "-p", "--no-session"];

	// Propagate the parent's trust decision so subagent behavior is deterministic
	// and matches the parent. In --mode json a prompt would not work anyway.
	if (process.env.PI_APPROVED === "true") {
		args.push("--approve");
	} else if (process.env.PI_APPROVED === "false") {
		args.push("--no-approve");
	}

	const model = agent?.model ?? options.parentModel;
	if (model) args.push("--model", model);
	if (agent?.tools && agent.tools.length > 0) args.push("--tools", agent.tools.join(","));

	let tmpPromptDir: string | null = null;
	let tmpPromptPath: string | null = null;

	const result: RunResult = {
		taskId: task.id,
		status: "completed",
		output: "",
		stderr: "",
		exitCode: null,
		signal: null,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
	};

	const childRunId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

	const writeResultManifest = async (): Promise<void> => {
		let childState: AgentState | undefined;
		try {
			const storage = new AgentStateStorage(options.parentCwd);
			try {
				childState = storage.loadRun(options.parentCwd, childRunId);
			} finally {
				storage.close();
			}
		} catch {
			childState = undefined;
		}

		const manifest = {
			taskId: task.id,
			status: result.status,
			output: result.output.slice(0, 2000),
			usage: result.usage,
			changedFiles: childState?.activeFiles ?? [],
		};

		try {
			const resultsDir = path.join(options.parentCwd, "work/results");
			await fs.promises.mkdir(resultsDir, { recursive: true });
			await fs.promises.writeFile(
				path.join(resultsDir, `${task.id}.json`),
				JSON.stringify(manifest, null, 2),
				"utf8",
			);
		} catch {
			// ignore manifest write failures
		}
	};

	try {
		const systemPrompt = agent?.systemPrompt.trim()
			? agent.systemPrompt.trim()
			: `You are a focused software engineering assistant named "${task.agent}". Work concisely and only on the task given.`;

		const tmp = await writeTempPrompt(task.agent, systemPrompt);
		tmpPromptDir = tmp.dir;
		tmpPromptPath = tmp.filePath;
		args.push("--append-system-prompt", tmpPromptPath);

		args.push(`Task: ${task.prompt}`);

		if (options.signal?.aborted) {
			result.status = "aborted";
			result.output = "Task aborted before starting.";
		} else {
			const messages: Message[] = [];
		const outcome = await new Promise<{
			code: number | null;
			signal: NodeJS.Signals | null;
			spawnError?: Error;
		}>((resolve) => {
			const invocation = getPiInvocation(args);
			let settled = false;
			let exited = false;
			let closed = false;
			let killTimer: ReturnType<typeof setTimeout> | undefined;
			let buffer = "";

			const processLine = (line: string) => {
				if (!line.trim()) return;
				let event: JsonAgentSessionEvent;
				try {
					event = JSON.parse(line) as JsonAgentSessionEvent;
				} catch {
					return;
				}
				if (event.type !== "message_end") return;
				const msg = event.message;
				if (msg.role !== "assistant" && msg.role !== "user" && msg.role !== "toolResult") return;
				messages.push(msg as Message);
				if (msg.role === "assistant") {
					result.usage.turns++;
					result.usage.input += msg.usage.input;
					result.usage.output += msg.usage.output;
					result.usage.cacheRead += msg.usage.cacheRead;
					result.usage.cacheWrite += msg.usage.cacheWrite;
					result.usage.cost += msg.usage.cost.total;
				}
			};

			let proc: ReturnType<typeof spawn>;
			const finish = (res: { code: number | null; signal: NodeJS.Signals | null; spawnError?: Error }) => {
				if (settled) return;
				settled = true;
				closed = true;
				if (killTimer) clearTimeout(killTimer);
				if (options.signal) options.signal.removeEventListener("abort", abortProcess);
				resolve(res);
			};
			const abortProcess = () => {
				if (closed || exited || proc.exitCode !== null || proc.signalCode !== null) return;
				if (!proc.kill("SIGTERM")) return;
				killTimer = setTimeout(() => {
					if (!closed && !exited) proc.kill("SIGKILL");
				}, 5000);
			};

			const env: NodeJS.ProcessEnv = { ...process.env, PI_SUBAGENT: "true", PI_WORKTYPE: task.worktype ?? "task" };
			if (task.worktype === "issue") {
				env.PI_ISSUE_PATH = path.join(options.parentCwd, "issues", `${task.id}.md`);
			}
			env.PI_TASK_ID = task.id;
			env.PI_RUN_ID = childRunId;
			if (options.parentRunId) {
				env.PI_PARENT_RUN_ID = options.parentRunId;
			}
			if (options.parentActiveFiles && options.parentActiveFiles.length > 0) {
				env.PI_PARENT_ACTIVE_FILES = JSON.stringify(options.parentActiveFiles);
			}
			if (options.parentDeferredMutations && options.parentDeferredMutations.length > 0) {
				env.PI_PARENT_DEFERRED_MUTATIONS = JSON.stringify(options.parentDeferredMutations);
			}

			try {
				proc = spawn(invocation.command, invocation.args, {
					cwd: effectiveCwd,
					shell: false,
					stdio: ["ignore", "pipe", "pipe"],
					env,
				});
			} catch (error) {
				finish({
					code: null,
					signal: null,
					spawnError: error instanceof Error ? error : new Error(String(error)),
				});
				return;
			}

			proc.stdout?.on("data", (data) => {
				const lines = data.toString().split("\n");
				lines[0] = buffer + lines[0];
				buffer = lines.pop() || "";
				for (const line of lines) processLine(line);
			});
			proc.stderr?.on("data", (data) => {
				result.stderr += data.toString();
			});
			proc.on("exit", () => {
				exited = true;
			});
			proc.on("close", (code, signal) => {
				if (buffer.trim()) processLine(buffer);
				finish({ code, signal });
			});
			proc.on("error", (error) => {
				finish({ code: null, signal: null, spawnError: error });
			});

			if (options.signal) {
				if (options.signal.aborted) abortProcess();
				else options.signal.addEventListener("abort", abortProcess, { once: true });
			}
		});

		result.exitCode = outcome.code;
		result.signal = outcome.signal ?? null;

		if (outcome.spawnError) {
			result.status = "failed";
			result.output = `Failed to spawn subagent: ${outcome.spawnError.message}`;
		} else if (outcome.signal) {
			result.status = "failed";
			result.output = `Subagent terminated by signal ${outcome.signal}`;
		} else if (outcome.code !== 0) {
			result.status = "failed";
			result.output = `Subagent exited with code ${outcome.code}`;
		}

		// Extract final assistant text.
		for (let i = messages.length - 1; i >= 0; i--) {
			const msg = messages[i];
			if (msg.role === "assistant") {
				for (const part of msg.content) {
					if (part.type === "text") {
						result.output = part.text;
						break;
					}
				}
				if (result.output) break;
			}
		}

		if (result.status === "completed" && !result.output) {
			result.output = "(subagent produced no text output)";
		}
		}
	} finally {
		if (tmpPromptPath) {
			try {
				fs.unlinkSync(tmpPromptPath);
			} catch {
				/* ignore */
			}
		}
		if (tmpPromptDir) {
			try {
				fs.rmdirSync(tmpPromptDir);
			} catch {
				/* ignore */
			}
		}
	}

	await writeResultManifest();
	return result;
}
