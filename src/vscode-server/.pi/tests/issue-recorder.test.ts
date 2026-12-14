import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { AgentStateStorage } from "../extensions/agent-state.ts";
import issueRecorderExtension, {
    decideAutoRecord,
    eventRelatesToActiveFiles,
    executeRecordIssue,
    handleToolResultAutoRecord,
    isTrivialError,
    isTransientBashFailure,
    issueStatusFromUnknown,
    recordIssue,
    type AutoRecordState,
    type AutoRecordToolResultContext,
    type ToolResultEvent,
} from "../extensions/issue-recorder.ts";

function makeTempBase(): string {
    return mkdtempSync(join(tmpdir(), "issue-recorder-test-"));
}

function setActiveFiles(cwd: string, files: string[]): void {
    const storage = new AgentStateStorage(cwd);
    try {
        storage.update(cwd, { activeFiles: files }, "run-test", "run-test");
    } finally {
        storage.close();
    }
}

describe("issueStatusFromUnknown", () => {
    it("accepts all valid statuses", () => {
        assert.strictEqual(issueStatusFromUnknown("OPEN"), "OPEN");
        assert.strictEqual(issueStatusFromUnknown("RESOLVED"), "RESOLVED");
        assert.strictEqual(issueStatusFromUnknown("IGNORED"), "IGNORED");
        assert.strictEqual(issueStatusFromUnknown("NEED ENGINEER"), "NEED ENGINEER");
    });

    it("rejects unknown statuses", () => {
        assert.strictEqual(issueStatusFromUnknown("BOGUS"), undefined);
        assert.strictEqual(issueStatusFromUnknown(""), undefined);
        assert.strictEqual(issueStatusFromUnknown(undefined), undefined);
    });
});

