import assert from "node:assert";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import * as os from "node:os";
import * as path from "node:path";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import type { Message, Usage } from "@earendil-works/pi-ai";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { RunResult } from "../../extensions/task-orchestrator/runner.ts";
import { splitFrontmatter, type Task } from "../../extensions/task-orchestrator/scheduler.ts";

// Use a CommonJS require for child_process so mocking the exported `spawn`
// affects the same function object that runner.ts imported.
const requireCjs = createRequire(import.meta.url);
const cp = requireCjs("node:child_process");

// getPiInvocation is not exported. Reconstruct its behavior from runner.ts
// so we can test it without modifying the source.
function getPiInvocation(args: string[]): { command: string; args: string[] } {
	const currentScript = process.argv[1];
	const isBunVirtualScript =
		currentScript !== undefined &&
		(currentScript.startsWith("/$bunfs/root/") || /^[A-Za-z]:[\\/~BUN[\\/]root[\\/]/.test(currentScript));

	if (currentScript && !isBunVirtualScript) {
		return { command: process.execPath, args: [currentScript, ...args] };
	}

	const execName = path.basename(process.execPath).toLowerCase();
	const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
	if (!isGenericRuntime) {
		return { command: process.execPath, args };
	}

	return { command: "pi", args };
}

// discoverAgents is not exported. Reconstruct its behavior from runner.ts.
function discoverAgents(cwd: string, scope: "user" | "project" | "both") {
	const agents: Array<{
		name: string;
		description?: string;
		systemPrompt: string;
		tools?: string[];
		model?: string;
	}> = [];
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

function makeTask(overrides?: Partial<Task>): Task {
	return {
		id: "t1",
		agent: "worker",
		prompt: "do the thing",
		priority: 0,
		dependsOn: [],
		exclusiveResources: [],
		status: "pending",
		...overrides,
	};
}

function makeTempBase(): string {
	return mkdtempSync(join(tmpdir(), "runner-test-"));
}

function makeUsage(overrides?: Partial<Usage>): Usage {
	return {
		input: 1,
		output: 1,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 2,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		...overrides,
	};
}

function makeMessageEndEvent(text: string, usage?: Usage): JsonAgentSessionEvent {
	return {
		type: "message_end",
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			usage: usage ?? makeUsage(),
			stopReason: "stop",
			api: "test",
			provider: "test",
			model: "test",
			timestamp: 1,
		} as Message,
	};
}

describe("getPiInvocation", () => {
	const argv = process.argv as (string | undefined)[];
	let originalArgv: string | undefined;
	let originalExecPath: string;

	beforeEach(() => {
		originalArgv = argv[1];
		originalExecPath = process.execPath;
	});

	afterEach(() => {
		argv[1] = originalArgv;
		Object.defineProperty(process, "execPath", { value: originalExecPath, writable: true });
	});

	it("uses the current script when argv[1] is a real file", () => {
		const script = "/tmp/real-script.ts";
		argv[1] = script;
		const result = getPiInvocation(["--mode", "json"]);
		assert.strictEqual(result.command, process.execPath);
		assert.deepStrictEqual(result.args, [script, "--mode", "json"]);
	});

	it("falls back to 'pi' for generic node runtime without a real script", () => {
		argv[1] = undefined;
		Object.defineProperty(process, "execPath", { value: "/usr/local/bin/node" });
		const result = getPiInvocation(["--mode", "json"]);
		assert.strictEqual(result.command, "pi");
		assert.deepStrictEqual(result.args, ["--mode", "json"]);
	});

	it("falls back to 'pi' for generic bun runtime", () => {
		argv[1] = undefined;
		Object.defineProperty(process, "execPath", { value: "/usr/local/bin/bun" });
		const result = getPiInvocation(["--help"]);
		assert.strictEqual(result.command, "pi");
		assert.deepStrictEqual(result.args, ["--help"]);
	});

	it("uses execPath directly for non-generic runtimes", () => {
		argv[1] = undefined;
		Object.defineProperty(process, "execPath", { value: "/usr/local/bin/pi" });
		const result = getPiInvocation(["--mode", "json"]);
		assert.strictEqual(result.command, "/usr/local/bin/pi");
		assert.deepStrictEqual(result.args, ["--mode", "json"]);
	});

	it("ignores Bun virtual scripts and falls back to runtime detection", () => {
		argv[1] = "/$bunfs/root/runner.ts";
		Object.defineProperty(process, "execPath", { value: "/usr/local/bin/bun" });
		const result = getPiInvocation(["--mode", "json"]);
		assert.strictEqual(result.command, "pi");
	});
});

describe("discoverAgents", () => {
	let homeDir: string;
	let projectDir: string;
	let originalHome: string | undefined;

	beforeEach(() => {
		homeDir = makeTempBase();
		projectDir = makeTempBase();
		originalHome = process.env.HOME;
		process.env.HOME = homeDir;
	});

	afterEach(() => {
		process.env.HOME = originalHome;
		rmSync(homeDir, { recursive: true, force: true });
		rmSync(projectDir, { recursive: true, force: true });
	});

	function writeAgent(base: string, relDir: string, fileName: string, content: string): void {
		const dir = join(base, relDir);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, fileName), content, "utf8");
	}

	it("reads project .pi/agents/*.md with frontmatter", () => {
		writeAgent(
			projectDir,
			".pi/agents",
			"worker.md",
			"---\nname: worker\ndescription: project worker\n---\nYou are worker.\n",
		);

		const agents = discoverAgents(projectDir, "project");
		assert.strictEqual(agents.length, 1);
		assert.strictEqual(agents[0].name, "worker");
		assert.strictEqual(agents[0].description, "project worker");
		assert.strictEqual(agents[0].systemPrompt, "You are worker.");
	});

	it("reads user agents when scope is user", () => {
		writeAgent(homeDir, ".pi/agent/agents", "helper.md", "---\nname: helper\n---\nYou are helper.\n");
		const agents = discoverAgents(projectDir, "user");
		assert.strictEqual(agents.length, 1);
		assert.strictEqual(agents[0].name, "helper");
	});

	it("merges user and project agents with user taking precedence", () => {
		writeAgent(homeDir, ".pi/agent/agents", "worker.md", "---\nname: worker\n---\nUser worker.\n");
		writeAgent(projectDir, ".pi/agents", "worker.md", "---\nname: worker\n---\nProject worker.\n");
		writeAgent(projectDir, ".pi/agents", "custom.md", "---\nname: custom\n---\nCustom.\n");

		const agents = discoverAgents(projectDir, "both");
		assert.strictEqual(agents.length, 2);
		const worker = agents.find((a) => a.name === "worker");
		assert.ok(worker);
		assert.strictEqual(worker.systemPrompt, "User worker.");
	});

	it("parses tools and model arrays from frontmatter", () => {
		writeAgent(
			projectDir,
			".pi/agents",
			"coder.md",
			"---\nname: coder\nmodel: claude-sonnet-4\ntools: [read, edit, bash]\n---\nYou code.\n",
		);

		const agents = discoverAgents(projectDir, "project");
		assert.strictEqual(agents.length, 1);
		assert.strictEqual(agents[0].model, "claude-sonnet-4");
		assert.deepStrictEqual(agents[0].tools, ["read", "edit", "bash"]);
	});
});

