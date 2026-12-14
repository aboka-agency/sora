#!/usr/bin/env tsx
/**
 * Verify that local issues are archived in a remote Git repository.
 *
 * Usage:
 *   npx tsx .pi/tools/issue-archive-check.ts <remote-url> <branch> [local-issues-dir]
 *
 * Example:
 *   npx tsx .pi/tools/issue-archive-check.ts https://github.com/aboka-agency/sora.git dev ./issues
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

function sha256(path: string): string {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function walk(dir: string, base = dir): string[] {
    const entries: string[] = [];
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const stat = statSync(full);
        if (stat.isDirectory()) {
            entries.push(...walk(full, base));
        } else {
            entries.push(relative(base, full));
        }
    }
    return entries.sort();
}

function run(cmd: string, args: string[], cwd?: string) {
    const result = spawnSync(cmd, args, {
        cwd,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
    });
    if (result.status !== 0) {
        throw new Error(`${cmd} ${args.join(" ")} failed:\n${result.stderr}`);
    }
    return result;
}

function main() {
    const remoteUrl = process.argv[2];
    const branch = process.argv[3];
    const localIssuesDir = process.argv[4] || "./issues";

    if (!remoteUrl || !branch) {
        console.error("Usage: npx tsx issue-archive-check.ts <remote-url> <branch> [local-issues-dir]");
        process.exit(2);
    }

    const localDir = join(process.cwd(), localIssuesDir);
    const localFiles = walk(localDir);

    if (localFiles.length === 0) {
        console.error(`No issue files found in ${localDir}`);
        process.exit(1);
    }

    const tmpDir = mkdtempSync(join(tmpdir(), "issue-archive-check-"));
    try {
        console.log(`Cloning ${remoteUrl}#${branch}...`);
        run("git", ["clone", "--branch", branch, "--single-branch", "--depth", "1", remoteUrl, tmpDir]);

        const remoteIssuesDir = join(tmpDir, "issues");
        const remoteFiles = walk(remoteIssuesDir);

        const missing: string[] = [];
        const different: string[] = [];

        for (const file of localFiles) {
            const localPath = join(localDir, file);
            const remotePath = join(remoteIssuesDir, file);

            if (!remoteFiles.includes(file)) {
                missing.push(file);
                continue;
            }

            if (sha256(localPath) !== sha256(remotePath)) {
                different.push(file);
            }
        }

        const extra = remoteFiles.filter((f) => !localFiles.includes(f));

        if (missing.length === 0 && different.length === 0) {
            console.log(`✅ All ${localFiles.length} local issue files match remote ${branch} branch.`);
            if (extra.length > 0) {
                console.log(`ℹ️  Remote has ${extra.length} extra files not present locally:`);
                for (const f of extra) console.log(`   - ${f}`);
            }
            process.exit(0);
        }

        console.error(`❌ Archive mismatch for remote ${branch} branch:`);
        if (missing.length) {
            console.error(`  Missing on remote (${missing.length}):`);
            for (const f of missing) console.error(`    - ${f}`);
        }
        if (different.length) {
            console.error(`  Different content (${different.length}):`);
            for (const f of different) console.error(`    - ${f}`);
        }
        if (extra.length) {
            console.error(`  Extra on remote (${extra.length}):`);
            for (const f of extra) console.error(`    - ${f}`);
        }
        process.exit(1);
    } finally {
        rmSync(tmpDir, { recursive: true, force: true });
    }
}

main();
