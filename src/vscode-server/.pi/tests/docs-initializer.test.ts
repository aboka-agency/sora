import assert from "node:assert";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import docsInitializerExtension, { ensureDocsTodo } from "../extensions/docs-initializer.ts";

function makeTempBase(): string {
	return mkdtempSync(join(tmpdir(), "docs-init-test-"));
}

describe("ensureDocsTodo", () => {
	it("creates docs/todo.md when it is missing", () => {
		const baseDir = makeTempBase();
		try {
			const filePath = ensureDocsTodo(baseDir);
			assert.strictEqual(filePath, join(baseDir, "docs", "todo.md"));
			assert.ok(statSync(filePath).isFile());
			const content = readFileSync(filePath, "utf8");
			assert.match(content, /# TODO/);
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("does not overwrite an existing docs/todo.md", () => {
		const baseDir = makeTempBase();
		try {
			const filePath = ensureDocsTodo(baseDir);
			writeFileSync(filePath, "existing content", "utf8");

			const secondPath = ensureDocsTodo(baseDir);
			assert.strictEqual(secondPath, filePath);
			assert.strictEqual(readFileSync(filePath, "utf8"), "existing content");
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});
});

describe("docsInitializerExtension", () => {
	it("creates docs/todo.md on session_start", async () => {
		const baseDir = makeTempBase();
		try {
			const handlers: Record<string, (event: unknown, ctx: ExtensionContext) => Promise<unknown>> = {};
			const pi = {
				on: (event: string, fn: (event: unknown, ctx: ExtensionContext) => Promise<unknown>) => {
					handlers[event] = fn;
				},
			} as unknown as ExtensionAPI;

			docsInitializerExtension(pi);

			await handlers["session_start"](
				{ reason: "startup" },
				{ cwd: baseDir, ui: { notify: () => {} } } as unknown as ExtensionContext,
			);

			const todoPath = join(baseDir, "docs", "todo.md");
			assert.ok(statSync(todoPath).isFile());
			assert.match(readFileSync(todoPath, "utf8"), /# TODO/);
		} finally {
			rmSync(baseDir, { recursive: true, force: true });
		}
	});
});
