/**
 * Issue Recorder Extension
 *
 * Captures problems encountered during a session and writes them to
 * /workspaces/Sora/issues/I-NNN.md files with a consistent format.
 *
 * Features:
 * - record_issue tool: manual issue recording with optional status
 * - Automatic capture of tool errors and failed bash commands
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { AgentStateStorage } from "./agent-state.ts";

const WORKSPACE_BASE = "/workspaces/Sora";
const WORK_DIR = path.join(WORKSPACE_BASE, "work");
const ISSUES_DIR = path.join(WORKSPACE_BASE, "issues");
const MAX_AUTO_RECORDS_PER_SESSION = 10;

export type IssueStatus = "OPEN" | "RESOLVED" | "IGNORED" | "NEED ENGINEER";

const ISSUE_STATUSES: readonly IssueStatus[] = ["OPEN", "RESOLVED", "IGNORED", "NEED ENGINEER"];

export function issueStatusFromUnknown(value: unknown): IssueStatus | undefined {
	if (typeof value !== "string") return undefined;
	return ISSUE_STATUSES.includes(value as IssueStatus) ? (value as IssueStatus) : undefined;
}

interface IssueRecord {
	id: string;
	timestamp: string;
	title: string;
	whatWentWrong: string;
	whenItHappened: string;
	conditions: string;
	errorMessage: string;
	traceback: string;
	status: IssueStatus;
}

export interface RecordIssueParams {
	title: string;
	whatWentWrong: string;
	whenItHappened?: string;
	conditions?: string;
	errorMessage?: string;
	traceback?: string;
	status?: IssueStatus;
}

let autoRecordCount = 0;
const recordedSignatures = new Set<string>();

function ensureWorkspaceDirs(baseDir?: string): void {
	const base = baseDir ?? WORKSPACE_BASE;
	fs.mkdirSync(path.join(base, "work"), { recursive: true });
	fs.mkdirSync(path.join(base, "issues"), { recursive: true });
}

function nextIssueId(baseDir?: string): string {
	const issuesDir = path.join(baseDir ?? WORKSPACE_BASE, "issues");
	ensureWorkspaceDirs(baseDir);
	const existing = fs
		.readdirSync(issuesDir)
		.filter((name) => /^I-\d{3,}\.md$/.test(name))
		.map((name) => parseInt(name.replace(/^I-0*|\.md$/g, ""), 10))
		.filter((n) => !Number.isNaN(n));

	const max = existing.length > 0 ? Math.max(...existing) : 0;
	return `I-${String(max + 1).padStart(3, "0")}`;
}

function formatIssueFile(record: IssueRecord): string {
	return `---
id: ${record.id}
timestamp: ${record.timestamp}
status: ${record.status}
---

# ${record.title}

## What Went Wrong
${record.whatWentWrong}

## When It Happened
${record.whenItHappened}

## Conditions During the Run
${record.conditions}

## Error Message
\`\`\`
${record.errorMessage || "(none)"}
\`\`\`

## Traceback / Stack Trace
\`\`\`
${record.traceback || "(none)"}
\`\`\`
`;
}

function writeIssue(record: IssueRecord, baseDir?: string): string {
	const issuesDir = path.join(baseDir ?? WORKSPACE_BASE, "issues");
	ensureWorkspaceDirs(baseDir);
	const filePath = path.join(issuesDir, `${record.id}.md`);
	fs.writeFileSync(filePath, formatIssueFile(record), "utf8");
	return filePath;
}

function buildSignature(record: Omit<IssueRecord, "id" | "timestamp" | "status">): string {
	// Simple deduplication signature based on error message and title.
	return `${record.title}\n${record.errorMessage.slice(0, 500)}`;
}

interface RelatedFindingParams {
	title: string;
	whatWentWrong: string;
	whenItHappened?: string;
	conditions?: string;
	errorMessage?: string;
	traceback?: string;
}

function formatRelatedFinding(record: RelatedFindingParams): string {
	let block = `### ${record.title}\n\n${record.whatWentWrong}\n`;
	if (record.errorMessage?.trim()) {
		block += `\n**Error:** ${record.errorMessage.trim()}\n`;
	}
	if (record.traceback?.trim()) {
		block += `\n**Traceback:** ${record.traceback.trim()}\n`;
	}
	block += "\n";
	return block;
}

function appendRelatedFinding(issuePath: string, record: RelatedFindingParams): void {
	const existing = fs.existsSync(issuePath) ? fs.readFileSync(issuePath, "utf8") : "";
	const finding = formatRelatedFinding(record);
	const sectionHeader = "## Related Findings";
	const sectionIndex = existing.indexOf(sectionHeader);

	if (sectionIndex === -1) {
		fs.appendFileSync(issuePath, `\n\n${sectionHeader}\n\n${finding}`, "utf8");
		return;
	}

	const sectionStart = sectionIndex + sectionHeader.length;
	const nextHeadingIndex = existing.indexOf("\n## ", sectionStart);
	const insertIndex = nextHeadingIndex === -1 ? existing.length : nextHeadingIndex + 1;
	const updated = `${existing.slice(0, insertIndex)}${finding}${existing.slice(insertIndex)}`;
	fs.writeFileSync(issuePath, updated, "utf8");
}

export async function executeRecordIssue(
	params: Omit<RecordIssueParams, "status"> & { status?: unknown },
	ctx?: { cwd?: string; sessionFile?: string; baseDir?: string },
): Promise<AgentToolResult<unknown>> {
	if (process.env.PI_WORKTYPE === "issue") {
		const issuePath = process.env.PI_ISSUE_PATH;
		if (!issuePath) {
			return {
				content: [{
					type: "text",
					text: "record_issue is disabled while solving an issue and no PI_ISSUE_PATH is set. Append related findings to the current issue file manually.",
				}],
				details: { blocked: true },
			};
		}
		appendRelatedFinding(issuePath, params);
		return {
			content: [{ type: "text", text: `Appended related finding to ${issuePath}` }],
			details: { appendedToIssuePath: issuePath },
		};
	}
	const status = issueStatusFromUnknown(params.status);
	const { id, filePath, record } = recordIssue({ ...params, status }, ctx);
	return {
		content: [{ type: "text", text: `Recorded issue ${id} (${record.status}): ${filePath}` }],
		details: { record },
	};
}

export function recordIssue(
	params: RecordIssueParams,
	ctx?: { cwd?: string; sessionFile?: string; baseDir?: string },
): { id: string; filePath: string; record: IssueRecord } {
	const baseDir = ctx?.baseDir;
	const id = nextIssueId(baseDir);
	const record: IssueRecord = {
		id,
		timestamp: new Date().toISOString(),
		title: params.title,
		whatWentWrong: params.whatWentWrong,
		whenItHappened:
			params.whenItHappened ??
			`Recorded at ${new Date().toISOString()} in session ${ctx?.sessionFile ?? "unknown"}`,
		conditions: params.conditions ?? `cwd: ${ctx?.cwd ?? WORKSPACE_BASE}`,
		errorMessage: params.errorMessage ?? "",
		traceback: params.traceback ?? "",
		status: params.status ?? "OPEN",
	};
	const filePath = writeIssue(record, baseDir);
	return { id, filePath, record };
}

export interface ToolResultEvent {
	readonly toolName: string;
	readonly isError: boolean;
	readonly content: unknown[];
	readonly details?: unknown;
	readonly input?: unknown;
}

export interface AutoRecordContext {
	readonly cwd: string;
}

// Patterns that indicate user/expected errors rather than bugs worth tracking.
const TRIVIAL_ERROR_PATTERNS: { readonly tool: string; readonly pattern: RegExp }[] = [
	{ tool: "read", pattern: /ENOENT|no such file or directory/i },
	{ tool: "edit", pattern: /Could not find the exact text/i },
	{ tool: "write", pattern: /EEXIST|file already exists/i },
	{ tool: "bash", pattern: /Could not find|No such file or directory/i },
];

/**
 * Returns true when an error message is a common, expected user error that
 * should not be auto-recorded as an issue (e.g. wrong path, edit mismatch).
 */
