import assert from "node:assert";
import { mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, afterEach } from "node:test";
import {
	TaskScheduler,
	splitFrontmatter,
	type Task,
} from "../../extensions/task-orchestrator/scheduler.ts";

function makeTempDir(): string {
	return mkdtempSync(join(tmpdir(), "scheduler-test-"));
}

describe("splitFrontmatter", () => {
	it("returns the raw body and empty frontmatter when there is no frontmatter", () => {
		const raw = "Just a plain prompt body.";
		const { frontmatter, body } = splitFrontmatter(raw);
		assert.deepStrictEqual(frontmatter, {});
		assert.strictEqual(body, raw);
	});

	it("returns the raw body and empty frontmatter when the closing delimiter is missing", () => {
		const raw = "---\nagent: helper\nJust a prompt without a proper close.";
		const { frontmatter, body } = splitFrontmatter(raw);
		assert.deepStrictEqual(frontmatter, {});
		assert.strictEqual(body, raw);
	});

	it("parses valid YAML frontmatter and returns the trimmed body", () => {
		const raw = "---\nagent: worker\npriority: 5\n---\nDo the thing.";
		const { frontmatter, body } = splitFrontmatter(raw);
		assert.deepStrictEqual(frontmatter, { agent: "worker", priority: 5 });
		assert.strictEqual(body, "Do the thing.");
	});

	it("parses boolean frontmatter values", () => {
		const { frontmatter } = splitFrontmatter("---\nurgent: true\nblocked: false\n---\nbody");
		assert.strictEqual(frontmatter.urgent, true);
		assert.strictEqual(frontmatter.blocked, false);
	});

	it("parses numeric frontmatter values", () => {
		const { frontmatter } = splitFrontmatter("---\ncount: 42\nscore: -7\n---\nbody");
		assert.strictEqual(frontmatter.count, 42);
		assert.strictEqual(frontmatter.score, -7);
	});

	it("parses string-array frontmatter values", () => {
		const { frontmatter } = splitFrontmatter(
			"---\ndependsOn: [a, b, c]\nresources: [gpu]\n---\nbody",
		);
		assert.deepStrictEqual(frontmatter.dependsOn, ["a", "b", "c"]);
		assert.deepStrictEqual(frontmatter.resources, ["gpu"]);
	});

	it("ignores blank or malformed lines in frontmatter", () => {
		const { frontmatter } = splitFrontmatter(
			"---\nagent: worker\nnot a key value\npriority: 1\n---\nbody",
		);
		assert.deepStrictEqual(frontmatter, { agent: "worker", priority: 1 });
	});
});

describe("TaskScheduler.add", () => {
	let scheduler: TaskScheduler;

	afterEach(() => {
		scheduler?.clear();
	});

	it("adds a task with an explicit id", () => {
		scheduler = new TaskScheduler();
		const task = scheduler.add({
			id: "T01",
			agent: "worker",
			prompt: "Explicit id task.",
			priority: 0,
			dependsOn: [],
			exclusiveResources: [],
		});
		assert.strictEqual(task.id, "T01");
		assert.strictEqual(task.status, "pending");
		assert.strictEqual(task.priority, 0);
		assert.deepStrictEqual(task.dependsOn, []);
		assert.deepStrictEqual(task.exclusiveResources, []);
		assert.strictEqual(task.worktype, "task");
	});

	it("sanitizes invalid characters in explicit ids", () => {
		scheduler = new TaskScheduler();
		const task = scheduler.add({
			id: "task/with:bad@chars",
			agent: "worker",
			prompt: "Sanitized id task.",
			priority: 0,
			dependsOn: [],
			exclusiveResources: [],
		});
		assert.strictEqual(task.id, "task_with_bad_chars");
	});

	it("generates an id when none is provided", () => {
		scheduler = new TaskScheduler();
		const task = scheduler.add({
			agent: "worker",
			prompt: "Generated id task.",
			priority: 0,
			dependsOn: [],
			exclusiveResources: [],
		});
		assert.ok(task.id.length > 0);
		assert.strictEqual(scheduler.list().length, 1);
	});

	it("rejects duplicate ids", () => {
		scheduler = new TaskScheduler();
		scheduler.add({
			id: "T01",
			agent: "worker",
			prompt: "First.",
			priority: 0,
			dependsOn: [],
			exclusiveResources: [],
		});
		assert.throws(
			() =>
				scheduler.add({
					id: "T01",
					agent: "worker",
					prompt: "Second.",
					priority: 0,
					dependsOn: [],
					exclusiveResources: [],
				}),
			/task "T01" already exists/i,
		);
	});
});

