/**
 * Task scheduler: an in-memory queue with optional disk backup.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export type WorkType = "issue" | "task";

export type FrontmatterValue = string | number | boolean | string[];
export type Frontmatter = Record<string, FrontmatterValue>;

export interface Task {
	/** Unique task id. */
	id: string;
	/** Agent name or role to use. */
	agent: string;
	/** Prompt / instruction for the agent. */
	prompt: string;
	/** Working directory for the subagent. */
	cwd?: string;
	/** Higher numbers run earlier (after dependencies). */
	priority: number;
	/** Task ids that must complete before this one runs. */
	dependsOn: string[];
	/** Resource identifiers this task needs exclusive access to. */
	exclusiveResources: string[];
	/** Whether this subagent is fixing an issue or doing general work. */
	worktype?: WorkType;
	/** Current state. */
	status: "pending" | "running" | "completed" | "failed" | "skipped";
	/** Result summary, set on completion. */
	result?: string;
}

function generateId(): string {
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeTaskId(id: string): string {
	return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function splitFrontmatter(raw: string): { frontmatter: Frontmatter; body: string } {
	if (!raw.startsWith("---\n")) return { frontmatter: {}, body: raw };
	const end = raw.indexOf("\n---\n", 4);
	if (end === -1) return { frontmatter: {}, body: raw };

	const yamlText = raw.slice(4, end);
	const body = raw.slice(end + 5);
	const frontmatter: Frontmatter = {};

	for (const line of yamlText.split("\n")) {
		const idx = line.indexOf(":");
		if (idx === -1) continue;
		const key = line.slice(0, idx).trim();
		let value: FrontmatterValue = line.slice(idx + 1).trim();
		if (typeof value === "string" && value.startsWith("[") && value.endsWith("]")) {
			value = value
				.slice(1, -1)
				.split(",")
				.map((s: string) => s.trim())
				.filter(Boolean);
		} else if (/^-?\d+$/.test(value)) {
			value = parseInt(value, 10);
		} else if (value === "true" || value === "false") {
			value = value === "true";
		}
		frontmatter[key] = value;
	}
	return { frontmatter, body };
}

export class TaskScheduler {
	private tasks: Task[] = [];
	private readonly queueFile?: string;

	constructor(queueFile?: string) {
		this.queueFile = queueFile;
		if (queueFile) this.loadFromDisk();
	}

	add(task: Omit<Task, "id" | "status"> & { id?: string }): Task {
		const id = task.id ? sanitizeTaskId(task.id) : generateId();
		if (this.tasks.some((t) => t.id === id)) {
			throw new Error(`Task "${id}" already exists.`);
		}
		const entry: Task = {
			id,
			agent: task.agent,
			prompt: task.prompt,
			cwd: task.cwd,
			priority: task.priority ?? 0,
			dependsOn: task.dependsOn ?? [],
			exclusiveResources: task.exclusiveResources ?? [],
			worktype: task.worktype ?? "task",
			status: "pending",
		};
		this.tasks.push(entry);
		this.persist();
		return entry;
	}

	loadFromDirectory(dir: string, defaultAgent = "worker"): number {
		let added = 0;
		if (!fs.existsSync(dir)) return 0;

		const entries = fs.readdirSync(dir).sort();
		for (const name of entries) {
			if (!/^T\d+\.md$/i.test(name)) continue;
			const filePath = path.join(dir, name);
			const stat = fs.statSync(filePath);
			if (!stat.isFile()) continue;

			const raw = fs.readFileSync(filePath, "utf8");
			// Parse optional YAML frontmatter.
			const { frontmatter, body } = splitFrontmatter(raw);
			const taskId = name.replace(/\.md$/i, "").toLowerCase();
			if (this.tasks.some((t) => t.id === taskId)) continue;

			this.add({
				id: taskId,
				agent: (frontmatter.agent as string | undefined) ?? defaultAgent,
				prompt: body.trim(),
				cwd: frontmatter.cwd as string | undefined,
				priority: (frontmatter.priority as number | undefined) ?? 0,
				dependsOn: (frontmatter.dependsOn as string[] | undefined) ?? [],
				exclusiveResources: (frontmatter.exclusiveResources as string[] | undefined) ?? [],
				worktype: (frontmatter.worktype as WorkType | undefined) ?? "task",
			});
			added++;
		}
		this.persist();
		return added;
	}

	remove(id: string): boolean {
		const before = this.tasks.length;
		this.tasks = this.tasks.filter((t) => t.id !== id);
		const changed = this.tasks.length !== before;
		if (changed) this.persist();
		return changed;
	}

	clear(): void {
		this.tasks = [];
		this.persist();
	}

	list(): readonly Task[] {
		return this.tasks.slice();
	}

	pending(): Task[] {
		return this.tasks.filter((t) => t.status === "pending");
	}

	markRunning(id: string): void {
		this.update(id, (t) => {
			t.status = "running";
		});
	}

	markCompleted(id: string, result: string): void {
		this.update(id, (t) => {
			t.status = "completed";
			t.result = result;
		});
	}

	markFailed(id: string, result: string): void {
		this.update(id, (t) => {
			t.status = "failed";
			t.result = result;
		});
	}

	markSkipped(id: string, result: string): void {
		this.update(id, (t) => {
			t.status = "skipped";
			t.result = result;
		});
	}

	private update(id: string, fn: (task: Task) => void): void {
		const task = this.tasks.find((t) => t.id === id);
		if (!task) return;
		fn(task);
		this.persist();
	}

	/** Returns tasks whose dependencies are satisfied, sorted by priority. */
	ready(): Task[] {
		const completed = new Set(this.tasks.filter((t) => t.status === "completed").map((t) => t.id));
		const failed = new Set(this.tasks.filter((t) => t.status === "failed" || t.status === "skipped").map((t) => t.id));

		return this.tasks
			.filter((t) => t.status === "pending")
			.filter((t) => {
				for (const dep of t.dependsOn) {
					if (!completed.has(dep)) return false;
				}
				return true;
			})
			.sort((a, b) => b.priority - a.priority);
	}

	/** True when every task is terminal. */
	isDone(): boolean {
		return this.tasks.every((t) => t.status === "completed" || t.status === "failed" || t.status === "skipped");
	}

	private persist(): void {
		if (!this.queueFile) return;
		try {
			fs.mkdirSync(path.dirname(this.queueFile), { recursive: true });
			fs.writeFileSync(this.queueFile, JSON.stringify(this.tasks, null, 2), "utf8");
		} catch {
			/* ignore persistence failures */
		}
	}

	private loadFromDisk(): void {
		if (!this.queueFile || !fs.existsSync(this.queueFile)) return;
		try {
			const data = JSON.parse(fs.readFileSync(this.queueFile, "utf8"));
			if (Array.isArray(data)) this.tasks = data;
		} catch {
			/* ignore corrupt queue file */
		}
	}
}