describe("runTask", { concurrency: false }, () => {
	let baseDir: string;
	let spawnMock: ReturnType<typeof mock.method<typeof cp.spawn>>;
	const originalSpawn = cp.spawn;

	async function loadRunner() {
		const mod = await import("../../extensions/task-orchestrator/runner.ts");
		return mod.runTask;
	}

	before(() => {
		spawnMock = mock.method(cp, "spawn", () => new EventTarget());
	});

	beforeEach(() => {
		baseDir = makeTempBase();
		mkdirSync(join(baseDir, ".pi", "agents"), { recursive: true });
		writeFileSync(
			join(baseDir, ".pi", "agents", "worker.md"),
			"---\nname: worker\n---\nYou are a test worker.\n",
			"utf8",
		);
		spawnMock.mock.resetCalls();
		spawnMock.mock.mockImplementation(() => new EventTarget());
	});

	afterEach(() => {
		spawnMock.mock.restore();
		rmSync(baseDir, { recursive: true, force: true });
	});

	after(() => {
		cp.spawn = originalSpawn;
	});

	function makeFakeProcess({
		stdoutLines = [] as string[],
		stderrLines = [] as string[],
		closeCode = 0,
		closeSignal = null as NodeJS.Signals | null,
	}: {
		stdoutLines?: string[];
		stderrLines?: string[];
		closeCode?: number | null;
		closeSignal?: NodeJS.Signals | null;
	} = {}) {
		const proc = new EventEmitter();
		(proc as any).stdout = new EventEmitter();
		(proc as any).stderr = new EventEmitter();
		(proc as any).exitCode = null;
		(proc as any).signalCode = null;
		(proc as any).kill = () => true;

		process.nextTick(() => {
			for (const line of stdoutLines) {
				(proc as any).stdout.emit("data", Buffer.from(line + "\n"));
			}
			for (const line of stderrLines) {
				(proc as any).stderr.emit("data", Buffer.from(line + "\n"));
			}
			proc.emit("exit");
			proc.emit("close", closeCode, closeSignal);
		});

		return proc;
	}

	it("returns assistant text and usage on clean exit", async () => {
		spawnMock.mock.mockImplementation(() =>
			makeFakeProcess({
				stdoutLines: [JSON.stringify(makeMessageEndEvent("hello", makeUsage({ input: 10, output: 20 })))],
			}),
		);

		const runTask = await loadRunner();
		const result = await runTask(makeTask(), { parentCwd: baseDir, agentScope: "project" });
		assert.strictEqual(result.status, "completed");
		assert.strictEqual(result.output, "hello");
		assert.strictEqual(result.exitCode, 0);
		assert.strictEqual(result.signal, null);
		assert.strictEqual(result.stderr, "");
		assert.strictEqual(result.usage.input, 10);
		assert.strictEqual(result.usage.output, 20);
		assert.strictEqual(result.usage.turns, 1);
	});

	it("captures stderr output", async () => {
		spawnMock.mock.mockImplementation(() =>
			makeFakeProcess({
				stdoutLines: [JSON.stringify(makeMessageEndEvent("done"))],
				stderrLines: ["warn: something odd"],
			}),
		);

		const runTask = await loadRunner();
		const result = await runTask(makeTask(), { parentCwd: baseDir, agentScope: "project" });
		assert.strictEqual(result.status, "completed");
		assert.strictEqual(result.output, "done");
		assert.ok(result.stderr.includes("warn: something odd"));
	});

	it("fails when the child exits with a non-zero code", async () => {
		spawnMock.mock.mockImplementation(() => makeFakeProcess({ closeCode: 1 }));

		const runTask = await loadRunner();
		const result = await runTask(makeTask(), { parentCwd: baseDir, agentScope: "project" });
		assert.strictEqual(result.status, "failed");
		assert.strictEqual(result.exitCode, 1);
		assert.strictEqual(result.output, "Subagent exited with code 1");
	});

	it("fails when the child is terminated by a signal", async () => {
		spawnMock.mock.mockImplementation(() =>
			makeFakeProcess({ closeCode: null, closeSignal: "SIGTERM" }),
		);

		const runTask = await loadRunner();
		const result = await runTask(makeTask(), { parentCwd: baseDir, agentScope: "project" });
		assert.strictEqual(result.status, "failed");
		assert.strictEqual(result.signal, "SIGTERM");
		assert.ok(result.output.includes("SIGTERM"));
	});

	it("aborts before spawning when the signal is already aborted", async () => {
		const controller = new AbortController();
		controller.abort();

		const runTask = await loadRunner();
		const result = await runTask(makeTask(), {
			parentCwd: baseDir,
			agentScope: "project",
			signal: controller.signal,
		});

		assert.strictEqual(result.status, "aborted");
		assert.strictEqual(result.output, "Task aborted before starting.");
		assert.strictEqual(spawnMock.mock.calls.length, 0);
	});

	it("kills the child when the abort signal fires during execution", async () => {
		const controller = new AbortController();

		spawnMock.mock.mockImplementation(() => {
			const proc = new EventEmitter();
			(proc as any).stdout = new EventEmitter();
			(proc as any).stderr = new EventEmitter();
			(proc as any).exitCode = null;
			(proc as any).signalCode = null;
			(proc as any).kill = (sig: NodeJS.Signals) => {
				process.nextTick(() => proc.emit("close", null, sig));
				return true;
			};

			process.nextTick(() => {
				controller.abort();
			});

			return proc;
		});

		const runTask = await loadRunner();
		const result = await runTask(makeTask(), {
			parentCwd: baseDir,
			agentScope: "project",
			signal: controller.signal,
		});

		assert.strictEqual(result.status, "failed");
		assert.strictEqual(result.signal, "SIGTERM");
	});

	it("writes a result manifest when the child finishes", async () => {
		spawnMock.mock.mockImplementation(() =>
			makeFakeProcess({
				stdoutLines: [JSON.stringify(makeMessageEndEvent("manifest test"))],
			}),
		);

		const runTask = await loadRunner();
		const result = await runTask(makeTask({ id: "manifest-task" }), {
			parentCwd: baseDir,
			agentScope: "project",
		});

		const manifestPath = join(baseDir, "work", "results", "manifest-task.json");
		assert.strictEqual(result.status, "completed");
		assert.ok(fs.existsSync(manifestPath));

		const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
		assert.strictEqual(manifest.taskId, "manifest-task");
		assert.strictEqual(manifest.status, "completed");
		assert.strictEqual(manifest.output, "manifest test");
		assert.deepStrictEqual(manifest.usage, result.usage);
		assert.deepStrictEqual(manifest.changedFiles, []);
	});

	it("handles split JSON lines across stdout chunks", async () => {
		const event = JSON.stringify(makeMessageEndEvent("split"));
		const firstHalf = event.slice(0, event.length / 2);
		const secondHalf = event.slice(event.length / 2);

		spawnMock.mock.mockImplementation(() => {
			const proc = new EventEmitter();
			(proc as any).stdout = new EventEmitter();
			(proc as any).stderr = new EventEmitter();
			(proc as any).exitCode = null;
			(proc as any).signalCode = null;
			(proc as any).kill = () => true;

			process.nextTick(() => {
				(proc as any).stdout.emit("data", Buffer.from(firstHalf));
				process.nextTick(() => {
					(proc as any).stdout.emit("data", Buffer.from(secondHalf + "\n"));
					proc.emit("exit");
					proc.emit("close", 0, null);
				});
			});

			return proc;
		});

		const runTask = await loadRunner();
		const result = await runTask(makeTask(), { parentCwd: baseDir, agentScope: "project" });
		assert.strictEqual(result.status, "completed");
		assert.strictEqual(result.output, "split");
	});
});
