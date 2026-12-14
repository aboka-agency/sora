#!/usr/bin/env tsx
// AST summary generator.
//
// Parses every .pi/ .ts file with @babel/parser, extracts top-level
// declarations, imports, and exports, then writes:
//   - docs/ast-analysis/summary.json
//   - docs/ast-analysis/README.md

import { parse } from "@babel/parser";
import {
    readdir,
    readFile,
    mkdir,
    writeFile,
} from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PROJECT_ROOT = join(__dirname, "../..");
const PI_DIR = ".pi";
const PI_ROOT = join(PROJECT_ROOT, PI_DIR);
const OUTPUT_DIR = join(PROJECT_ROOT, "docs/ast-analysis");
const isMain = import.meta.url === pathToFileURL(process.argv[1]).href;

export interface ImportInfo {
    readonly name: string;
    readonly line: number;
}

export interface ExportInfo {
    readonly kind: string;
    readonly name: string;
    readonly line: number;
}

export interface ItemInfo {
    readonly file: string;
    readonly kind: string;
    readonly name: string;
    readonly line: number;
    readonly exported: boolean;
}

export interface FileReport {
    readonly file: string;
    readonly topLevelItemCount: number;
    readonly exports: ExportInfo[];
    readonly imports: ImportInfo[];
    readonly items: ItemInfo[];
    readonly error?: string;
}

export interface SummaryStats {
    readonly fileCount: number;
    readonly tsFiles: number;
    readonly mdFiles: number;
    readonly otherFiles: number;
    readonly topLevelItemsCount: number;
    readonly errors: string[];
}

export interface Summary {
    readonly generatedAt: string;
    readonly projectRoot: string;
    readonly piDir: string;
    readonly outputDir: string;
    readonly summary: SummaryStats;
    readonly files: FileReport[];
}

export async function findFiles(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true, recursive: true });
    const files: string[] = [];
    for (const entry of entries) {
        if (entry.isFile()) {
            files.push(join(entry.parentPath ?? dir, entry.name));
        }
    }
    return files;
}

export type BabelNode = Record<string, unknown>;

export function lineOf(node: BabelNode): number {
    const loc = node.loc as Record<string, unknown> | undefined;
    const start = loc?.start as Record<string, number> | undefined;
    return start?.line ?? 0;
}

export function nameOfId(id: unknown): string | null {
    if (!id || typeof id !== "object") return null;
    const node = id as BabelNode;
    if (node.type === "Identifier" && typeof node.name === "string") {
        return node.name;
    }
    return null;
}

export function nameFromVariablePattern(pattern: unknown): string | null {
    if (!pattern || typeof pattern !== "object") return null;
    const node = pattern as BabelNode;
    if (node.type === "Identifier") {
        return typeof node.name === "string" ? node.name : null;
    }
    // ObjectPattern / ArrayPattern / AssignmentPattern — skip destructuring.
    return null;
}

export function declarationName(node: BabelNode): string {
    const idName = nameOfId(node.id);
    if (idName) return idName;

    if (node.declarations && Array.isArray(node.declarations)) {
        const first = node.declarations[0] as BabelNode | undefined;
        if (first) {
            return nameFromVariablePattern(first.id) ?? "";
        }
    }

    return "";
}

const DECLARATION_KINDS = new Set([
    "FunctionDeclaration",
    "ClassDeclaration",
    "TSInterfaceDeclaration",
    "TSTypeAliasDeclaration",
    "TSEnumDeclaration",
    "TSModuleDeclaration",
    "VariableDeclaration",
]);

export function isDeclarationKind(kind: string): boolean {
    return DECLARATION_KINDS.has(kind);
}

export function exportNameAndKind(node: BabelNode): { name: string; kind: string } {
    const kind = node.type as string;

    if (kind === "ExportAllDeclaration") {
        const source = node.source as BabelNode | undefined;
        return { name: source?.value as string ?? "", kind };
    }

    if (kind === "ExportDefaultDeclaration") {
        const decl = node.declaration as BabelNode | undefined;
        if (decl && isDeclarationKind(decl.type as string)) {
            const declName = declarationName(decl);
            return { name: declName || "default", kind: decl.type as string };
        }
        return { name: "default", kind };
    }

    if (kind === "ExportNamedDeclaration") {
        const decl = node.declaration as BabelNode | undefined;
        if (decl && isDeclarationKind(decl.type as string)) {
            return { name: declarationName(decl), kind: decl.type as string };
        }
        const specifiers = node.specifiers as BabelNode[] | undefined;
        if (specifiers && specifiers.length > 0) {
            const first = specifiers[0];
            const exported = first.exported as BabelNode | undefined;
            return { name: nameOfId(exported) ?? "", kind };
        }
        return { name: "", kind };
    }

    return { name: "", kind };
}

