import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
    readRequirements,
    analyzeRequirements,
    formatReport,
    type Ambiguity,
    type AnalysisResult,
} from "../tools/design-analyzer.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

function wellFormedRequirements(): string {
    return [
        "# Goal",
        "",
        "Build the workflow.",
        "",
        "# Scope",
        "",
        "The scope.",
        "",
        "# Acceptance Criteria",
        "",
        "- One criterion.",
        "",
        "# Constraints",
        "",
        "Only Node.js built-ins.",
        "",
        "# Assumptions",
        "",
        "Requirements use Markdown headings.",
        "",
        "# Open Questions",
        "",
        "None.",
    ].join("\n");
}

describe("design-analyzer", () => {
    it("returns file content for an existing file and null for a missing file", () => {
        const dir = mkdtempSync(resolve(tmpdir(), "design-analyzer-"));
        const file = resolve(dir, "requirements.md");
        const content = "# Goal\n\nBuild a thing.\n";
        writeFileSync(file, content, "utf8");
        try {
            assert.equal(readRequirements(file), content);
            assert.equal(readRequirements(resolve(dir, "missing.md")), null);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("reports an empty or whitespace-only document as a blocker", () => {
        for (const input of ["", "   ", "\n\t\n"]) {
            const result = analyzeRequirements(input);
            assert.equal(result.ok, false);
            assert.ok(
                result.ambiguities.some(
                    (a: Ambiguity) =>
                        a.severity === "blocker" && /empty/i.test(a.category),
                ),
                `expected empty-document blocker for ${JSON.stringify(input)}`,
            );
        }
    });

    it("reports a missing goal heading as a blocker", () => {
        const result = analyzeRequirements("# Scope\n\nText.\n");
        assert.equal(result.ok, false);
        assert.ok(
            result.ambiguities.some(
                (a: Ambiguity) =>
                    a.severity === "blocker" && /goal/i.test(a.category),
            ),
        );
    });

    describe("missing supporting headings", () => {
        const headingMap: Record<string, string> = {
            scope: "# Scope\n\nThe scope.\n",
            "acceptance-criteria": "# Acceptance Criteria\n\n- One criterion.\n",
            constraints: "# Constraints\n\nOnly Node.js built-ins.\n",
            assumptions: "# Assumptions\n\nMarkdown headings.\n",
        };

        function docWithout(missing: string): string {
            let content = "# Goal\n\nBuild the workflow.\n\n# Open Questions\n\nNone.\n";
            for (const [key, text] of Object.entries(headingMap)) {
                if (key !== missing) {
                    content += "\n" + text;
                }
            }
            return content;
        }

        for (const key of Object.keys(headingMap)) {
            it(`reports a missing ${key.replace(/-/g, " ")} heading as a question`, () => {
                const result = analyzeRequirements(docWithout(key));
                assert.equal(result.ok, false);
                assert.ok(
                    result.ambiguities.some(
                        (a: Ambiguity) =>
                            a.severity === "question" && a.category.includes(key),
                    ),
                    `expected question for missing ${key}`,
                );
            });
        }
    });

    it("reports vague language as a question", () => {
        const result = analyzeRequirements(
            wellFormedRequirements() +
                "\n# Details\n\nUse fast tools, etc., maybe later.\n",
        );
        assert.equal(result.ok, false);
        assert.ok(
            result.ambiguities.some(
                (a: Ambiguity) =>
                    a.severity === "question" && /vague/i.test(a.category),
            ),
        );
    });

    it("reports undefined acronyms as questions", () => {
        const result = analyzeRequirements(
            wellFormedRequirements() +
                "\n# Details\n\nThe ABC component uses XYZ.\n",
        );
        assert.equal(result.ok, false);
        const acronymAmbiguities = result.ambiguities.filter(
            (a: Ambiguity) =>
                a.severity === "question" && /acronym/i.test(a.category),
        );
        assert.ok(acronymAmbiguities.length > 0);
        assert.ok(
            acronymAmbiguities.some((a: Ambiguity) => /ABC/.test(a.message)),
        );
    });

    it("reports each unresolved open question item as a question", () => {
        const result = analyzeRequirements(
            wellFormedRequirements().replace(
                "# Open Questions\n\nNone.",
                "# Open Questions\n\n- What storage backend is used?\n- How are errors logged?\n",
            ),
        );
        assert.equal(result.ok, false);
        const openQuestions = result.ambiguities.filter(
            (a: Ambiguity) =>
                a.severity === "question" && /open/i.test(a.category),
        );
        assert.equal(openQuestions.length, 2);
    });

    it("approves the real docs/requirements.md", (t) => {
        const requirementsPath = resolve(__dirname, "../../docs/requirements.md");
        const content = readRequirements(requirementsPath);
        if (!content) {
            // The deployed .pi harness (e.g. src/vscode-server/.pi) ships without a
            // sibling docs/ directory, so this repo-level check is skipped there.
            t.skip("docs/requirements.md not found next to this harness");
            return;
        }
        const result = analyzeRequirements(content);
        assert.equal(result.ok, true);
        assert.deepEqual(result.ambiguities, []);
    });

    it("formatReport indicates it is safe to proceed for ok results", () => {
        const report = formatReport({ ok: true, ambiguities: [] });
        assert.ok(/safe/i.test(report));
        assert.ok(/proceed/i.test(report));
    });

    it("formatReport lists blockers before questions and includes each category", () => {
        const result: AnalysisResult = {
            ok: false,
            ambiguities: [
                {
                    category: "missing-goal",
                    message: "No goal heading found.",
                    severity: "blocker",
                },
                {
                    category: "missing-scope",
                    message: "No scope heading found.",
                    severity: "question",
                },
                {
                    category: "vague-language",
                    message: "Vague word detected.",
                    severity: "question",
                },
            ],
        };
        const report = formatReport(result);
        const blockerIdx = report.indexOf("missing-goal");
        const firstQuestionIdx = report.indexOf("missing-scope");
        const secondQuestionIdx = report.indexOf("vague-language");
        assert.notEqual(blockerIdx, -1);
        assert.notEqual(firstQuestionIdx, -1);
        assert.notEqual(secondQuestionIdx, -1);
        assert.ok(blockerIdx < firstQuestionIdx);
        assert.ok(firstQuestionIdx < secondQuestionIdx);
        assert.ok(/1\./.test(report));
    });

    it("design.md prompt references requirements, SYSTEM_DESIGN.md, and clarifying questions", () => {
        const promptPath = resolve(__dirname, "../prompts/design.md");
        const content = readFileSync(promptPath, "utf8");
        assert.ok(content.includes("docs/requirements.md"));
        assert.ok(content.includes("SYSTEM_DESIGN.md"));
        assert.ok(content.includes("ask clarifying questions"));
        assert.ok(content.includes("before writing the design doc"));
    });

    it("work_plan.md prompt references SYSTEM_DESIGN.md and the first failing-tests task", () => {
        const promptPath = resolve(__dirname, "../prompts/work_plan.md");
        const content = readFileSync(promptPath, "utf8");
        assert.ok(content.includes("docs/SYSTEM_DESIGN.md"));
        assert.ok(
            content.includes(
                "first task must be to write failing tests",
            ),
        );
    });
});