export function isTrivialError(toolName: string, errorMessage: string): boolean {
	return TRIVIAL_ERROR_PATTERNS.some(
		(entry) => entry.tool === toolName && entry.pattern.test(errorMessage),
	);
}

/**
 * Returns true when a bash failure has no useful diagnostic output and a soft
 * exit code, indicating a likely transient command rather than a real issue.
 */
export function isTransientBashFailure(
	toolName: string,
	errorMessage: string,
	exitCode?: number,
): boolean {
	if (toolName !== "bash") return false;
	const placeholderOutput = /^\s*(?:\(no output\)|---|\s*)\s*$/;
	if (!placeholderOutput.test(errorMessage)) return false;
	return exitCode === undefined || exitCode === 1 || exitCode === 2;
}

/**
 * Returns true when the error is an intentional one-file-per-run guardrail
 * deferral rather than an actual failure.
 */
function isGuardrailDeferral(errorMessage: string): boolean {
	return errorMessage.includes("one-file-per-run guardrail");
}

function loadActiveFiles(cwd: string): string[] {
	const storage = new AgentStateStorage(cwd);
	try {
		return storage.loadCurrent(cwd)?.activeFiles ?? [];
	} catch {
		return [];
	} finally {
		storage.close();
	}
}

/**
 * Returns true when a tool_result event relates to one of the files the agent
 * is currently producing or modifying (the "active files" from agent-state).
 */
