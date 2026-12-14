#!/usr/bin/env tsx
// AST policy checker.
//
// Reads docs/ast-analysis/summary.json (produced by ast:generate) and
// enforces project-wide policies for .pi/extensions/. It never parses source
// files directly.

import { readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const SUMMARY_PATH = join(__dirname, "../../docs/ast-analysis/summary.json");
const isMain = import.meta.url === pathToFileURL(process.argv[1]).href;

/**
 * Extension files that are currently allowed to exist without a corresponding
 * .test.ts. See issue I-002 for the missing coverage.
 */
export const TEST_COVERAGE_ALLOW_LIST: readonly string[] = [];


/**
 * Modules that extensions are forbidden from importing. These are low-level
 * network APIs; extensions should interact with the harness/SDK, not raw
 * sockets.
 */
export const BANNED_NETWORK_MODULES: readonly string[] = [
    "node:http",
    "node:https",
    "node:net",
    "node:dgram",
    "node:dns",
    "node:dns/promises",
    "node:tls",
    "node:http2",
];

export interface ImportInfo {
    readonly name: string;
    readonly line: number;
}

export interface FileReport {
    readonly file: string;
    readonly imports?: readonly ImportInfo[];
}

export interface Summary {
    readonly files: readonly FileReport[];
}

export interface Violation {
    readonly file: string;
    readonly line: number;
    readonly message: string;
}

export async function loadSummary(summaryPath: string): Promise<Summary> {
    const raw = await readFile(summaryPath, "utf8");
    return JSON.parse(raw) as Summary;
}

export function isBannedNetworkImport(name: string): boolean {
    return BANNED_NETWORK_MODULES.some(
        (banned) => name === banned || name.startsWith(`${banned}/`),
    );
}

export function expectedTestPath(extensionFile: string): string {
    const rel = relative(".pi/extensions", extensionFile);
    const base = rel.replace(/\.ts$/, "");
    return join(".pi/tests", `${base}.test.ts`);
}

export function checkTestCoverage(
    summary: Summary,
    extensionFiles: readonly string[],
    allowList: readonly string[] = TEST_COVERAGE_ALLOW_LIST,
): Violation[] {
    const allFiles = new Set(summary.files.map((f) => f.file));
    const allowed = new Set(allowList);
    const violations: Violation[] = [];

    for (const extFile of extensionFiles) {
        if (allowed.has(extFile)) {
            continue;
        }
        const expectedTest = expectedTestPath(extFile);
        if (!allFiles.has(expectedTest)) {
            violations.push({
                file: extFile,
                line: 1,
                message: `missing test file ${expectedTest}`,
            });
        }
    }

    return violations;
}

export function checkBannedImports(
    extensionReports: readonly FileReport[],
): Violation[] {
    const violations: Violation[] = [];

    for (const report of extensionReports) {
        for (const imp of report.imports ?? []) {
            if (isBannedNetworkImport(imp.name)) {
                violations.push({
                    file: report.file,
                    line: imp.line,
                    message: `banned network import "${imp.name}"`,
                });
            }
        }
    }

    return violations;
}

export function printViolations(violations: Violation[]): void {
    for (const v of violations) {
        console.error(`${v.file}:${v.line}: ${v.message}`);
    }
}

export async function main(
    summaryPath: string = SUMMARY_PATH,
    allowList: readonly string[] = TEST_COVERAGE_ALLOW_LIST,
): Promise<number> {
    let summary: Summary;
    try {
        summary = await loadSummary(summaryPath);
    } catch (err) {
        console.error(
            `Failed to read AST summary at ${summaryPath}. Run "npm run ast:generate" first.`,
        );
        console.error(String(err));
        return 1;
    }

    const extensionReports = summary.files.filter((f) =>
        f.file.startsWith(".pi/extensions/") && f.file.endsWith(".ts"),
    );
    const extensionFiles = extensionReports.map((r) => r.file);

    const violations: Violation[] = [
        ...checkTestCoverage(summary, extensionFiles, allowList),
        ...checkBannedImports(extensionReports),
    ];

    if (violations.length > 0) {
        console.error(`AST policy check failed: ${violations.length} violation(s)`);
        printViolations(violations);
        return 1;
    }

    console.log("AST policy check passed.");
    return 0;
}

if (isMain) {
    const code = await main();
    process.exit(code);
}
