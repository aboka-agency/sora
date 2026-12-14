import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parse } from "@babel/parser";
import {
    lineOf,
    nameOfId,
    nameFromVariablePattern,
    declarationName,
    isDeclarationKind,
    exportNameAndKind,
    extractItems,
    analyzeFile,
    renderReadme,
    main,
    type Summary,
    type BabelNode,
} from "../tools/ast-generator.ts";

function makeNode(type: string, extra: Record<string, unknown> = {}): BabelNode {
    return { type, ...extra };
}

function parseSource(source: string): BabelNode[] {
    const ast = parse(source, {
        sourceType: "module",
        plugins: ["typescript"],
        errorRecovery: true,
    });
    return (ast.program.body as unknown as BabelNode[]) ?? [];
}

async function makeTempDir(): Promise<string> {
    return mkdtemp(join(tmpdir(), "ast-gen-"));
}

describe("lineOf", () => {
    it("returns the start line when available", () => {
        const node = makeNode("Identifier", { loc: { start: { line: 42 } } });
        assert.equal(lineOf(node), 42);
    });

    it("returns 0 when location is missing", () => {
        assert.equal(lineOf(makeNode("Identifier")), 0);
    });
});

describe("nameOfId", () => {
    it("extracts an Identifier name", () => {
        assert.equal(nameOfId({ type: "Identifier", name: "foo" }), "foo");
    });

    it("returns null for non-identifiers", () => {
        assert.equal(nameOfId({ type: "ObjectPattern" }), null);
        assert.equal(nameOfId(null), null);
    });
});

describe("nameFromVariablePattern", () => {
    it("extracts a simple identifier", () => {
        assert.equal(nameFromVariablePattern({ type: "Identifier", name: "x" }), "x");
    });

    it("returns null for destructuring patterns", () => {
        assert.equal(nameFromVariablePattern({ type: "ObjectPattern" }), null);
        assert.equal(nameFromVariablePattern({ type: "ArrayPattern" }), null);
    });
});

describe("declarationName", () => {
    it("extracts a named function declaration", () => {
        const node = makeNode("FunctionDeclaration", { id: { type: "Identifier", name: "greet" } });
        assert.equal(declarationName(node), "greet");
    });

    it("extracts a class declaration name", () => {
        const node = makeNode("ClassDeclaration", { id: { type: "Identifier", name: "Widget" } });
        assert.equal(declarationName(node), "Widget");
    });

    it("extracts a single variable declarator", () => {
        const node = makeNode("VariableDeclaration", {
            declarations: [
                { id: { type: "Identifier", name: "count" } },
            ],
        });
        assert.equal(declarationName(node), "count");
    });

    it("returns empty string for destructuring variable declarations", () => {
        const node = makeNode("VariableDeclaration", {
            declarations: [
                { id: { type: "ObjectPattern" } },
            ],
        });
        assert.equal(declarationName(node), "");
    });
});

describe("isDeclarationKind", () => {
    it("recognizes declaration syntax kinds", () => {
        assert.equal(isDeclarationKind("FunctionDeclaration"), true);
        assert.equal(isDeclarationKind("TSInterfaceDeclaration"), true);
        assert.equal(isDeclarationKind("ImportDeclaration"), false);
    });
});

describe("exportNameAndKind", () => {
    it("handles export-all declarations", () => {
        const node = makeNode("ExportAllDeclaration", { source: { value: "./helpers" } });
        const { name, kind } = exportNameAndKind(node);
        assert.equal(name, "./helpers");
        assert.equal(kind, "ExportAllDeclaration");
    });

    it("handles default export of a named declaration", () => {
        const [node] = parseSource("export default function foo() {}");
        const { name, kind } = exportNameAndKind(node);
        assert.equal(name, "foo");
        assert.equal(kind, "FunctionDeclaration");
    });

    it("handles anonymous default export", () => {
        const [node] = parseSource("export default 42;");
        const { name, kind } = exportNameAndKind(node);
        assert.equal(name, "default");
        assert.equal(kind, "ExportDefaultDeclaration");
    });

    it("handles named export of a declaration", () => {
        const [node] = parseSource("export function bar() {}");
        const { name, kind } = exportNameAndKind(node);
        assert.equal(name, "bar");
        assert.equal(kind, "FunctionDeclaration");
    });

    it("handles named export specifiers", () => {
        const [node] = parseSource("export { baz }");
        const { name, kind } = exportNameAndKind(node);
        assert.equal(name, "baz");
        assert.equal(kind, "ExportNamedDeclaration");
    });

    it("returns empty name for unrelated nodes", () => {
        const { name, kind } = exportNameAndKind(makeNode("ImportDeclaration"));
        assert.equal(name, "");
        assert.equal(kind, "ImportDeclaration");
    });
});

describe("extractItems", () => {
    it("extracts imports, exports, and declarations", () => {
        const body = parseSource(`
            import { readFile } from "node:fs/promises";
            export const count = 0;
            function helper() {}
            export interface Config {}
        `);
        const items = extractItems("sample.ts", body);
        const imports = items.filter((i) => i.kind === "ImportDeclaration");
        const exports = items.filter((i) => i.exported);
        const decls = items.filter((i) => i.kind === "FunctionDeclaration");

        assert.equal(imports.length, 1);
        assert.equal(imports[0].name, "node:fs/promises");
        assert.equal(exports.length, 2);
        assert.ok(exports.some((e) => e.name === "count"));
        assert.ok(exports.some((e) => e.name === "Config"));
        assert.equal(decls.length, 1);
        assert.equal(decls[0].name, "helper");
    });
});

