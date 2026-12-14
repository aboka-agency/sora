import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type Severity = "blocker" | "question";

export interface Ambiguity {
    category: string;
    message: string;
    severity: Severity;
}

export interface AnalysisResult {
    ok: boolean;
    ambiguities: Ambiguity[];
}

const KNOWN_ACRONYMS = new Set([
    "API", "URL", "HTTP", "HTTPS", "CLI", "SQL", "JSON", "YAML", "CI", "CD",
    "UI", "UX", "TDD", "KISS", "LLM", "HTML", "CSS", "JS", "TS", "AI", "SDK",
    "DB", "OS", "CPU", "RAM", "IP", "DNS", "TLS", "SMTP", "IMAP", "CSV", "PDF",
    "SVG", "PNG", "JPG", "JPEG", "GIF", "REST", "GraphQL", "CRUD", "MVC", "OOP",
    "IO", "HTTP2", "TCP", "UDP", "NPM", "DOM", "JSX", "TSX", "UTC", "ISO", "GDPR",
    "HIPAA", "PCI", "DSS", "SLA", "SLO", "IDE", "DHCP", "SSH", "FTP", "SFTP",
    "SCP", "VPN", "LAN", "WAN", "NAT", "ACL", "IAM", "SSO", "OAuth", "JWT",
    "CSRF", "XSS", "CORS", "RDBMS", "NoSQL",
]);

const VAGUE_PATTERNS = [
    /\bet\.?(?![a-z0-9_])/gi,
    /\band so on\b/gi,
    /\bmaybe\b/gi,
    /\bprobably\b/gi,
    /\bfast\b/gi,
    /\beasy\b/gi,
    /\buser-friendly\b/gi,
    /\buser friendly\b/gi,
    /\bTBD\b/gi,
    /\bTODO\b/gi,
    /\bFIXME\b/gi,
    /\blater\b/gi,
    /\bsomeday\b/gi,
    /\bquickly\b/gi,
    /\bsoon\b/gi,
];

const HEADING_TESTS: Array<{
    regex: RegExp;
    category: string;
    message: string;
    severity: Severity;
}> = [
    {
        regex: /^#+\s*(goal|objectives|purpose)\b/mi,
        category: "Missing goal",
        message: "No Goal / Objectives / Purpose section found.",
        severity: "blocker",
    },
    {
        regex: /^#+\s*(scope|in[-\s]?scope|out[-\s]?of[-\s]?scope)\b/mi,
        category: "Missing scope",
        message: "No Scope / In Scope / Out of Scope section found.",
        severity: "question",
    },
    {
        regex: /^#+\s*(acceptance[-\s]?criteria|definition[-\s]?of[-\s]?done|done[-\s]?criteria)\b/mi,
        category: "Missing acceptance-criteria",
        message: "No Acceptance Criteria / Definition of Done section found.",
        severity: "question",
    },
    {
        regex: /^#+\s*(constraints|non[-\s]?functional[-\s]?requirements|nfrs?)\b/mi,
        category: "Missing constraints",
        message: "No Constraints / Non-functional Requirements section found.",
        severity: "question",
    },
    {
        regex: /^#+\s*assumptions\b/mi,
        category: "Missing assumptions",
        message: "No Assumptions section found.",
        severity: "question",
    },
];

export function readRequirements(filePath: string): string | null {
    try {
        return readFileSync(filePath, "utf8");
    } catch {
        return null;
    }
}

export function analyzeRequirements(content: string): AnalysisResult {
    const ambiguities: Ambiguity[] = [];
    const trimmed = content.trim();

    if (trimmed.length === 0) {
        ambiguities.push({
            category: "Empty document",
            message: "Requirements document is empty or contains only whitespace.",
            severity: "blocker",
        });
    }

    for (const test of HEADING_TESTS) {
        if (!test.regex.test(trimmed)) {
            ambiguities.push({
                category: test.category,
                message: test.message,
                severity: test.severity,
            });
        }
    }

    const foundVague = new Set<string>();
    for (const pattern of VAGUE_PATTERNS) {
        const match = pattern.exec(trimmed);
        if (match) {
            const normalized = match[0].toLowerCase();
            if (!foundVague.has(normalized)) {
                foundVague.add(normalized);
                ambiguities.push({
                    category: "Vague language",
                    message: `Ambiguous wording detected: '${match[0]}'.`,
                    severity: "question",
                });
            }
        }
    }

    const acronymRegex = /\b[A-Z]{3,}\b/g;
    const foundAcronyms = new Set<string>();
    let acronymMatch: RegExpExecArray | null;
    while ((acronymMatch = acronymRegex.exec(trimmed)) !== null) {
        const acronym = acronymMatch[0];
        if (!KNOWN_ACRONYMS.has(acronym) && !foundAcronyms.has(acronym)) {
            foundAcronyms.add(acronym);
            ambiguities.push({
                category: "Undefined acronym",
                message: `Acronym '${acronym}' is not in the known list; please define it.`,
                severity: "question",
            });
        }
    }

    const openQuestionsMatch = /^#+\s*open\s+questions\b/im.exec(trimmed);
    if (openQuestionsMatch) {
        const startIndex = openQuestionsMatch.index + openQuestionsMatch[0].length;
        const afterHeading = trimmed.slice(startIndex);
        const nextHeading = /\n^#/m.exec(afterHeading);
        const section = nextHeading
            ? afterHeading.slice(0, nextHeading.index)
            : afterHeading;

        const listItemRegex = /^\s*[-*]\s+(.+)$/gm;
        const foundItems = new Set<string>();
        let itemMatch: RegExpExecArray | null;
        while ((itemMatch = listItemRegex.exec(section)) !== null) {
            const text = itemMatch[1].trim();
            if (!foundItems.has(text)) {
                foundItems.add(text);
                ambiguities.push({
                    category: "Open question",
                    message: `Unresolved open question: '${text}'.`,
                    severity: "question",
                });
            }
        }
    }

    return {
        ok: ambiguities.length === 0,
        ambiguities,
    };
}

export function formatReport(result: AnalysisResult): string {
    if (result.ok) {
        return "No ambiguities detected. It is safe to proceed to write the system design document.";
    }

    const blockers = result.ambiguities.filter((a) => a.severity === "blocker");
    const questions = result.ambiguities.filter((a) => a.severity === "question");
    const lines: string[] = [];

    if (blockers.length > 0) {
        lines.push("## Blockers (must be resolved before proceeding)");
        for (let i = 0; i < blockers.length; i++) {
            const b = blockers[i];
            lines.push(`${i + 1}. **[${b.category}]** ${b.message}`);
        }
    }

    if (questions.length > 0) {
        if (lines.length > 0) {
            lines.push("");
        }
        lines.push("## Questions");
        for (let i = 0; i < questions.length; i++) {
            const q = questions[i];
            lines.push(`${i + 1}. **[${q.category}]** ${q.message}`);
        }
    }

    return lines.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1]!).href) {
    const args = process.argv.slice(2);
    const json = args.includes("--json");
    const pathArg = args.find((a) => a !== "--json") ?? "docs/requirements.md";

    const content = readRequirements(pathArg);
    if (content === null) {
        process.stderr.write(`Error: could not read requirements file: ${pathArg}\n`);
        process.exit(2);
    }

    const result = analyzeRequirements(content);

    if (json) {
        process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    } else {
        process.stdout.write(formatReport(result) + "\n");
    }

    process.exit(result.ok ? 0 : 1);
}
