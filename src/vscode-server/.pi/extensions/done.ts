/**
 * /done command
 *
 * Runs a final validation pass (package.json typecheck/test scripts) and then
 * cleans the session workspace (`work/`) and the local issue tracker (`issues/`)
 * when you type `/done` in the pi console. Asks for confirmation first,
 * deletes directory contents, and keeps the directories themselves.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { copyFile, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

const WORK_DIR_NAME = "work";
const ISSUES_DIR_NAME = "issues";
const TASKS_DIR_NAME = "tasks";
const ARCHIVE_DIR_NAME = "archive";

type IssueStatus = "OPEN" | "RESOLVED" | "IGNORED" | "NEED ENGINEER";

const ARCHIVABLE_STATUSES: readonly IssueStatus[] = ["RESOLVED", "IGNORED"];

interface PackageScripts {
    [name: string]: string | undefined;
}

export async function isWorkingTreeClean(pi: ExtensionAPI, cwd: string): Promise<boolean> {
    try {
        const { stdout, code } = await pi.exec("git", ["status", "--porcelain"], { cwd });
        if (code !== 0) return true;
        return stdout.trim() === "";
    } catch {
        return true;
    }
}

export async function readPackageScripts(cwd: string): Promise<PackageScripts> {
    try {
        const pkg = JSON.parse(await readFile(join(cwd, "package.json"), "utf-8")) as {
            scripts?: PackageScripts;
        };
        return pkg.scripts ?? {};
    } catch {
        return {};
    }
}

export function parseIssueFrontmatterStatus(content: string): IssueStatus | undefined {
    const match = content.match(/^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/);
    if (!match) return undefined;

    for (const line of match[1].split("\n")) {
        const colonIndex = line.indexOf(":");
        if (colonIndex === -1) continue;
        const key = line.slice(0, colonIndex).trim();
        if (key !== "status") continue;
        const value = line
            .slice(colonIndex + 1)
            .trim()
            .replace(/^["']|["']$/g, "");
        if (
            value === "OPEN" ||
            value === "RESOLVED" ||
            value === "IGNORED" ||
            value === "NEED ENGINEER"
        ) {
            return value;
        }
    }

    return undefined;
}

export async function archiveResolvedIssues(
    issuesDir: string,
): Promise<{ archived: number; errors: string[] }> {
    const result = { archived: 0, errors: [] as string[] };
    const archiveDir = join(issuesDir, ARCHIVE_DIR_NAME);

    let entries: string[] = [];
    try {
        entries = await readdir(issuesDir);
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        result.errors.push(`read ${issuesDir}: ${message}`);
        return result;
    }

    try {
        await mkdir(archiveDir, { recursive: true });
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        result.errors.push(`create ${archiveDir}: ${message}`);
        return result;
    }

    for (const entry of entries) {
        if (!entry.endsWith(".md")) continue;
        const issuePath = join(issuesDir, entry);
        try {
            const info = await stat(issuePath);
            if (!info.isFile()) continue;
            const content = await readFile(issuePath, "utf-8");
            const status = parseIssueFrontmatterStatus(content);
            if (status && ARCHIVABLE_STATUSES.includes(status)) {
                await copyFile(issuePath, join(archiveDir, entry));
                result.archived++;
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            result.errors.push(`${entry}: ${message}`);
        }
    }

    return result;
}

export async function directoryExists(dir: string): Promise<boolean> {
    try {
        const info = await stat(dir);
        return info.isDirectory();
    } catch {
        return false;
    }
}

export async function cleanDirectory(
    dir: string,
    preserve?: Set<string>,
): Promise<{ deleted: number; errors: string[] }> {
    const result = { deleted: 0, errors: [] as string[] };

    try {
        const entries = await readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (preserve?.has(entry.name)) continue;
            const entryPath = join(dir, entry.name);
            try {
                await rm(entryPath, { recursive: true, force: true });
                result.deleted++;
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                result.errors.push(`${entry.name}: ${message}`);
            }
        }
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        result.errors.push(`read ${dir}: ${message}`);
    }

    return result;
}

interface Check {
    label: string;
    command: string;
    args: string[];
}

interface CheckResult {
    label: string;
    ok: boolean;
    code: number;
    stdout: string;
    stderr: string;
}

export async function runChecks(pi: ExtensionAPI, cwd: string, scripts: PackageScripts): Promise<CheckResult[]> {
    const checks: Check[] = [];
    if (scripts.typecheck) {
        checks.push({ label: "typecheck", command: "npm", args: ["run", "typecheck"] });
    }
    if (scripts.test) {
        checks.push({ label: "test", command: "npm", args: ["test"] });
    }

    const results: CheckResult[] = [];
    for (const check of checks) {
        const { stdout, stderr, code, killed, truncated } = await pi.exec(check.command, check.args, { cwd });
        results.push({
            label: check.label,
            ok: code === 0 && !killed && !truncated,
            code,
            stdout,
            stderr,
        });
    }
    return results;
}

export default function doneExtension(pi: ExtensionAPI) {
    pi.registerCommand("done", {
        description: "Run final checks/tests, then clean work/ and issues/ folders",
        handler: async (_args, ctx) => {
            const cwd = ctx.cwd;

            const workingTreeClean = await isWorkingTreeClean(pi, cwd);
            if (!workingTreeClean) {
                ctx.ui.notify("Uncommitted changes detected; aborting /done cleanup.", "error");
                return;
            }

            const scripts = await readPackageScripts(cwd);

            ctx.ui.notify("Running final checks...", "info");
            const checkResults = await runChecks(pi, cwd, scripts);
            const allPassed = checkResults.every((r) => r.ok);

            if (checkResults.length === 0) {
                ctx.ui.notify("No typecheck or test script found in package.json; skipping checks.", "info");
            } else {
                for (const r of checkResults) {
                    if (r.ok) {
                        ctx.ui.notify(`${r.label}: passed`, "info");
                    } else {
                        const detail = (r.stderr.trim() || r.stdout.trim() || `exit code ${r.code}`).slice(0, 200);
                        ctx.ui.notify(`${r.label}: failed (${detail})`, "error");
                    }
                }
            }

            const workDir = resolve(cwd, WORK_DIR_NAME);
            const issuesDir = resolve(cwd, ISSUES_DIR_NAME);

            const targets = [
                { label: WORK_DIR_NAME, path: workDir },
                { label: ISSUES_DIR_NAME, path: issuesDir },
            ];

            const existing = await Promise.all(
                targets.map(async (t) => ({ ...t, exists: await directoryExists(t.path) })),
            );
            const present = existing.filter((t) => t.exists);

            if (present.length === 0) {
                ctx.ui.notify("Nothing to clean: work/ and issues/ do not exist.", "info");
                return;
            }

            if (ctx.hasUI) {
                const list = present.map((t) => `  • ${t.path}`).join("\n");
                let body = `This will delete all contents of:\n${list}\n\nThe folders themselves will be kept.`;
                if (!allPassed) {
                    body = `Some checks failed.\n\n${body}\n\nProceed anyway?`;
                }
                const confirmed = await ctx.ui.confirm(
                    allPassed ? "Clean up?" : "Checks failed — clean up anyway?",
                    body,
                );
                if (!confirmed) {
                    ctx.ui.notify("Cleanup cancelled.", "info");
                    return;
                }
            } else if (!allPassed) {
                ctx.ui.notify("Checks failed and no interactive UI is available; aborting cleanup.", "error");
                return;
            }

            const results = await Promise.all(
                present.map(async (t) => {
                    if (t.label === WORK_DIR_NAME) {
                        const tasksPath = join(t.path, TASKS_DIR_NAME);
                        const preserveTasks = await directoryExists(tasksPath);
                        const outcome = await cleanDirectory(
                            t.path,
                            preserveTasks ? new Set([TASKS_DIR_NAME]) : undefined,
                        );
                        if (preserveTasks) {
                            ctx.ui.notify(`${WORK_DIR_NAME}/${TASKS_DIR_NAME}/ was preserved.`, "info");
                        }
                        return { label: t.label, path: t.path, ...outcome };
                    }
                    const archiveOutcome = await archiveResolvedIssues(t.path);
                    if (archiveOutcome.archived > 0) {
                        ctx.ui.notify(
                            `${ISSUES_DIR_NAME}: archived ${archiveOutcome.archived} resolved issue(s) to ${ISSUES_DIR_NAME}/${ARCHIVE_DIR_NAME}/.`,
                            "info",
                        );
                    }
                    for (const err of archiveOutcome.errors) {
                        ctx.ui.notify(`${ISSUES_DIR_NAME}/archive error: ${err}`, "error");
                    }
                    const outcome = await cleanDirectory(t.path, new Set([ARCHIVE_DIR_NAME]));
                    return { label: t.label, path: t.path, ...outcome };
                }),
            );

            for (const r of results) {
                if (r.errors.length > 0) {
                    ctx.ui.notify(
                        `${r.label}: cleaned ${r.deleted} item(s), ${r.errors.length} error(s).`,
                        "error",
                    );
                } else {
                    ctx.ui.notify(`${r.label}: cleaned ${r.deleted} item(s).`, "info");
                }
            }
        },
    });
}