describe("analyzeFile", () => {
    let tmpDir: string;

    before(async () => {
        tmpDir = await makeTempDir();
    });

    after(async () => {
        await rm(tmpDir, { recursive: true, force: true });
    });

    it("parses a valid TypeScript file", async () => {
        const file = join(tmpDir, "valid.ts");
        await writeFile(file, "export const x = 1;\nimport fs from \"node:fs\";\n");
        const report = await analyzeFile(file, "valid.ts");
        assert.equal(report.error, undefined);
        assert.equal(report.topLevelItemCount, 2);
        assert.equal(report.imports.length, 1);
        assert.equal(report.imports[0].name, "node:fs");
        assert.equal(report.exports.length, 1);
        assert.equal(report.exports[0].name, "x");
    });

    it("records a parse error without throwing", async () => {
        const file = join(tmpDir, "broken.ts");
        await writeFile(file, "export const x = };");
        const report = await analyzeFile(file, "broken.ts");
        assert.ok(report.error);
        assert.match(report.error, /Unexpected token/);
    });
});

describe("renderReadme", () => {
    it("includes overview counts and exported symbols", () => {
        const summary: Summary = {
            generatedAt: "2026-01-01T00:00:00.000Z",
            projectRoot: "/project",
            piDir: ".pi",
            outputDir: "/project/docs/ast-analysis",
            summary: {
                fileCount: 5,
                tsFiles: 2,
                mdFiles: 1,
                otherFiles: 2,
                topLevelItemsCount: 7,
                errors: [],
            },
            files: [
                {
                    file: ".pi/extensions/sample.ts",
                    topLevelItemCount: 2,
                    exports: [{ kind: "FunctionDeclaration", name: "sample", line: 1 }],
                    imports: [{ name: "node:fs", line: 1 }],
                    items: [],
                },
            ],
        };
        const readme = renderReadme(summary);
        assert.match(readme, /Generated: 2026-01-01/);
        assert.match(readme, /TypeScript files: 2/);
        assert.match(readme, /sample.ts/);
        assert.match(readme, /sample.*FunctionDeclaration/);
        assert.match(readme, /No errors/);
    });

    it("lists errors when present", () => {
        const summary: Summary = {
            generatedAt: "2026-01-01T00:00:00.000Z",
            projectRoot: "/project",
            piDir: ".pi",
            outputDir: "/project/docs/ast-analysis",
            summary: {
                fileCount: 1,
                tsFiles: 1,
                mdFiles: 0,
                otherFiles: 0,
                topLevelItemsCount: 0,
                errors: ["broken.ts: oops"],
            },
            files: [],
        };
        const readme = renderReadme(summary);
        assert.match(readme, /broken.ts: oops/);
    });
});

describe("main", () => {
    let tmpDir: string;
    let piRoot: string;
    let outputDir: string;

    before(async () => {
        tmpDir = await makeTempDir();
        piRoot = join(tmpDir, ".pi");
        outputDir = join(tmpDir, "docs", "ast-analysis");
        await mkdir(join(piRoot, "extensions"), { recursive: true });
        await mkdir(join(piRoot, "tests"), { recursive: true });
        await mkdir(join(piRoot, "lib"), { recursive: true });
    });

    after(async () => {
        await rm(tmpDir, { recursive: true, force: true });
    });

    it("generates summary.json and README.md from a .pi tree", async () => {
        await writeFile(
            join(piRoot, "extensions", "good.ts"),
            'import { log } from "node:console";\nexport function doGood(): void { log("ok"); }\n',
        );
        await writeFile(
            join(piRoot, "tests", "good.test.ts"),
            'import { test } from "node:test";\n',
        );
        await writeFile(
            join(piRoot, "lib", "helper.ts"),
            "export const HELP = true;\n",
        );
        await writeFile(join(piRoot, "README.md"), "# readme\n");
        await writeFile(join(piRoot, "notes.txt"), "notes\n");

        await main(piRoot, outputDir);

        const summaryRaw = await readFile(join(outputDir, "summary.json"), "utf8");
        const summary = JSON.parse(summaryRaw) as Summary;

        assert.equal(summary.summary.tsFiles, 3);
        assert.equal(summary.summary.mdFiles, 1);
        assert.equal(summary.summary.otherFiles, 1);
        assert.equal(summary.files.length, 3);

        const good = summary.files.find((f) => f.file === ".pi/extensions/good.ts");
        assert.ok(good);
        assert.equal(good.exports[0].name, "doGood");
        assert.equal(good.imports[0].name, "node:console");

        const readme = await readFile(join(outputDir, "README.md"), "utf8");
        assert.match(readme, /good.ts/);
        assert.match(readme, /doGood/);
    });

    it("records parse errors in the summary without crashing", async () => {
        await writeFile(join(piRoot, "broken.ts"), "export const x = };");
        await main(piRoot, outputDir);

        const summaryRaw = await readFile(join(outputDir, "summary.json"), "utf8");
        const summary = JSON.parse(summaryRaw) as Summary;

        const broken = summary.files.find((f) => f.file === ".pi/broken.ts");
        assert.ok(broken);
        assert.ok(broken.error);
        assert.match(broken.error, /Unexpected token/);
        assert.ok(summary.summary.errors.length > 0);
    });
});
