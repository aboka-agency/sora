/**
 * Tests for the task-orchestrator extension.
 *
 * Requires Node's experimental TypeScript transformation and module mocking:
 *   node --experimental-transform-types --experimental-test-module-mocks --test .pi/tests/task-orchestrator/index.test.ts
 */

import assert from "node:assert";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, beforeEach, describe, it, mock } from "node:test";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { RunResult } from "../../extensions/task-orchestrator/runner.ts";
import type { Task } from "../../extensions/task-orchestrator/scheduler.ts";

const schedulerUrl = import.meta.resolve("../../extensions/task-orchestrator/scheduler.ts");
const runnerUrl = import.meta.resolve("../../extensions/task-orchestrator/runner.ts");
const agentStateUrl = import.meta.resolve("../../extensions/agent-state.ts");
const doneUrl = import.meta.resolve("../../extensions/done.ts");
const extensionUrl = import.meta.resolve("../../extensions/task-orchestrator/index.ts");

function firstText(result: AgentToolResult<unknown>): string {
    return (result.content[0] as { text: string }).text;
}

function resultDetails(result: AgentToolResult<unknown>): Record<string, unknown> {
    return result.details as Record<string, unknown>;
}

function defaultRunResult(taskId: string): RunResult {
    return {
        taskId,
        status: "completed",
        output: "done",
        stderr: "",
        exitCode: 0,
        signal: null,
        usage: { cost: 0, turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
}

class MockAgentStateStorage {
    constructor(_baseDir?: string) {}
    loadCurrent(_cwd: string): unknown {
        return undefined;
    }
    loadRun(_cwd: string, _runId: string): unknown {
        return undefined;
    }
    close(): void {}
}

class MockTaskScheduler {
    static current: MockTaskScheduler | undefined;

    tasks: Task[] = [];
    counter = 0;

    add = mock.fn((task: Partial<Omit<Task, "id" | "status">> & { id?: string }): Task => {
        const id = task.id ?? `task-${++this.counter}`;
        const entry: Task = {
            id,
            agent: task.agent ?? "agent",
            prompt: task.prompt ?? "prompt",
            cwd: task.cwd,
            priority: task.priority ?? 0,
            dependsOn: task.dependsOn ?? [],
            exclusiveResources: task.exclusiveResources ?? [],
            worktype: task.worktype ?? "task",
            status: "pending",
        };
        this.tasks.push(entry);
        return entry;
    });

    loadFromDirectory = mock.fn((_dir: string, _defaultAgent?: string): number => 0);

    remove = mock.fn((id: string): boolean => {
        const before = this.tasks.length;
        this.tasks = this.tasks.filter((t) => t.id !== id);
        return this.tasks.length !== before;
    });

    clear = mock.fn((): void => {
        this.tasks = [];
    });

    list = mock.fn((): readonly Task[] => this.tasks.slice());

    pending = mock.fn((): Task[] => this.tasks.filter((t) => t.status === "pending"));

    ready = mock.fn((): Task[] => {
        const completed = new Set(this.tasks.filter((t) => t.status === "completed").map((t) => t.id));
        return this.tasks
            .filter((t) => t.status === "pending")
            .filter((t) => t.dependsOn.every((dep) => completed.has(dep)))
            .sort((a, b) => b.priority - a.priority);
    });

    isDone = mock.fn((): boolean =>
        this.tasks.every((t) => t.status === "completed" || t.status === "failed" || t.status === "skipped"),
    );

    markRunning = mock.fn((id: string): void => {
        const task = this.tasks.find((t) => t.id === id);
        if (task) task.status = "running";
    });

    markCompleted = mock.fn((id: string, result: string): void => {
        const task = this.tasks.find((t) => t.id === id);
        if (task) {
            task.status = "completed";
            task.result = result;
        }
    });

    markFailed = mock.fn((id: string, result: string): void => {
        const task = this.tasks.find((t) => t.id === id);
        if (task) {
            task.status = "failed";
            task.result = result;
        }
    });

    markSkipped = mock.fn((id: string, result: string): void => {
        const task = this.tasks.find((t) => t.id === id);
        if (task) {
            task.status = "skipped";
            task.result = result;
        }
    });

    constructor() {
        MockTaskScheduler.current = this;
    }
}

function attachSchedulerMocks(s: MockTaskScheduler): void {
    s.tasks = [];
    s.counter = 0;

    s.add = mock.fn((task: Partial<Omit<Task, "id" | "status">> & { id?: string }): Task => {
        const id = task.id ?? `task-${++s.counter}`;
        const entry: Task = {
            id,
            agent: task.agent ?? "agent",
            prompt: task.prompt ?? "prompt",
            cwd: task.cwd,
            priority: task.priority ?? 0,
            dependsOn: task.dependsOn ?? [],
            exclusiveResources: task.exclusiveResources ?? [],
            worktype: task.worktype ?? "task",
            status: "pending",
        };
        s.tasks.push(entry);
        return entry;
    });
    s.loadFromDirectory = mock.fn(() => 0);
    s.remove = mock.fn((id: string): boolean => {
        const before = s.tasks.length;
        s.tasks = s.tasks.filter((t) => t.id !== id);
        return s.tasks.length !== before;
    });
    s.clear = mock.fn(() => {
        s.tasks = [];
    });
    s.list = mock.fn(() => s.tasks.slice());
    s.pending = mock.fn(() => s.tasks.filter((t) => t.status === "pending"));
    s.ready = mock.fn(() => {
        const completed = new Set(s.tasks.filter((t) => t.status === "completed").map((t) => t.id));
        return s.tasks
            .filter((t) => t.status === "pending")
            .filter((t) => t.dependsOn.every((dep) => completed.has(dep)))
            .sort((a, b) => b.priority - a.priority);
    });
    s.isDone = mock.fn(() =>
        s.tasks.every((t) => t.status === "completed" || t.status === "failed" || t.status === "skipped"),
    );
    s.markRunning = mock.fn((id: string) => {
        const task = s.tasks.find((t) => t.id === id);
        if (task) task.status = "running";
    });
    s.markCompleted = mock.fn((id: string, result: string) => {
        const task = s.tasks.find((t) => t.id === id);
        if (task) {
            task.status = "completed";
            task.result = result;
        }
    });
    s.markFailed = mock.fn((id: string, result: string) => {
        const task = s.tasks.find((t) => t.id === id);
        if (task) {
            task.status = "failed";
            task.result = result;
        }
    });
    s.markSkipped = mock.fn((id: string, result: string) => {
        const task = s.tasks.find((t) => t.id === id);
        if (task) {
            task.status = "skipped";
            task.result = result;
        }
    });
}

function createMockPi(): ExtensionAPI & {
    handlers: Record<string, (event: unknown, ctx: ExtensionContext) => Promise<unknown>>;
    tools: Record<string, { execute: (...args: unknown[]) => Promise<AgentToolResult<unknown>> }>;
} {
    const handlers: Record<string, (event: unknown, ctx: ExtensionContext) => Promise<unknown>> = {};
    const tools: Record<string, { execute: (...args: unknown[]) => Promise<AgentToolResult<unknown>> }> = {};
    return {
        on: (event: string, fn: (event: unknown, ctx: ExtensionContext) => Promise<unknown>) => {
            handlers[event] = fn;
        },
        registerTool: (def: { name: string; execute: (...args: unknown[]) => Promise<AgentToolResult<unknown>> }) => {
            tools[def.name] = def;
        },
        handlers,
        tools,
    } as unknown as ExtensionAPI & {
        handlers: Record<string, (event: unknown, ctx: ExtensionContext) => Promise<unknown>>;
        tools: Record<string, { execute: (...args: unknown[]) => Promise<AgentToolResult<unknown>> }>;
    };
}

function makeCtx(): ExtensionContext {
    const cwd = mkdtempSync(path.join(os.tmpdir(), "orch-test-"));
    return {
        cwd,
        model: undefined,
        ui: { notify: () => {} },
        sessionManager: { getSessionId: () => "session-1" },
        getContextUsage: () => undefined,
        compact: () => {},
    } as unknown as ExtensionContext;
}

describe(
    "taskOrchestratorExtension",
    { concurrency: false },
    () => {
        let tools: ReturnType<typeof createMockPi>["tools"];
        let pi: ReturnType<typeof createMockPi>;
        let schedulerInstance: MockTaskScheduler;
        let mockRunTask: ReturnType<typeof mock.fn>;
        let onUpdate: ReturnType<typeof mock.fn>;

        before(async () => {
            mock.module(agentStateUrl, {
                namedExports: { AgentStateStorage: MockAgentStateStorage },
            });
            mock.module(doneUrl, {
                namedExports: {
                    readPackageScripts: async () => ({}),
                    runChecks: async () => [],
                },
            });
            mock.module(schedulerUrl, {
                namedExports: { TaskScheduler: MockTaskScheduler },
            });

            mockRunTask = mock.fn(async (_task: any, _options: any): Promise<RunResult> =>
                defaultRunResult(_task.id),
            );
            onUpdate = mock.fn();

            mock.module(runnerUrl, {
                namedExports: {
                    runTask: (task: any, options: any) => mockRunTask(task, options),
                },
            });

            const mod = await import(extensionUrl);
            pi = createMockPi();
            mod.default(pi as ExtensionAPI);
            tools = pi.tools;

            schedulerInstance = MockTaskScheduler.current!;
        });

        beforeEach(() => {
            attachSchedulerMocks(schedulerInstance);
            mockRunTask = mock.fn(async (task: any) => defaultRunResult(task.id));
            onUpdate = mock.fn();
        });

        async function execScheduler(params: unknown): Promise<AgentToolResult<unknown>> {
            return tools.task_scheduler.execute("tc", params, undefined, undefined, makeCtx());
        }

        async function execRunner(params: unknown): Promise<AgentToolResult<unknown>> {
            return tools.task_runner.execute("tc", params, undefined, onUpdate, makeCtx());
        }

        describe("session_start", () => {
            it("resets running tasks to failed", async () => {
                schedulerInstance.tasks = [
                    {
                        id: "t1",
                        agent: "a",
                        prompt: "p",
                        priority: 0,
                        dependsOn: [],
                        exclusiveResources: [],
                        status: "running",
                    },
                    {
                        id: "t2",
                        agent: "a",
                        prompt: "p",
                        priority: 0,
                        dependsOn: [],
                        exclusiveResources: [],
                        status: "pending",
                    },
                ];

                await pi.handlers["session_start"]({}, makeCtx());

                assert.strictEqual(schedulerInstance.tasks[0].status, "failed");
                assert.strictEqual(
                    schedulerInstance.tasks[0].result,
                    "Session restarted while task was running.",
                );
                assert.strictEqual(schedulerInstance.tasks[1].status, "pending");
                assert.strictEqual(schedulerInstance.markFailed.mock.callCount(), 1);
                assert.deepStrictEqual(schedulerInstance.markFailed.mock.calls[0].arguments, [
                    "t1",
                    "Session restarted while task was running.",
                ]);
            });
        });

        describe("task_scheduler", () => {
            it("adds a task with valid params", async () => {
                const result = await execScheduler({
                    action: "add",
                    task: { agent: "worker", prompt: "do the thing" },
                });

                assert.ok(!result.isError);
                assert.match(firstText(result), /Scheduled task task-1 \(worker\)/);
                assert.strictEqual(schedulerInstance.add.mock.callCount(), 1);

                const call = schedulerInstance.add.mock.calls[0].arguments[0];
                assert.strictEqual(call.agent, "worker");
                assert.strictEqual(call.prompt, "do the thing");
                assert.deepStrictEqual(call.dependsOn, []);
                assert.deepStrictEqual(call.exclusiveResources, []);
                assert.strictEqual(call.worktype, "task");
            });

            it("rejects add without a task", async () => {
                const result = await execScheduler({ action: "add" });

                assert.strictEqual(result.isError, true);
                assert.match(firstText(result), /Missing task/);
                assert.strictEqual(schedulerInstance.add.mock.callCount(), 0);
            });

            it("loads tasks from a directory", async () => {
                const result = await execScheduler({
                    action: "load",
                    dir: "/tmp/custom-tasks",
                    defaultAgent: "specialist",
                });

                assert.match(firstText(result), /Loaded 0 tasks from \/tmp\/custom-tasks/);
                assert.strictEqual(schedulerInstance.loadFromDirectory.mock.callCount(), 1);
                assert.deepStrictEqual(schedulerInstance.loadFromDirectory.mock.calls[0].arguments, [
                    "/tmp/custom-tasks",
                    "specialist",
                ]);
            });

            it("lists an empty queue", async () => {
                const result = await execScheduler({ action: "list" });

                assert.match(firstText(result), /Queue is empty/);
                assert.strictEqual(schedulerInstance.list.mock.callCount(), 1);
            });

            it("lists queued tasks", async () => {
                schedulerInstance.add({ agent: "worker", prompt: "p", priority: 5 });

                const result = await execScheduler({ action: "list" });

                assert.match(firstText(result), /\[pending\] task-1: worker \(priority 5\)/);
                const tasks = resultDetails(result).tasks;
                assert.ok(Array.isArray(tasks));
                assert.strictEqual(tasks.length, 1);
            });

            it("rejects remove without an id", async () => {
                const result = await execScheduler({ action: "remove" });

                assert.strictEqual(result.isError, true);
                assert.match(firstText(result), /Missing id/);
            });

            it("removes an existing task", async () => {
                schedulerInstance.add({ agent: "worker", prompt: "p" });

                const result = await execScheduler({ action: "remove", id: "task-1" });

                assert.match(firstText(result), /Removed task-1/);
                assert.strictEqual(schedulerInstance.remove.mock.callCount(), 1);
                assert.strictEqual(schedulerInstance.tasks.length, 0);
            });

            it("reports when remove cannot find a task", async () => {
                schedulerInstance.remove.mock.mockImplementation(() => false);

                const result = await execScheduler({ action: "remove", id: "ghost" });

                assert.match(firstText(result), /Task ghost not found/);
            });

            it("clears the queue", async () => {
                schedulerInstance.add({ agent: "worker", prompt: "p" });

                const result = await execScheduler({ action: "clear" });

                assert.match(firstText(result), /Queue cleared/);
                assert.strictEqual(schedulerInstance.clear.mock.callCount(), 1);
                assert.strictEqual(schedulerInstance.tasks.length, 0);
            });

            it("rejects unknown actions", async () => {
                const result = await execScheduler({ action: "xyzzy" });

                assert.strictEqual(result.isError, true);
                assert.match(firstText(result), /Unknown action: xyzzy/);
            });
        });

        describe("task_runner", () => {
            it("reports queue status", async () => {
                schedulerInstance.tasks = [
                    {
                        id: "t1",
                        agent: "a",
                        prompt: "p",
                        priority: 0,
                        dependsOn: [],
                        exclusiveResources: [],
                        status: "pending",
                    },
                    {
                        id: "t2",
                        agent: "a",
                        prompt: "p",
                        priority: 0,
                        dependsOn: [],
                        exclusiveResources: [],
                        status: "completed",
                    },
                ];

                const result = await execRunner({ action: "status" });

                assert.match(firstText(result), /1 pending, 0 running, 1 completed, 0 failed/);
                const statusTasks = resultDetails(result).tasks;
                assert.ok(Array.isArray(statusTasks));
                assert.strictEqual(statusTasks.length, 2);
            });

            it("respects maxParallel", async () => {
                for (let i = 0; i < 5; i++) {
                    schedulerInstance.add({ agent: `agent-${i}`, prompt: `task ${i}` });
                }

                let active = 0;
                let maxActive = 0;
                mockRunTask.mock.mockImplementation(async (task: any) => {
                    active++;
                    maxActive = Math.max(maxActive, active);
                    await new Promise((resolve) => setTimeout(resolve, 30));
                    active--;
                    return defaultRunResult(task.id);
                });

                const result = await execRunner({ action: "run", maxParallel: 2 });

                assert.strictEqual(mockRunTask.mock.callCount(), 5);
                assert.strictEqual(maxActive, 2);
                assert.match(firstText(result), /Finished 5 tasks/);
            });

            it("defaults to serial execution when an editing task is ready", async () => {
                schedulerInstance.add({
                    agent: "editor",
                    prompt: "edit",
                    priority: 10,
                    worktype: "issue",
                });
                schedulerInstance.add({ agent: "worker", prompt: "work", priority: 0 });

                let active = 0;
                let maxActive = 0;
                mockRunTask.mock.mockImplementation(async (task: any) => {
                    active++;
                    maxActive = Math.max(maxActive, active);
                    await new Promise((resolve) => setTimeout(resolve, 20));
                    active--;
                    return defaultRunResult(task.id);
                });

                const result = await execRunner({ action: "run" });

                assert.strictEqual(mockRunTask.mock.callCount(), 2);
                assert.strictEqual(maxActive, 1);
                assert.match(firstText(result), /Finished 2 tasks/);
            });

            it("passes agentScope to runTask", async () => {
                schedulerInstance.add({ agent: "worker", prompt: "p" });

                await execRunner({ action: "run", agentScope: "project" });

                assert.strictEqual(mockRunTask.mock.callCount(), 1);
                assert.strictEqual(
                    (mockRunTask.mock.calls[0].arguments[1] as { agentScope: string }).agentScope,
                    "project",
                );
            });

            it("defaults agentScope to user", async () => {
                schedulerInstance.add({ agent: "worker", prompt: "p" });

                await execRunner({ action: "run" });

                assert.strictEqual(
                    (mockRunTask.mock.calls[0].arguments[1] as { agentScope: string }).agentScope,
                    "user",
                );
            });

            it("skips dependents of failed tasks when continueOnFailure is false", async () => {
                schedulerInstance.add({ id: "A", agent: "a", prompt: "fail", priority: 10 });
                schedulerInstance.add({
                    id: "B",
                    agent: "b",
                    prompt: "depends on A",
                    priority: 0,
                    dependsOn: ["A"],
                });
                schedulerInstance.add({ id: "C", agent: "c", prompt: "independent", priority: 5 });

                mockRunTask.mock.mockImplementation(async (task: any) =>
                    task.id === "A"
                        ? { ...defaultRunResult(task.id), status: "failed", output: "boom" }
                        : defaultRunResult(task.id),
                );

                const result = await execRunner({ action: "run", continueOnFailure: false });

                assert.strictEqual(mockRunTask.mock.callCount(), 2);
                assert.strictEqual(schedulerInstance.tasks.find((t) => t.id === "B")?.status, "skipped");
                assert.strictEqual(schedulerInstance.tasks.find((t) => t.id === "C")?.status, "completed");

                const skippedMessages = schedulerInstance.markSkipped.mock.calls.map(
                    (call: any) => call.arguments[1],
                );
                assert.ok(
                    skippedMessages.some((msg: string) => msg.includes("Dependency A failed")),
                    "expected dependency-failure skip message",
                );
                assert.match(firstText(result), /Finished 3 tasks/);
            });

            it("does not skip dependents of failed tasks when continueOnFailure is true", async () => {
                schedulerInstance.add({ id: "A", agent: "a", prompt: "fail", priority: 10 });
                schedulerInstance.add({
                    id: "B",
                    agent: "b",
                    prompt: "depends on A",
                    priority: 0,
                    dependsOn: ["A"],
                });
                schedulerInstance.add({ id: "C", agent: "c", prompt: "independent", priority: 5 });

                mockRunTask.mock.mockImplementation(async (task: any) =>
                    task.id === "A"
                        ? { ...defaultRunResult(task.id), status: "failed", output: "boom" }
                        : defaultRunResult(task.id),
                );

                const result = await execRunner({ action: "run", continueOnFailure: true });

                assert.strictEqual(mockRunTask.mock.callCount(), 2);
                assert.strictEqual(schedulerInstance.tasks.find((t) => t.id === "C")?.status, "completed");

                const dependencySkipMessages = schedulerInstance.markSkipped.mock.calls
                    .map((call: any) => call.arguments[1] as string)
                    .filter((msg: string) => msg.includes("Dependency A failed"));
                assert.strictEqual(
                    dependencySkipMessages.length,
                    0,
                    "should not mark skipped with dependency-failure message",
                );
                assert.match(firstText(result), /Finished 3 tasks/);
            });
        });
    },
);