export function eventRelatesToActiveFiles(
	event: ToolResultEvent,
	activeFiles: string[],
	cwd: string,
): boolean {
	if (activeFiles.length === 0) return false;

	const normalizedActive = new Set(activeFiles.map((f) => path.resolve(cwd, f)));

	const textParts: string[] = [];
	if (event.toolName === "bash") {
		const input = event.input as { command?: string } | undefined;
		if (input?.command) textParts.push(input.command);
	}
	textParts.push(extractText(event.content));

	if (event.toolName === "read" || event.toolName === "edit" || event.toolName === "write") {
		const input = event.input as { path?: string } | undefined;
		if (input?.path) {
			const target = path.resolve(cwd, input.path);
			if (normalizedActive.has(target)) return true;
		}
	}

	const haystack = textParts.join("\n");
	for (const active of normalizedActive) {
		const relative = path.relative(cwd, active);
		if (haystack.includes(active)) return true;
		if (relative && relative !== active && haystack.includes(relative)) return true;
	}

	return false;
}

/**
 * Decides whether an automatic issue should be recorded for a tool_result event.
 * Returns the issue fields to record, or `undefined` when the event should be
 * ignored (for example, a successful bash command, an empty error message, or
 * a trivial user error like a missing file).
 */
export function decideAutoRecord(
	event: ToolResultEvent,
	ctx: AutoRecordContext,
	env: NodeJS.ProcessEnv = process.env,
	activeFiles?: string[],
): Omit<IssueRecord, "id" | "timestamp" | "status"> | undefined {
	let title = "";
	let errorMessage = "";
	let traceback = "";
	let conditions = `cwd: ${ctx.cwd}\ntool: ${event.toolName}`;

	if (event.isError) {
		title = `${event.toolName} tool error`;
		errorMessage = extractText(event.content);
	} else if (event.toolName === "bash") {
		const details = event.details as { exitCode?: number; signal?: string } | undefined;
		const exitCode = details?.exitCode ?? 0;
		if (exitCode === 0) return undefined;
		title = `bash command failed (exit ${exitCode})`;
		errorMessage = extractText(event.content);
		traceback = details?.signal ? `Signal: ${details.signal}` : "";
		const input = event.input as { command?: string } | undefined;
		if (input?.command) conditions += `\ncommand: ${input.command}`;
	} else {
		return undefined;
	}

	if (!errorMessage.trim()) return undefined;
	if (isGuardrailDeferral(errorMessage)) return undefined;
	if (isTrivialError(event.toolName, errorMessage)) return undefined;
	if (
		isTransientBashFailure(
			event.toolName,
			errorMessage,
			(event.details as { exitCode?: number } | undefined)?.exitCode,
		)
	)
		return undefined;

	if (activeFiles?.length) {
		conditions += `\nactiveFiles: ${activeFiles.join(", ")}`;
	}

	return {
		title,
		whatWentWrong: `The ${event.toolName} tool encountered an error during execution.`,
		whenItHappened: new Date().toISOString(),
		conditions,
		errorMessage,
		traceback,
	};
}

