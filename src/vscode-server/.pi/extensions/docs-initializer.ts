/**
 * Docs Initializer
 *
 * Ensures that project documentation scaffolding exists at the start of every
 * agent session. Right now this means creating `docs/todo.md` (and its parent
 * directory) if it is missing, so the workspace always has a place to track
 * pending work.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const TODO_PATH = "docs/todo.md";

const DEFAULT_TODO = `# TODO

Tracks pending work for the Sora project.
`;

export function ensureDocsTodo(cwd: string): string {
	const filePath = path.resolve(cwd, TODO_PATH);
	if (!fs.existsSync(filePath)) {
		fs.mkdirSync(path.dirname(filePath), { recursive: true });
		fs.writeFileSync(filePath, DEFAULT_TODO, "utf8");
	}
	return filePath;
}

export default function docsInitializerExtension(pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx: ExtensionContext) => {
		ensureDocsTodo(ctx.cwd);
	});
}