export function extractItems(relPath: string, body: BabelNode[]): ItemInfo[] {
    const items: ItemInfo[] = [];
    for (const node of body) {
        const kind = node.type as string;
        const line = lineOf(node);
        let name = "";
        let exported = false;

        if (kind === "ImportDeclaration") {
            const source = node.source as BabelNode | undefined;
            name = source?.value as string ?? "";
        } else if (kind === "ExportNamedDeclaration" || kind === "ExportDefaultDeclaration" || kind === "ExportAllDeclaration") {
            exported = true;
            ({ name } = exportNameAndKind(node));
        } else if (isDeclarationKind(kind)) {
            name = declarationName(node);
        }

        items.push({ file: relPath, kind, name, line, exported });
    }
    return items;
}

export async function analyzeFile(filePath: string, relPath: string): Promise<FileReport> {
    const content = await readFile(filePath, "utf8");
    const report: FileReport = {
        file: relPath,
        topLevelItemCount: 0,
        exports: [],
        imports: [],
        items: [],
    };

    try {
        const ast = parse(content, {
            sourceType: "module",
            plugins: ["typescript"],
            errorRecovery: true,
            attachComment: false,
        });

        const program = ast.program as unknown as BabelNode;
        const body = (program.body as BabelNode[]) ?? [];

        const items = extractItems(relPath, body);
        const mutableReport = report as unknown as Record<string, unknown>;
        mutableReport.topLevelItemCount = body.length;
        mutableReport.items = items;

        const exports: ExportInfo[] = [];
        const imports: ImportInfo[] = [];
        for (const item of items) {
            if (item.kind === "ImportDeclaration") {
                imports.push({ name: item.name, line: item.line });
            }
            if (item.exported && item.name) {
                exports.push({ kind: item.kind, name: item.name, line: item.line });
            }
        }
        mutableReport.exports = exports;
        mutableReport.imports = imports;
    } catch (err) {
        (report as unknown as Record<string, unknown>).error = String(err);
    }

    return report;
}

export function renderReadme(summary: Summary): string {
    const lines: string[] = [
        `# .pi AST Analysis Summary`,
        "",
        `Generated: ${summary.generatedAt}`,
        "",
        `## Overview`,
        "",
        `- Total files scanned: ${summary.summary.fileCount}`,
        `- TypeScript files: ${summary.summary.tsFiles}`,
        `- Markdown files: ${summary.summary.mdFiles}`,
        `- Other files: ${summary.summary.otherFiles}`,
        `- Total top-level items: ${summary.summary.topLevelItemsCount}`,
        `- Errors: ${summary.summary.errors.length}`,
        "",
        `## Files by Module`,
        "",
    ];

    for (const report of summary.files) {
        lines.push(`- **${report.file}**: ${report.topLevelItemCount} top-level item(s)`);
    }

    lines.push("", `## Exported Symbols`, "");
    for (const report of summary.files) {
        for (const exp of report.exports) {
            lines.push(`- \`${exp.name}\` (${exp.kind}) in ${report.file}:${exp.line}`);
        }
    }

    lines.push("", `## Errors`, "");
    if (summary.summary.errors.length === 0) {
        lines.push("_No errors._");
    } else {
        for (const err of summary.summary.errors) {
            lines.push(`- ${err}`);
        }
    }

    lines.push("");
    return lines.join("\n");
}

export async function main(
    piRoot: string = PI_ROOT,
    outputDir: string = OUTPUT_DIR,
): Promise<void> {
    await mkdir(outputDir, { recursive: true });

    const projectRoot = dirname(piRoot);
    const allFiles = await findFiles(piRoot);
    let tsFiles = 0;
    let mdFiles = 0;
    let otherFiles = 0;
    const errors: string[] = [];
    const reports: FileReport[] = [];

    for (const absPath of allFiles.sort()) {
        const relPath = relative(projectRoot, absPath);
        const ext = extname(relPath);
        if (ext === ".ts") {
            tsFiles++;
            const report = await analyzeFile(absPath, relPath);
            if (report.error) {
                errors.push(`${relPath}: ${report.error}`);
            }
            reports.push(report);
        } else if (ext === ".md") {
            mdFiles++;
        } else {
            otherFiles++;
        }
    }

    const topLevelItemsCount = reports.reduce((sum, r) => sum + r.topLevelItemCount, 0);

    const summary: Summary = {
        generatedAt: new Date().toISOString(),
        projectRoot: projectRoot,
        piDir: PI_DIR,
        outputDir,
        summary: {
            fileCount: allFiles.length,
            tsFiles,
            mdFiles,
            otherFiles,
            topLevelItemsCount,
            errors,
        },
        files: reports,
    };

    await writeFile(join(outputDir, "summary.json"), JSON.stringify(summary, null, 4) + "\n");
    await writeFile(join(outputDir, "README.md"), renderReadme(summary));

    console.log(`AST summary generated: ${reports.length} TypeScript file(s) scanned.`);
    if (errors.length > 0) {
        console.warn(`Warnings: ${errors.length} file(s) had parse errors.`);
    }
}

if (isMain) {
    await main();
}
