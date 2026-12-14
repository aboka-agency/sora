#!/usr/bin/env tsx
/**
 * Agent Test Tool
 *
 * A callable test procedure for agents. Discovers TypeScript test files,
 * runs them with Node's built-in test runner, and prints a structured JSON
 * summary suitable for automated consumption.
 *
 * Because this file is executed with tsx, test files may be written in
 * TypeScript without a separate compilation step.
 */

// Usage:
//   npm run test:agent
//   npm run test:agent -- "src/**/*.test.ts"
//   npx tsx .pi/tools/agent-test.ts path/to/test.ts

import { glob } from "node:fs/promises";
import path from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";

export const DEFAULT_PATTERNS = ["src/**/*.test.ts", "tests/**/*.test.ts"];

export interface TestFailure {
    file?: string;
    name: string;
    message: string;
}

export interface TestResult {
    ok: boolean;
    files: string[];
    total: number;
    passed: number;
    failed: number;
    skipped: number;
    failures: TestFailure[];
    durationMs: number;
}

export async function resolveFiles(patterns: string[]): Promise<string[]> {
    const files = new Set<string>();
    for (const pattern of patterns) {
        for await (const file of glob(pattern, { cwd: process.cwd() })) {
            files.add(path.resolve(process.cwd(), file));
        }
    }
    return [...files].sort();
}

export async function runAgentTests(patterns: string[] = DEFAULT_PATTERNS): Promise<TestResult> {
    const start = Date.now();
    const files = await resolveFiles(patterns);

    if (files.length === 0) {
        return {
            ok: true,
            files: [],
            total: 0,
            passed: 0,
            failed: 0,
            skipped: 0,
            failures: [],
            durationMs: 0,
        };
    }

    const stream = run({ files, timeout: 30000 });
    stream.compose(spec).pipe(process.stdout);

    let passed = 0;
    let failed = 0;
    let skipped = 0;
    const failures: TestFailure[] = [];

    for await (const event of stream) {
        if (!isTestEvent(event)) continue;

        if (event.type === "test:pass") {
            passed++;
        } else if (event.type === "test:fail") {
            failed++;
            failures.push({
                file: event.data.file,
                name: event.data.name,
                message: event.data.details?.error?.message ?? "Test failed",
            });
        } else if (event.type === "test:skip") {
            skipped++;
        }
    }

    const durationMs = Date.now() - start;

    return {
        ok: failed === 0,
        files,
        total: passed + failed + skipped,
        passed,
        failed,
        skipped,
        failures,
        durationMs,
    };
}

interface TestEvent {
    type: string;
    data: {
        file?: string;
        name: string;
        details?: { error?: { message?: string } };
    };
}

function isTestEvent(value: unknown): value is TestEvent {
    return (
        typeof value === "object" &&
        value !== null &&
        "type" in value &&
        typeof (value as { type: unknown }).type === "string" &&
        "data" in value &&
        typeof (value as { data: unknown }).data === "object" &&
        (value as { data: unknown }).data !== null &&
        "name" in ((value as { data: unknown }).data as object)
    );
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const patterns = args.length > 0 ? args : DEFAULT_PATTERNS;
    const result = await runAgentTests(patterns);

    console.log("\n--- AGENT TEST RESULT ---");
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.ok ? 0 : 1);
}

main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ ok: false, error: message }, null, 2));
    process.exit(1);
});
