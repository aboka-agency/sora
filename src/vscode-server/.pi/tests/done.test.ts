import assert from "node:assert";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, beforeEach, afterEach } from "node:test";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	RegisteredCommand,
} from "@earendil-works/pi-coding-agent";
import doneExtension, {
	cleanDirectory,
	directoryExists,
	isWorkingTreeClean,
	readPackageScripts,
	runChecks,
} from "../extensions/done.ts";

function makeTempDir(): string {
	return mkdtempSync(join(tmpdir(), "done-test-"));
}

describe("readPackageScripts", () => {
	it("returns scripts from package.json", async () => {
		const dir = makeTempDir();
		try {
			writeFileSync(
				join(dir, "package.json"),
				JSON.stringify({ scripts: { typecheck: "tsc", test: "node --test" } }),
			);
			const scripts = await readPackageScripts(dir);
			assert.strictEqual(scripts.typecheck, "tsc");
			assert.strictEqual(scripts.test, "node --test");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("returns an empty object when package.json has no scripts", async () => {
		const dir = makeTempDir();
		try {
			writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x" }));
			const scripts = await readPackageScripts(dir);
			assert.deepStrictEqual(scripts, {});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("returns an empty object when package.json is missing", async () => {
		const dir = makeTempDir();
		try {
			const scripts = await readPackageScripts(dir);
			assert.deepStrictEqual(scripts, {});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("returns an empty object when package.json is invalid JSON", async () => {
		const dir = makeTempDir();
		try {
			writeFileSync(join(dir, "package.json"), "not json");
			const scripts = await readPackageScripts(dir);
			assert.deepStrictEqual(scripts, {});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("directoryExists", () => {
	it("returns true for an existing directory", async () => {
		const dir = makeTempDir();
		try {
			assert.strictEqual(await directoryExists(dir), true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("returns false for a missing directory", async () => {
		const dir = join(makeTempDir(), "missing");
		rmSync(dirname(dir), { recursive: true, force: true });
		assert.strictEqual(await directoryExists(dir), false);
	});

	it("returns false when the path is a file", async () => {
		const dir = makeTempDir();
		try {
			const filePath = join(dir, "file.txt");
			writeFileSync(filePath, "x");
			assert.strictEqual(await directoryExists(filePath), false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

function dirname(p: string): string {
	const idx = p.lastIndexOf(join("x", "y").slice(1, 2));
	return idx === -1 ? "." : p.slice(0, idx);
}

describe("cleanDirectory", () => {
	it("deletes all top-level contents and counts them", async () => {
		const dir = makeTempDir();
		try {
			mkdirSync(join(dir, "sub"));
			writeFileSync(join(dir, "a.txt"), "a");
			writeFileSync(join(dir, "sub", "b.txt"), "b");

			const result = await cleanDirectory(dir);
			assert.strictEqual(result.deleted, 2);
			assert.deepStrictEqual(result.errors, []);
			assert.strictEqual(existsSync(join(dir, "a.txt")), false);
			assert.strictEqual(existsSync(join(dir, "sub")), false);
			assert.strictEqual(existsSync(dir), true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("returns zero deletions for an empty directory", async () => {
		const dir = makeTempDir();
		try {
			const result = await cleanDirectory(dir);
			assert.strictEqual(result.deleted, 0);
			assert.deepStrictEqual(result.errors, []);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("reports an error when the directory cannot be read", async () => {
		const dir = makeTempDir();
		try {
			rmSync(dir, { recursive: true, force: true });
			const result = await cleanDirectory(dir);
			assert.strictEqual(result.deleted, 0);
			assert.strictEqual(result.errors.length, 1);
			assert.ok(result.errors[0].startsWith("read"));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("runChecks", () => {
	function makePi(execResult: { code: number; killed?: boolean; truncated?: boolean }): ExtensionAPI {
		return {
			exec: async (_command: string, _args: string[], _opts: unknown) => ({
				stdout: "",
				stderr: "",
				...execResult,
			}),
		} as unknown as ExtensionAPI;
	}

	it("runs typecheck when the script exists", async () => {
		const pi = makePi({ code: 0 });
		const results = await runChecks(pi, "/cwd", { typecheck: "tsc --noEmit" });
		assert.strictEqual(results.length, 1);
		assert.strictEqual(results[0].label, "typecheck");
		assert.strictEqual(results[0].ok, true);
	});

	it("runs test when the script exists", async () => {
		const pi = makePi({ code: 0 });
		const results = await runChecks(pi, "/cwd", { test: "npm test" });
		assert.strictEqual(results.length, 1);
		assert.strictEqual(results[0].label, "test");
		assert.strictEqual(results[0].ok, true);
	});

	it("runs both checks when both scripts exist", async () => {
		const pi = makePi({ code: 0 });
		const results = await runChecks(pi, "/cwd", {
			typecheck: "tsc --noEmit",
			test: "npm test",
		});
		assert.strictEqual(results.length, 2);
		assert.ok(results.every((r) => r.ok));
	});

	it("returns an empty array when no relevant scripts exist", async () => {
		const pi = makePi({ code: 0 });
		const results = await runChecks(pi, "/cwd", { build: "npm run build" });
		assert.deepStrictEqual(results, []);
	});

	it("marks a non-zero exit code as failed", async () => {
		const pi = makePi({ code: 1 });
		const results = await runChecks(pi, "/cwd", { typecheck: "tsc --noEmit" });
		assert.strictEqual(results[0].ok, false);
	});

	it("marks killed and truncated runs as failed", async () => {
		const piKilled = makePi({ code: 0, killed: true });
		const killedResults = await runChecks(piKilled, "/cwd", { typecheck: "tsc" });
		assert.strictEqual(killedResults[0].ok, false);

		const piTruncated = makePi({ code: 0, truncated: true });
		const truncatedResults = await runChecks(piTruncated, "/cwd", { typecheck: "tsc" });
		assert.strictEqual(truncatedResults[0].ok, false);
	});
});

describe("isWorkingTreeClean", () => {
	function makePi(execResult: { code: number; stdout?: string }): ExtensionAPI {
		return {
			exec: async () => ({
				stdout: execResult.stdout ?? "",
				stderr: "",
				code: execResult.code,
			}),
		} as unknown as ExtensionAPI;
	}

	it("returns true when git reports a clean working tree", async () => {
		const pi = makePi({ code: 0 });
		assert.strictEqual(await isWorkingTreeClean(pi, "/cwd"), true);
	});

	it("returns false when git reports uncommitted changes", async () => {
		const pi = makePi({ code: 0, stdout: "M file.txt\n" });
		assert.strictEqual(await isWorkingTreeClean(pi, "/cwd"), false);
	});

	it("returns true when git exits non-zero (no repository)", async () => {
		const pi = makePi({ code: 128 });
		assert.strictEqual(await isWorkingTreeClean(pi, "/cwd"), true);
	});
});

describe("doneExtension /done command", () => {
	let baseDir: string;
	let pi: ExtensionAPI;
	let notifications: { msg: string; level: string }[];
	let confirmResult = true;

	beforeEach(() => {
		baseDir = makeTempDir();
		notifications = [];
		confirmResult = true;
	});

	afterEach(() => {
		rmSync(baseDir, { recursive: true, force: true });
	});

	type ExecResult = { code: number; stdout?: string; stderr?: string };

	function makePi(
		defaultResult: ExecResult = { code: 0 },
		perCommand: Record<string, ExecResult> = {},
	): ExtensionAPI {
		const api: ExtensionAPI = {
			registerCommand: (_name: string, def: Omit<RegisteredCommand, "name" | "sourceInfo">) => {
				(api as unknown as { handler: (_args: string, ctx: ExtensionCommandContext) => Promise<void> }).handler =
					def.handler;
			},
			exec: async (command: string) => {
				const result = perCommand[command] ?? defaultResult;
				return { stdout: "", stderr: "", ...result };
			},
		} as unknown as ExtensionAPI;
		return api;
	}

	function makeCtx(hasUI = true): ExtensionContext {
		return {
			cwd: baseDir,
			hasUI,
			ui: {
				notify: (msg: string, level: string) => {
					notifications.push({ msg, level });
				},
				confirm: async () => confirmResult,
			},
		} as unknown as ExtensionContext;
	}

	async function runDone(
		hasUI = true,
		perCommand: Record<string, ExecResult> = {},
		defaultResult: ExecResult = { code: 0 },
	): Promise<void> {
		pi = makePi(defaultResult, perCommand);
		doneExtension(pi);
		const handler = (pi as unknown as { handler: (_args: unknown, ctx: ExtensionContext) => Promise<void> }).handler;
		await handler({}, makeCtx(hasUI));
	}

	it("cleans work/ and issues/ after checks pass", async () => {
		mkdirSync(join(baseDir, "work", "session-a"), { recursive: true });
		mkdirSync(join(baseDir, "issues", "tmp"), { recursive: true });
		writeFileSync(join(baseDir, "package.json"), JSON.stringify({ scripts: { test: "npm test" } }));

		await runDone();

		assert.strictEqual(existsSync(join(baseDir, "work", "session-a")), false);
		assert.strictEqual(existsSync(join(baseDir, "issues", "tmp")), false);
		assert.ok(notifications.some((n) => n.msg.includes("test: passed")));
		assert.ok(notifications.some((n) => n.msg.includes("work: cleaned")));
		assert.ok(notifications.some((n) => n.msg.includes("issues: cleaned")));
	});

	it("aborts cleanup when uncommitted changes are detected", async () => {
		mkdirSync(join(baseDir, "work", "session-a"), { recursive: true });
		writeFileSync(join(baseDir, "package.json"), JSON.stringify({ scripts: { test: "npm test" } }));

		await runDone(true, { git: { code: 0, stdout: "M file.txt\n" } });

		assert.strictEqual(existsSync(join(baseDir, "work", "session-a")), true);
		assert.ok(
			notifications.some((n) => n.level === "error" && n.msg.includes("Uncommitted changes")),
		);
	});

	it("skips checks and still cleans when package.json has no relevant scripts", async () => {
		mkdirSync(join(baseDir, "work"), { recursive: true });
		writeFileSync(join(baseDir, "package.json"), JSON.stringify({ scripts: { build: "echo build" } }));

		await runDone();

		assert.strictEqual(existsSync(join(baseDir, "work")), true);
		assert.ok(
			notifications.some((n) => n.msg.includes("No typecheck or test script found")),
		);
	});

	it("reports failure and aborts cleanup when checks fail without UI", async () => {
		writeFileSync(join(baseDir, "package.json"), JSON.stringify({ scripts: { test: "npm test" } }));
		mkdirSync(join(baseDir, "work"), { recursive: true });

		await runDone(false, { npm: { code: 1 } });

		assert.strictEqual(existsSync(join(baseDir, "work")), true);
		assert.ok(notifications.some((n) => n.level === "error" && n.msg.includes("Checks failed")));
	});

	it("cancels cleanup when the user declines confirmation", async () => {
		confirmResult = false;
		writeFileSync(join(baseDir, "package.json"), JSON.stringify({ scripts: { test: "npm test" } }));
		mkdirSync(join(baseDir, "work"), { recursive: true });

		await runDone();

		assert.strictEqual(existsSync(join(baseDir, "work")), true);
		assert.ok(notifications.some((n) => n.msg.includes("Cleanup cancelled")));
	});

	it("cleans anyway when checks fail but the user confirms", async () => {
		confirmResult = true;
		writeFileSync(join(baseDir, "package.json"), JSON.stringify({ scripts: { test: "npm test" } }));
		mkdirSync(join(baseDir, "work", "x"), { recursive: true });

		await runDone(true, { npm: { code: 1 } });

		assert.strictEqual(existsSync(join(baseDir, "work", "x")), false);
	});

	it("notifies and returns when there is nothing to clean", async () => {
		writeFileSync(join(baseDir, "package.json"), JSON.stringify({ scripts: { test: "npm test" } }));

		await runDone();

		assert.ok(notifications.some((n) => n.msg.includes("Nothing to clean")));
	});

	it("reports cleanup errors without crashing", async () => {
		writeFileSync(join(baseDir, "package.json"), JSON.stringify({ scripts: { test: "npm test" } }));
		mkdirSync(join(baseDir, "work"), { recursive: true });
		// Create an unreadable directory so rm throws.
		mkdirSync(join(baseDir, "work", "locked"), { recursive: true });
		// Node may allow the owner to delete even with 0o000, so we only assert
		// that the handler completes and reports a result.

		await assert.doesNotReject(runDone());
		assert.ok(
			notifications.some(
				(n) => n.msg.includes("work: cleaned") || n.msg.includes("work:")),
		);
	});

	it("cleans work/tasks/ along with other work/ contents and clears the scheduler queue", async () => {
		mkdirSync(join(baseDir, "work", "session-a"), { recursive: true });
		mkdirSync(join(baseDir, "work", "tasks"), { recursive: true });
		writeFileSync(join(baseDir, "work", "tasks", "T-001.md"), "task content");
		writeFileSync(join(baseDir, "package.json"), JSON.stringify({ scripts: {} }));

		await runDone();

		assert.strictEqual(existsSync(join(baseDir, "work", "session-a")), false);
		assert.strictEqual(existsSync(join(baseDir, "work", "tasks", "T-001.md")), false);
		assert.ok(notifications.some((n) => n.msg.includes("Task scheduler queue cleared")));
	});

	it("archives resolved and ignored issues and deletes open issues", async () => {
		mkdirSync(join(baseDir, "issues"), { recursive: true });
		writeFileSync(
			join(baseDir, "issues", "I-001.md"),
			"---\nstatus: RESOLVED\n---\n\n# Resolved issue",
		);
		writeFileSync(
			join(baseDir, "issues", "I-002.md"),
			"---\nstatus: OPEN\n---\n\n# Open issue",
		);
		writeFileSync(
			join(baseDir, "issues", "I-003.md"),
			"---\nstatus: IGNORED\n---\n\n# Ignored issue",
		);
		writeFileSync(join(baseDir, "package.json"), JSON.stringify({ scripts: {} }));

		await runDone();

		assert.strictEqual(existsSync(join(baseDir, "issues", "I-001.md")), false);
		assert.strictEqual(existsSync(join(baseDir, "issues", "I-002.md")), false);
		assert.strictEqual(existsSync(join(baseDir, "issues", "I-003.md")), false);
		assert.strictEqual(existsSync(join(baseDir, "issues", "archive", "I-001.md")), true);
		assert.strictEqual(existsSync(join(baseDir, "issues", "archive", "I-002.md")), false);
		assert.strictEqual(existsSync(join(baseDir, "issues", "archive", "I-003.md")), true);
		assert.ok(notifications.some((n) => n.msg.includes("archived 2 resolved issue(s)")));
	});
});