describe("recordIssue", () => {
    it("writes NEED ENGINEER status", () => {
        const baseDir = makeTempBase();
        try {
            const { record, filePath } = recordIssue(
                {
                    title: "Need human review",
                    whatWentWrong: "Subagent cannot solve this automatically.",
                    status: "NEED ENGINEER",
                },
                { baseDir },
            );

            assert.strictEqual(record.status, "NEED ENGINEER");
            assert.ok(filePath.startsWith(baseDir));
            const content = readFileSync(filePath, "utf8");
            assert.match(content, /status: NEED ENGINEER/);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("defaults status to OPEN when omitted", () => {
        const baseDir = makeTempBase();
        try {
            const { record } = recordIssue(
                { title: "Default status", whatWentWrong: "No status provided." },
                { baseDir },
            );
            assert.strictEqual(record.status, "OPEN");
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });
});

describe("decideAutoRecord", () => {
    it("extracts error details when solving an issue", () => {
        const baseDir = makeTempBase();
        const env: NodeJS.ProcessEnv = {
            PI_WORKTYPE: "issue",
            PI_ISSUE_PATH: join(baseDir, "issues", "I-001.md"),
        };

        const event = {
            toolName: "bash",
            isError: true,
            content: [{ type: "text", text: "command not found" }],
            details: { exitCode: 127 },
            input: { command: "missing-cmd" },
        };

        try {
            const result = decideAutoRecord(event, { cwd: baseDir }, env);

            assert.notStrictEqual(result, undefined);
            assert.strictEqual(result!.title, "bash tool error");
            assert.strictEqual(result!.errorMessage, "command not found");
            assert.ok(result!.whatWentWrong.includes("bash"));
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });
});

function makeEvent(toolName: string, isError: boolean, text: string): ToolResultEvent {
    return { toolName, isError, content: [{ type: "text", text }] };
}

function makeCtx(cwd: string): AutoRecordToolResultContext {
    return { cwd, ui: { notify: () => {} } };
}

function makeState(): AutoRecordState {
    return { autoRecordCount: 0, recordedSignatures: new Set() };
}

describe("handleToolResultAutoRecord", () => {
    it("appends a tool error to the current issue file in issue mode", () => {
        const baseDir = makeTempBase();
        const issuesDir = join(baseDir, "issues");
        mkdirSync(issuesDir, { recursive: true });

        const issuePath = join(issuesDir, "I-001.md");
        writeFileSync(issuePath, "# Existing Issue\n\n## What Went Wrong\nBroken.\n", "utf8");

        const activeFile = join(baseDir, "src", "widget.ts");
        setActiveFiles(baseDir, [activeFile]);

        const env: NodeJS.ProcessEnv = {
            PI_WORKTYPE: "issue",
            PI_ISSUE_PATH: issuePath,
        };

        try {
            const result = handleToolResultAutoRecord(
                {
                    toolName: "read",
                    isError: true,
                    content: [{ type: "text", text: "file not found" }],
                    input: { path: activeFile },
                },
                makeCtx(baseDir),
                env,
                makeState(),
                { baseDir },
            );

            assert.strictEqual(result.action, "appended");
            assert.strictEqual(result.issuePath, issuePath);

            const content = readFileSync(issuePath, "utf8");
            assert.match(content, /## Related Findings/);
            assert.match(content, /### read tool error/);
            assert.match(content, /\*\*Error:\*\* file not found/);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("appends multiple findings below the last entry without duplicate headers", () => {
        const baseDir = makeTempBase();
        const issuesDir = join(baseDir, "issues");
        mkdirSync(issuesDir, { recursive: true });

        const issuePath = join(issuesDir, "I-002.md");
        writeFileSync(
            issuePath,
            "# Issue\n\n## Related Findings\n\n### First\n\nFirst problem.\n\n",
            "utf8",
        );

        const activeFile1 = join(baseDir, "src", "a.ts");
        const activeFile2 = join(baseDir, "src", "b.ts");
        setActiveFiles(baseDir, [activeFile1, activeFile2]);

        const env: NodeJS.ProcessEnv = {
            PI_WORKTYPE: "issue",
            PI_ISSUE_PATH: issuePath,
        };
        const state = makeState();

        try {
            handleToolResultAutoRecord(
                {
                    toolName: "read",
                    isError: true,
                    content: [{ type: "text", text: "err1" }],
                    input: { path: activeFile1 },
                },
                makeCtx(baseDir), env, state, { baseDir },
            );
            handleToolResultAutoRecord(
                {
                    toolName: "write",
                    isError: true,
                    content: [{ type: "text", text: "err2" }],
                    input: { path: activeFile2 },
                },
                makeCtx(baseDir), env, state, { baseDir },
            );

            const content = readFileSync(issuePath, "utf8");
            const headerCount = content.split("## Related Findings").length - 1;
            assert.strictEqual(headerCount, 1);

            const firstIndex = content.indexOf("### read tool error");
            const secondIndex = content.indexOf("### write tool error");
            assert.ok(firstIndex !== -1);
            assert.ok(secondIndex !== -1);
            assert.ok(secondIndex > firstIndex);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("skips automatic capture in issue mode without PI_ISSUE_PATH", () => {
        const baseDir = makeTempBase();
        const env: NodeJS.ProcessEnv = { PI_WORKTYPE: "issue" };

        try {
            const result = handleToolResultAutoRecord(
                makeEvent("read", true, "oops"),
                makeCtx(baseDir),
                env,
                makeState(),
                { baseDir },
            );

            assert.strictEqual(result.action, "skipped");
            assert.strictEqual(existsSync(join(baseDir, "issues")), false);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("creates a new issue file outside issue mode", () => {
        const baseDir = makeTempBase();
        const activeFile = join(baseDir, "src", "widget.ts");
        setActiveFiles(baseDir, [activeFile]);

        const env: NodeJS.ProcessEnv = {};

        try {
            const result = handleToolResultAutoRecord(
                {
                    toolName: "read",
                    isError: true,
                    content: [{ type: "text", text: "boom" }],
                    input: { path: activeFile },
                },
                makeCtx(baseDir),
                env,
                makeState(),
                { baseDir },
            );

            assert.strictEqual(result.action, "created");
            assert.ok(result.filePath!.startsWith(join(baseDir, "issues")));

            const content = readFileSync(result.filePath!, "utf8");
            assert.match(content, /read tool error/);
            assert.match(content, /boom/);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });
});

describe("eventRelatesToActiveFiles", () => {
    const cwd = "/workspaces/Sora";

    it("returns true when a read/edit/write error targets an active file", () => {
        const active = [join(cwd, "src", "widget.ts")];
        const event: ToolResultEvent = {
            toolName: "edit",
            isError: true,
            content: [{ type: "text", text: "boom" }],
            input: { path: "src/widget.ts" },
        };
        assert.strictEqual(eventRelatesToActiveFiles(event, active, cwd), true);
    });

    it("returns true when a bash failure mentions an active file", () => {
        const active = [join(cwd, "src", "widget.ts")];
        const event: ToolResultEvent = {
            toolName: "bash",
            isError: false,
            content: [{ type: "text", text: "error in src/widget.ts" }],
            details: { exitCode: 1 },
            input: { command: "npm test" },
        };
        assert.strictEqual(eventRelatesToActiveFiles(event, active, cwd), true);
    });

    it("returns false when the active file list is empty", () => {
        const event = makeEvent("read", true, "boom");
        assert.strictEqual(eventRelatesToActiveFiles(event, [], cwd), false);
    });

    it("returns false when the error targets an unrelated file", () => {
        const active = [join(cwd, "src", "widget.ts")];
        const event: ToolResultEvent = {
            toolName: "read",
            isError: true,
            content: [{ type: "text", text: "not found" }],
            input: { path: "src/other.ts" },
        };
        assert.strictEqual(eventRelatesToActiveFiles(event, active, cwd), false);
    });

    it("returns false when a bash failure does not reference any active file", () => {
        const active = [join(cwd, "src", "widget.ts")];
        const event: ToolResultEvent = {
            toolName: "bash",
            isError: false,
            content: [{ type: "text", text: "command not found" }],
            details: { exitCode: 127 },
            input: { command: "missing-cmd" },
        };
        assert.strictEqual(eventRelatesToActiveFiles(event, active, cwd), false);
    });
});

describe("handleToolResultAutoRecord active-file filter", () => {
    it("skips auto-recording when the error is unrelated to active files", () => {
        const baseDir = makeTempBase();
        const activeFile = join(baseDir, "src", "widget.ts");
        setActiveFiles(baseDir, [activeFile]);

        try {
            const result = handleToolResultAutoRecord(
                {
                    toolName: "read",
                    isError: true,
                    content: [{ type: "text", text: "not found" }],
                    input: { path: join(baseDir, "src", "other.ts") },
                },
                makeCtx(baseDir),
                {},
                makeState(),
                { baseDir },
            );

            assert.strictEqual(result.action, "skipped");
            assert.strictEqual(existsSync(join(baseDir, "issues")), false);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("records a bash failure that references an active file", () => {
        const baseDir = makeTempBase();
        const activeFile = join(baseDir, "src", "widget.ts");
        setActiveFiles(baseDir, [activeFile]);

        try {
            const result = handleToolResultAutoRecord(
                {
                    toolName: "bash",
                    isError: false,
                    content: [{ type: "text", text: `Error in ${activeFile}` }],
                    details: { exitCode: 1 },
                    input: { command: "npm run typecheck" },
                },
                makeCtx(baseDir),
                {},
                makeState(),
                { baseDir },
            );

            assert.strictEqual(result.action, "created");
            const content = readFileSync(result.filePath!, "utf8");
            assert.match(content, /bash command failed/);
            assert.match(content, /activeFiles:/);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });
});

describe("executeRecordIssue", { concurrency: false }, () => {
    it("blocks new issue creation when PI_WORKTYPE is issue and leaves issues/ empty", async () => {
        const baseDir = makeTempBase();
        const prevWorktype = process.env.PI_WORKTYPE;
        const prevIssuePath = process.env.PI_ISSUE_PATH;
        process.env.PI_WORKTYPE = "issue";
        delete process.env.PI_ISSUE_PATH;
        try {
            const result = await executeRecordIssue(
                { title: "Found another bug", whatWentWrong: "Subagent found a problem while solving an issue." },
                { baseDir },
            );

            assert.strictEqual((result.details as { blocked?: boolean }).blocked, true);
            const issueCount = existsSync(join(baseDir, "issues"))
                ? readdirSync(join(baseDir, "issues")).length
                : 0;
            assert.strictEqual(issueCount, 0);
        } finally {
            if (prevWorktype === undefined) {
                delete process.env.PI_WORKTYPE;
            } else {
                process.env.PI_WORKTYPE = prevWorktype;
            }
            if (prevIssuePath === undefined) {
                delete process.env.PI_ISSUE_PATH;
            } else {
                process.env.PI_ISSUE_PATH = prevIssuePath;
            }
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("creates an issue when PI_WORKTYPE is not issue", async () => {
        const baseDir = makeTempBase();
        const prev = process.env.PI_WORKTYPE;
        delete process.env.PI_WORKTYPE;
        try {
            const result = await executeRecordIssue(
                { title: "Normal bug", whatWentWrong: "A problem was found outside issue mode." },
                { baseDir },
            );

            assert.strictEqual((result.details as { blocked?: boolean }).blocked, undefined);
            const files = readdirSync(join(baseDir, "issues"));
            assert.strictEqual(files.length, 1);
            const content = readFileSync(join(baseDir, "issues", files[0]!), "utf8");
            assert.match(content, /Normal bug/);
        } finally {
            if (prev !== undefined) process.env.PI_WORKTYPE = prev;
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("appends a related finding when PI_WORKTYPE is issue and PI_ISSUE_PATH is set", async () => {
        const baseDir = makeTempBase();
        const issuesDir = join(baseDir, "issues");
        mkdirSync(issuesDir, { recursive: true });
        const issuePath = join(issuesDir, "I-007.md");
        writeFileSync(issuePath, "# Existing Issue\n\n## What Went Wrong\nBroken.\n", "utf8");

        const prevWorktype = process.env.PI_WORKTYPE;
        const prevIssuePath = process.env.PI_ISSUE_PATH;
        process.env.PI_WORKTYPE = "issue";
        process.env.PI_ISSUE_PATH = issuePath;

        try {
            const result = await executeRecordIssue(
                {
                    title: "Related finding",
                    whatWentWrong: "Found while solving the issue.",
                    errorMessage: "something failed",
                    traceback: "at line 42",
                },
                { baseDir },
            );

            assert.strictEqual(
                (result.details as { appendedToIssuePath?: string }).appendedToIssuePath,
                issuePath,
            );

            const content = readFileSync(issuePath, "utf8");
            assert.match(content, /## Related Findings/);
            assert.match(content, /### Related finding/);
            assert.match(content, /\*\*Error:\*\* something failed/);
            assert.match(content, /\*\*Traceback:\*\* at line 42/);
        } finally {
            if (prevWorktype === undefined) {
                delete process.env.PI_WORKTYPE;
            } else {
                process.env.PI_WORKTYPE = prevWorktype;
            }
            if (prevIssuePath === undefined) {
                delete process.env.PI_ISSUE_PATH;
            } else {
                process.env.PI_ISSUE_PATH = prevIssuePath;
            }
            rmSync(baseDir, { recursive: true, force: true });
        }
    });
});

describe("isTrivialError", () => {
    it("skips read ENOENT errors", () => {
        assert.strictEqual(
            isTrivialError("read", "ENOENT: no such file or directory, access '/foo'"),
            true,
        );
    });

    it("skips edit exact-text mismatch errors", () => {
        assert.strictEqual(
            isTrivialError("edit", "Could not find the exact text in file.ts. The old text must match exactly."),
            true,
        );
    });

    it("skips bash 'Could not find' errors", () => {
        assert.strictEqual(
            isTrivialError("bash", "Could not find '.pi/lib/one-file-per-run.test.ts'\n\nCommand exited with code 1"),
            true,
        );
    });

    it("keeps real bash failures", () => {
        assert.strictEqual(isTrivialError("bash", "Segmentation fault"), false);
        assert.strictEqual(isTrivialError("bash", "command not found"), false);
    });

    it("keeps unexpected tool errors", () => {
        assert.strictEqual(isTrivialError("read", "boom"), false);
        assert.strictEqual(isTrivialError("write", "disk full"), false);
    });
});

describe("isTransientBashFailure", () => {
    it("skips bash failures with no useful output and soft exit codes", () => {
        assert.strictEqual(isTransientBashFailure("bash", "(no output)", 1), true);
        assert.strictEqual(isTransientBashFailure("bash", "---", 2), true);
        assert.strictEqual(isTransientBashFailure("bash", "   ", 1), true);
        assert.strictEqual(isTransientBashFailure("bash", "", 2), true);
    });

    it("keeps bash failures with meaningful output", () => {
        assert.strictEqual(isTransientBashFailure("bash", "Segmentation fault", 1), false);
        assert.strictEqual(isTransientBashFailure("bash", "command not found", 2), false);
    });

    it("keeps non-bash tools", () => {
        assert.strictEqual(isTransientBashFailure("read", "(no output)", 1), false);
    });

    it("keeps hard bash exit codes", () => {
        assert.strictEqual(isTransientBashFailure("bash", "(no output)", 127), false);
        assert.strictEqual(isTransientBashFailure("bash", "(no output)", 137), false);
    });
});

describe("decideAutoRecord trivial error skip", () => {
    it("returns undefined for a read ENOENT", () => {
        const baseDir = makeTempBase();
        const env: NodeJS.ProcessEnv = {};
        const event = {
            toolName: "read",
            isError: true,
            content: [{ type: "text", text: "ENOENT: no such file or directory" }],
        };
        try {
            const result = decideAutoRecord(event, { cwd: baseDir }, env);
            assert.strictEqual(result, undefined);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("returns undefined for an edit exact-text mismatch", () => {
        const baseDir = makeTempBase();
        const env: NodeJS.ProcessEnv = {};
        const event = {
            toolName: "edit",
            isError: true,
            content: [{ type: "text", text: "Could not find the exact text in file.ts" }],
        };
        try {
            const result = decideAutoRecord(event, { cwd: baseDir }, env);
            assert.strictEqual(result, undefined);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });
});

describe("decideAutoRecord guardrail and transient skip", () => {
    it("returns undefined for a one-file-per-run guardrail deferral", () => {
        const baseDir = makeTempBase();
        const env: NodeJS.ProcessEnv = {};
        const event = {
            toolName: "edit",
            isError: true,
            content: [{
                type: "text",
                text: "The one-file-per-run guardrail blocked an attempt to modify 'file.ts' because this run is already focused on 'other.ts'.",
            }],
        };
        try {
            const result = decideAutoRecord(event, { cwd: baseDir }, env);
            assert.strictEqual(result, undefined);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("returns undefined for a bash failure with placeholder output", () => {
        const baseDir = makeTempBase();
        const env: NodeJS.ProcessEnv = {};
        const event = {
            toolName: "bash",
            isError: false,
            content: [{ type: "text", text: "(no output)" }],
            details: { exitCode: 1 },
            input: { command: "some-cmd" },
        };
        try {
            const result = decideAutoRecord(event, { cwd: baseDir }, env);
            assert.strictEqual(result, undefined);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("returns undefined for a bash failure with dashed placeholder output", () => {
        const baseDir = makeTempBase();
        const env: NodeJS.ProcessEnv = {};
        const event = {
            toolName: "bash",
            isError: false,
            content: [{ type: "text", text: "---" }],
            details: { exitCode: 2 },
            input: { command: "some-cmd" },
        };
        try {
            const result = decideAutoRecord(event, { cwd: baseDir }, env);
            assert.strictEqual(result, undefined);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });
});

describe("decideAutoRecord bash branch", () => {
    it("records a failed bash command with exit code, signal, and command input", () => {
        const baseDir = makeTempBase();
        const env: NodeJS.ProcessEnv = {};

        const event = {
            toolName: "bash",
            isError: false,
            content: [{ type: "text", text: "Segmentation fault" }],
            details: { exitCode: 139, signal: "SIGSEGV" },
            input: { command: "unsafe-binary" },
        };

        try {
            const result = decideAutoRecord(event, { cwd: baseDir }, env);

            assert.notStrictEqual(result, undefined);
            assert.strictEqual(result!.title, "bash command failed (exit 139)");
            assert.strictEqual(result!.errorMessage, "Segmentation fault");
            assert.strictEqual(result!.traceback, "Signal: SIGSEGV");
            assert.match(result!.conditions, /tool: bash/);
            assert.match(result!.conditions, /command: unsafe-binary/);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("returns undefined for a non-error, non-bash tool", () => {
        const baseDir = makeTempBase();
        const env: NodeJS.ProcessEnv = {};

        const event = {
            toolName: "read",
            isError: false,
            content: [{ type: "text", text: "file contents" }],
        };

        try {
            const result = decideAutoRecord(event, { cwd: baseDir }, env);
            assert.strictEqual(result, undefined);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });
});

describe("handleToolResultAutoRecord skip branches", () => {
    it("skips when the session auto-record limit is reached", () => {
        const baseDir = makeTempBase();
        const env: NodeJS.ProcessEnv = {};
        const state: AutoRecordState = { autoRecordCount: 10, recordedSignatures: new Set() };

        try {
            const result = handleToolResultAutoRecord(
                makeEvent("read", true, "limit reached"),
                makeCtx(baseDir),
                env,
                state,
                { baseDir },
            );

            assert.strictEqual(result.action, "skipped");
            assert.strictEqual(existsSync(join(baseDir, "issues")), false);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("skips when decideAutoRecord returns undefined", () => {
        const baseDir = makeTempBase();
        const env: NodeJS.ProcessEnv = {};
        const state = makeState();

        const event = {
            toolName: "bash",
            isError: false,
            content: [],
            details: { exitCode: 0 },
            input: { command: "true" },
        };

        try {
            const result = handleToolResultAutoRecord(event, makeCtx(baseDir), env, state, { baseDir });
            assert.strictEqual(result.action, "skipped");
            assert.strictEqual(existsSync(join(baseDir, "issues")), false);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("skips duplicate signatures", () => {
        const baseDir = makeTempBase();
        const activeFile = join(baseDir, "src", "widget.ts");
        setActiveFiles(baseDir, [activeFile]);

        const env: NodeJS.ProcessEnv = {};
        const state = makeState();
        const event = {
            toolName: "read",
            isError: true,
            content: [{ type: "text", text: "duplicate" }],
            input: { path: activeFile },
        };

        try {
            const first = handleToolResultAutoRecord(event, makeCtx(baseDir), env, state, { baseDir });
            assert.strictEqual(first.action, "created");

            const second = handleToolResultAutoRecord(event, makeCtx(baseDir), env, state, { baseDir });
            assert.strictEqual(second.action, "skipped");

            const files = readdirSync(join(baseDir, "issues"));
            assert.strictEqual(files.length, 1);
        } finally {
            rmSync(baseDir, { recursive: true, force: true });
        }
    });
});

type MockTool = { name: string; execute: (...args: unknown[]) => Promise<AgentToolResult<unknown>> } & Record<string, unknown>;

function makeMockExtensionAPI(): ExtensionAPI & {
    handlers: Record<string, (...args: unknown[]) => Promise<unknown> | unknown>;
    tools: MockTool[];
} {
    const handlers: Record<string, (...args: unknown[]) => Promise<unknown> | unknown> = {};
    const tools: MockTool[] = [];

    return {
        on(event: string, handler: (...args: unknown[]) => Promise<unknown> | unknown) {
            handlers[event] = handler;
            return () => {};
        },
        registerTool(tool: MockTool) {
            tools.push(tool);
        },
        handlers,
        tools,
    } as unknown as ExtensionAPI & {
        handlers: Record<string, (...args: unknown[]) => Promise<unknown> | unknown>;
        tools: MockTool[];
    };
}

describe("issueRecorderExtension", { concurrency: false }, () => {
    it("registers the record_issue tool and resets state on session_start", async () => {
        const baseDir = makeTempBase();
        const issuesDir = join(baseDir, "issues");
        mkdirSync(issuesDir, { recursive: true });
        const issuePath = join(issuesDir, "I-001.md");
        writeFileSync(issuePath, "# Issue\n\n## What Went Wrong\nBad.\n", "utf8");

        const prevWorktype = process.env.PI_WORKTYPE;
        const prevIssuePath = process.env.PI_ISSUE_PATH;
        process.env.PI_WORKTYPE = "issue";
        process.env.PI_ISSUE_PATH = issuePath;

        try {
            const mockPi = makeMockExtensionAPI();
            issueRecorderExtension(mockPi);

            assert.strictEqual(mockPi.tools.length, 1);
            assert.strictEqual(mockPi.tools[0]!.name, "record_issue");

            const activeFile = join(baseDir, "src", "widget.ts");
            setActiveFiles(baseDir, [activeFile]);

            const event = {
                toolName: "read",
                isError: true,
                content: [{ type: "text", text: "auto error" }],
                input: { path: activeFile },
            };

            await mockPi.handlers["tool_result"]?.(event, { cwd: baseDir, ui: { notify: () => {} } });
            let content = readFileSync(issuePath, "utf8");
            assert.strictEqual((content.match(/### read tool error/g) || []).length, 1);

            await mockPi.handlers["tool_result"]?.(event, { cwd: baseDir, ui: { notify: () => {} } });
            content = readFileSync(issuePath, "utf8");
            assert.strictEqual((content.match(/### read tool error/g) || []).length, 1);

            await mockPi.handlers["session_start"]?.();

            await mockPi.handlers["tool_result"]?.(event, { cwd: baseDir, ui: { notify: () => {} } });
            content = readFileSync(issuePath, "utf8");
            assert.strictEqual((content.match(/### read tool error/g) || []).length, 2);
        } finally {
            if (prevWorktype === undefined) {
                delete process.env.PI_WORKTYPE;
            } else {
                process.env.PI_WORKTYPE = prevWorktype;
            }
            if (prevIssuePath === undefined) {
                delete process.env.PI_ISSUE_PATH;
            } else {
                process.env.PI_ISSUE_PATH = prevIssuePath;
            }
            rmSync(baseDir, { recursive: true, force: true });
        }
    });

    it("registered tool execute delegates to executeRecordIssue", async () => {
        const baseDir = makeTempBase();
        const issuesDir = join(baseDir, "issues");
        mkdirSync(issuesDir, { recursive: true });
        const issuePath = join(issuesDir, "I-002.md");
        writeFileSync(issuePath, "# Issue\n\n## What Went Wrong\nBad.\n", "utf8");

        const prevWorktype = process.env.PI_WORKTYPE;
        const prevIssuePath = process.env.PI_ISSUE_PATH;
        process.env.PI_WORKTYPE = "issue";
        process.env.PI_ISSUE_PATH = issuePath;

        try {
            const mockPi = makeMockExtensionAPI();
            issueRecorderExtension(mockPi);

            const tool = mockPi.tools[0]!;
            const toolCtx = {
                cwd: baseDir,
                sessionManager: { getSessionFile: () => "session-file.md" },
            };

            const result = await tool.execute(
                "call-1",
                { title: "Manual finding", whatWentWrong: "Recorded via registered tool." },
                undefined,
                undefined,
                toolCtx,
            );

            const details = (result as AgentToolResult<unknown>).details as {
                appendedToIssuePath?: string;
            };
            assert.strictEqual(details.appendedToIssuePath, issuePath);

            const content = readFileSync(issuePath, "utf8");
            assert.match(content, /### Manual finding/);
        } finally {
            if (prevWorktype === undefined) {
                delete process.env.PI_WORKTYPE;
            } else {
                process.env.PI_WORKTYPE = prevWorktype;
            }
            if (prevIssuePath === undefined) {
                delete process.env.PI_ISSUE_PATH;
            } else {
                process.env.PI_ISSUE_PATH = prevIssuePath;
            }
            rmSync(baseDir, { recursive: true, force: true });
        }
    });
});