describe("TaskScheduler.loadFromDirectory", () => {
	let tempDir: string | undefined;

	afterEach(() => {
		if (tempDir) {
			rmSync(tempDir, { recursive: true, force: true });
			tempDir = undefined;
		}
	});

	it("returns zero when the directory does not exist", () => {
		tempDir = makeTempDir();
		const scheduler = new TaskScheduler();
		const added = scheduler.loadFromDirectory(join(tempDir, "missing"));
		assert.strictEqual(added, 0);
		assert.deepStrictEqual(scheduler.list(), []);
	});

	it("parses T**.md files with frontmatter into tasks", () => {
		tempDir = makeTempDir();
		writeFileSync(
			join(tempDir, "T01.md"),
			"---\nagent: worker\npriority: 10\ndependsOn: [T02, T03]\nworktype: issue\n---\nFirst task prompt.\n",
		);
		writeFileSync(
			join(tempDir, "T02.md"),
			"No frontmatter here.\n",
		);
		writeFileSync(
			join(tempDir, "README.md"),
			"---\nagent: ignored\n---\nNot a task file.\n",
		);

		const scheduler = new TaskScheduler();
		const added = scheduler.loadFromDirectory(tempDir, "default-bot");
		assert.strictEqual(added, 2);

		const tasks = scheduler.list();
		assert.strictEqual(tasks.length, 2);

		const t01 = tasks.find((t: Task) => t.id === "t01");
		assert.ok(t01);
		assert.strictEqual(t01.agent, "worker");
		assert.strictEqual(t01.priority, 10);
		assert.deepStrictEqual(t01.dependsOn, ["T02", "T03"]);
		assert.strictEqual(t01.worktype, "issue");
		assert.strictEqual(t01.prompt, "First task prompt.");

		const t02 = tasks.find((t: Task) => t.id === "t02");
		assert.ok(t02);
		assert.strictEqual(t02.agent, "default-bot");
		assert.strictEqual(t02.priority, 0);
		assert.deepStrictEqual(t02.dependsOn, []);
		assert.strictEqual(t02.prompt, "No frontmatter here.");
	});

	it("skips task files whose ids already exist in the scheduler", () => {
		tempDir = makeTempDir();
		writeFileSync(
			join(tempDir, "T01.md"),
			"---\nagent: from-file\n---\nFrom file.\n",
		);

		const scheduler = new TaskScheduler();
		scheduler.add({
			id: "t01",
			agent: "existing",
			prompt: "Existing.",
			priority: 0,
			dependsOn: [],
			exclusiveResources: [],
		});
		const added = scheduler.loadFromDirectory(tempDir);
		assert.strictEqual(added, 0);

		const tasks = scheduler.list();
		assert.strictEqual(tasks.length, 1);
		assert.strictEqual(tasks[0].agent, "existing");
	});
});

describe("TaskScheduler disk persistence", () => {
	let tempDir: string | undefined;

	afterEach(() => {
		if (tempDir) {
			rmSync(tempDir, { recursive: true, force: true });
			tempDir = undefined;
		}
	});

	it("persists tasks to disk and reloads them on a new instance", () => {
		tempDir = makeTempDir();
		const queueFile = join(tempDir, "queue.json");

		const first = new TaskScheduler(queueFile);
		const added = first.add({
			id: "T01",
			agent: "worker",
			prompt: "Persist me.",
			priority: 0,
			dependsOn: [],
			exclusiveResources: [],
		});
		assert.strictEqual(added.id, "T01");
		first.markCompleted("T01", "done");
		assert.ok(existsSync(queueFile));

		const second = new TaskScheduler(queueFile);
		const tasks = second.list();
		assert.strictEqual(tasks.length, 1);
		assert.strictEqual(tasks[0].id, "T01");
		assert.strictEqual(tasks[0].status, "completed");
		assert.strictEqual(tasks[0].result, "done");
		assert.strictEqual(tasks[0].agent, "worker");
		assert.strictEqual(tasks[0].prompt, "Persist me.");
	});

	it("starts empty when the queue file is missing", () => {
		tempDir = makeTempDir();
		const scheduler = new TaskScheduler(join(tempDir, "missing", "queue.json"));
		assert.deepStrictEqual(scheduler.list(), []);
	});

	it("ignores a corrupt queue file and starts empty", () => {
		tempDir = makeTempDir();
		const queueFile = join(tempDir, "queue.json");
		writeFileSync(queueFile, "not valid json");

		const scheduler = new TaskScheduler(queueFile);
		assert.deepStrictEqual(scheduler.list(), []);
	});
});