export default function issueRecorderExtension(pi: ExtensionAPI) {
	pi.on("session_start", async () => {
		autoRecordCount = 0;
		recordedSignatures.clear();
	});

	// ---- Manual tool: record_issue ------------------------------------------------
	pi.registerTool({
		name: "record_issue",
		label: "Record Issue",
		description: "Record a problem in /issues/I-NNN.md with description, conditions, error, traceback, and status.",
		parameters: Type.Object({
			title: Type.String({ description: "Short issue title" }),
			whatWentWrong: Type.String({ description: "Concise description of what went wrong" }),
			whenItHappened: Type.Optional(Type.String({ description: "When the issue occurred" })),
			conditions: Type.Optional(Type.String({ description: "Context and conditions during the run" })),
			errorMessage: Type.Optional(Type.String({ description: "Error message" })),
			traceback: Type.Optional(Type.String({ description: "Stack trace or traceback" })),
			status: Type.Optional(
				StringEnum(["OPEN", "RESOLVED", "IGNORED", "NEED ENGINEER"] as const, {
					description: "Issue status",
					default: "OPEN",
				}),
			),
		}),

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			return executeRecordIssue(params, {
				cwd: ctx.cwd,
				sessionFile: ctx.sessionManager.getSessionFile() ?? undefined,
			});
		},
	});

	// ---- Automatic capture of tool errors and failed bash commands ----------------
	pi.on("tool_result", async (event, ctx) => {
		handleToolResultAutoRecord(
			event,
			ctx as AutoRecordToolResultContext,
			process.env,
			{ autoRecordCount, recordedSignatures },
		);
	});
}

export interface AutoRecordToolResultContext extends AutoRecordContext {
	ui: { notify: (message: string, level: string) => void };
}

export interface AutoRecordState {
	autoRecordCount: number;
	recordedSignatures: Set<string>;
}

export type AutoRecordResult =
	| { action: "created"; id: string; filePath: string }
	| { action: "appended"; issuePath: string }
	| { action: "skipped" };

export function handleToolResultAutoRecord(
	event: ToolResultEvent,
	ctx: AutoRecordToolResultContext,
	env: NodeJS.ProcessEnv,
	state: AutoRecordState,
	options?: { baseDir?: string },
): AutoRecordResult {
	if (state.autoRecordCount >= MAX_AUTO_RECORDS_PER_SESSION) {
		return { action: "skipped" };
	}

	const activeFiles = loadActiveFiles(ctx.cwd);
	const record = decideAutoRecord(event, ctx, env, activeFiles);
	if (!record) {
		return { action: "skipped" };
	}

	if (!eventRelatesToActiveFiles(event, activeFiles, ctx.cwd)) {
		return { action: "skipped" };
	}

	const signature = buildSignature(record);
	if (state.recordedSignatures.has(signature)) {
		return { action: "skipped" };
	}

	if (env.PI_WORKTYPE === "issue") {
		const issuePath = env.PI_ISSUE_PATH;
		if (!issuePath) {
			return { action: "skipped" };
		}
		state.recordedSignatures.add(signature);
		appendRelatedFinding(issuePath, record);
		state.autoRecordCount++;
		ctx.ui.notify(`Related finding appended to current issue: ${issuePath}`, "warning");
		return { action: "appended", issuePath };
	}

	state.recordedSignatures.add(signature);
	const id = nextIssueId(options?.baseDir);
	const filePath = writeIssue(
		{ ...record, id, timestamp: new Date().toISOString(), status: "OPEN" },
		options?.baseDir,
	);
	state.autoRecordCount++;
	ctx.ui.notify(`Issue auto-recorded: ${id}`, "warning");
	return { action: "created", id, filePath };
}

function extractText(content: unknown[]): string {
	if (!Array.isArray(content)) return "";
	return content
		.filter((item): item is { type: string; text: string } => {
			if (!item || typeof item !== "object") return false;
			const typed = item as Record<string, unknown>;
			return typed.type === "text" && typeof typed.text === "string";
		})
		.map((item) => item.text)
		.join("\n");
}
