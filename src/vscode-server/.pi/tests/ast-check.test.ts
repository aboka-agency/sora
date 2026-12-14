import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
    main,
    loadSummary,
    isBannedNetworkImport,
    expectedTestPath,
    checkTestCoverage,
    checkBannedImports,
    BANNED_NETWORK_MODULES,
    type Summary,
} from "../tools/ast-check.ts";

async function makeTempDir(): Promise<string> {
    return mkdtemp(join(tmpdir(), "ast-check-"));
}

function buildSummary(files: Summary["files"]): Summary {
    return {
        files,
    } as Summary;
}

async function captureOutput<T>(fn: () => Promise<T>): Promise<{ result: T; stdout: string; stderr: string }> {
    const originalLog = console.log;
    const originalError = console.error;
    const logs: string[] = [];
    const errors: string[] = [];
    console.log = (...args: unknown[]) => logs.push(args.map(String).join(" "));
    console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
    try {
        const result = await fn();
        return { result, stdout: logs.join("\n"), stderr: errors.join("\n") };
    } finally {
        console.log = originalLog;
        console.error = originalError;
    }
}

describe("isBannedNetworkImport", () => {
    it("matches exact banned modules", () => {
        for (const mod of BANNED_NETWORK_MODULES) {
            assert.equal(isBannedNetworkImport(mod), true, `expected ${mod} to be banned`);
        }
    });

    it("matches subpath imports of a banned module", () => {
        assert.equal(isBannedNetworkImport("node:dns/promises"), true);
        assert.equal(isBannedNetworkImport("node:http2/constants"), true);
    });

    it("does not match unrelated modules", () => {
        assert.equal(isBannedNetworkImport("node:fs"), false);
        assert.equal(isBannedNetworkImport("node:path"), false);
        assert.equal(isBannedNetworkImport("@babel/parser"), false);
    });
});

describe("expectedTestPath", () => {
    it("maps extension files to the tests directory", () => {
        assert.equal(
            expectedTestPath(".pi/extensions/done.ts"),
            ".pi/tests/done.test.ts",
        );
    });

    it("handles nested extension paths", () => {
        assert.equal(
            expectedTestPath(".pi/extensions/task-orchestrator/index.ts"),
            ".pi/tests/task-orchestrator/index.test.ts",
        );
    });
});

describe("checkTestCoverage", () => {
    it("returns no violations when every extension has a test", () => {
        const summary = buildSummary([
            { file: ".pi/extensions/done.ts" },
            { file: ".pi/tests/done.test.ts" },
        ]);
        const violations = checkTestCoverage(summary, [".pi/extensions/done.ts"]);
        assert.deepEqual(violations, []);
    });

    it("reports a missing test file", () => {
        const summary = buildSummary([{ file: ".pi/extensions/missing.ts" }]);
        const violations = checkTestCoverage(summary, [".pi/extensions/missing.ts"]);
        assert.equal(violations.length, 1);
        assert.equal(violations[0].file, ".pi/extensions/missing.ts");
        assert.match(violations[0].message, /missing test file/);
    });

    it("respects the allow-list", () => {
        const summary = buildSummary([]);
        const allowedFile = ".pi/extensions/allowed.ts";
        const violations = checkTestCoverage(summary, [allowedFile], [allowedFile]);
        assert.deepEqual(violations, []);
    });
});

describe("checkBannedImports", () => {
    it("returns no violations for safe imports", () => {
        const reports = [
            { file: ".pi/extensions/done.ts", imports: [{ name: "node:fs", line: 1 }] },
        ];
        const violations = checkBannedImports(reports);
        assert.deepEqual(violations, []);
    });

    it("flags banned network imports in extensions", () => {
        const reports = [
            { file: ".pi/extensions/bad.ts", imports: [{ name: "node:http", line: 5 }] },
        ];
        const violations = checkBannedImports(reports);
        assert.equal(violations.length, 1);
        assert.equal(violations[0].file, ".pi/extensions/bad.ts");
        assert.equal(violations[0].line, 5);
        assert.match(violations[0].message, /banned network import/);
    });
});

describe("loadSummary", () => {
    let tmpDir: string;

    before(async () => {
        tmpDir = await makeTempDir();
    });

    after(async () => {
        await rm(tmpDir, { recursive: true, force: true });
    });

    it("reads and parses a summary JSON file", async () => {
        const path = join(tmpDir, "summary.json");
        const summary: Summary = { files: [{ file: ".pi/extensions/done.ts" }] };
        await writeFile(path, JSON.stringify(summary));
        const loaded = await loadSummary(path);
        assert.deepEqual(loaded.files, summary.files);
    });
});

describe("main", () => {
    let tmpDir: string;

    before(async () => {
        tmpDir = await makeTempDir();
    });

    after(async () => {
        await rm(tmpDir, { recursive: true, force: true });
    });

    async function writeSummary(summary: Summary): Promise<string> {
        const path = join(tmpDir, "summary.json");
        await writeFile(path, JSON.stringify(summary));
        return path;
    }

    it("passes when policies are satisfied", async () => {
        const summary = buildSummary([
            { file: ".pi/extensions/done.ts", imports: [{ name: "node:fs", line: 1 }] },
            { file: ".pi/tests/done.test.ts" },
        ]);
        const path = await writeSummary(summary);
        const { result, stdout } = await captureOutput(() => main(path));
        assert.equal(result, 0);
        assert.match(stdout, /AST policy check passed/);
    });

    it("fails when an extension is missing its test", async () => {
        const summary = buildSummary([
            { file: ".pi/extensions/uncovered.ts", imports: [] },
        ]);
        const path = await writeSummary(summary);
        const { result, stderr } = await captureOutput(() => main(path));
        assert.equal(result, 1);
        assert.match(stderr, /missing test file/);
    });

    it("fails when an extension imports a banned module", async () => {
        const summary = buildSummary([
            {
                file: ".pi/extensions/network-happy.ts",
                imports: [{ name: "node:https", line: 3 }],
            },
            { file: ".pi/tests/network-happy.test.ts" },
        ]);
        const path = await writeSummary(summary);
        const { result, stderr } = await captureOutput(() => main(path));
        assert.equal(result, 1);
        assert.match(stderr, /banned network import "node:https"/);
    });

    it("fails when the summary file is missing", async () => {
        const path = join(tmpDir, "does-not-exist.json");
        const { result, stderr } = await captureOutput(() => main(path));
        assert.equal(result, 1);
        assert.match(stderr, /Failed to read AST summary/);
    });

    it("allows allow-listed extensions to skip tests", async () => {
        const allowedFile = ".pi/extensions/allowed.ts";
        const summary = buildSummary([{ file: allowedFile, imports: [] }]);
        const path = await writeSummary(summary);
        const { result, stdout } = await captureOutput(() => main(path, [allowedFile]));
        assert.equal(result, 0);
        assert.match(stdout, /AST policy check passed/);
    });
});
