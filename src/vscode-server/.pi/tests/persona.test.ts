import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Anchors — all paths resolve relative to this file, never process.cwd(),
// because `npm test` runs with cwd = repo root via the `src/**/*.test.ts` glob.
// ---------------------------------------------------------------------------

/** src/vscode-server/.pi/skills */
const SKILLS_DIR = fileURLToPath(new URL('../skills', import.meta.url));

/** src/vscode-server/AGENTS.md */
const AGENTS_MD = fileURLToPath(new URL('../../AGENTS.md', import.meta.url));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readAgents(): string {
    return readFileSync(AGENTS_MD, 'utf-8');
}

/** Dynamically discover all skill directories under .pi/skills/. */
function discoverSkills(): string[] {
    return readdirSync(SKILLS_DIR)
        .filter((entry) => statSync(join(SKILLS_DIR, entry)).isDirectory())
        .sort();
}

const SKILL_NAMES = discoverSkills();

function skillPath(name: string): string {
    return join(SKILLS_DIR, name, 'SKILL.md');
}

function readSkill(name: string): string {
    return readFileSync(skillPath(name), 'utf-8');
}

/**
 * Return the body of the top-level `## <heading>` section, or null when the
 * section does not exist. Heading matched by prefix (e.g. "Core Domains of
 * Mastery" matches "Core Domains").
 */
function sectionBody(content: string, heading: string): string | null {
    const lines = content.split(/\r?\n/);
    const start = lines.findIndex((line) => line.trim().startsWith(`## ${heading}`));
    if (start === -1) return null;
    const body: string[] = [];
    for (let i = start + 1; i < lines.length; i++) {
        if (/^##\s/.test(lines[i])) break;
        body.push(lines[i]);
    }
    return body.join('\n');
}

// ---------------------------------------------------------------------------
// Structural criteria helpers — mirrors skill-validation.test.ts so that the
// current skills keep passing while the Eva/DWH content is still unwritten.
// ---------------------------------------------------------------------------

/** Criterion 1: exists and is non-empty. */
function checkExistsNonEmpty(name: string): boolean {
    const p = skillPath(name);
    if (!existsSync(p)) return false;
    return readFileSync(p, 'utf-8').trim().length > 0;
}

/** Criterion 2: contains a "Do NOT" or "Do not" section. */
function checkDoNotSection(content: string): boolean {
    return /\bDo [nN][oO][tT]\b/.test(content);
}

/** Criterion 3: contains a scope boundary — what the skill applies to and not. */
function checkScopeBoundary(content: string): boolean {
    const appliesTo = /\b(applies to|use (whenever|this when|only for)|intended for)\b/i;
    const doesNotApply =
        /\b(does not apply|do not use (for|this for)|out of scope|not intended|not applicable)\b/i;

    return appliesTo.test(content) && doesNotApply.test(content);
}

/** Criterion 4: blocker-handling guidance — when to stop and record_issue. */
function checkBlockerGuidance(content: string): boolean {
    const patterns = [
        /\brecord_issue\b/,
        /\bstop and\b/i,
        /\bwhen blocked\b/i,
        /\bdo not guess\b/i,
    ];
    return patterns.some((re) => re.test(content));
}

/** Criterion 5: at least one concrete example — fenced or indented code block. */
function checkConcreteExample(content: string): boolean {
    if (/```[\s\S]*?```/.test(content)) return true;
    if (/^    (apiVersion|kind:|metadata:|name:|spec:|replicas:|containers:|type:|scaleTargetRef:|strategy:)/m.test(content))
        return true;
    if (/^[$>]\s+\S/m.test(content)) return true;
    return false;
}

/** Criterion 6: at least one verifiable command — a shell command the agent can run. */
function checkVerifiableCommand(content: string): boolean {
    const commandPatterns = [
        /\bnode --test\b/,
        /\bkubeconform\b/,
        /\bkubectl apply --dry-run\b/,
        /\bkubectl get\b/,
        /\bkubectl describe\b/,
        /\bhelm template\b/,
        /\bhelm lint\b/,
        /\bhelm install\b/,
        /\bkustomize build\b/,
        /\bcheckov\b/,
        /\btrivy\b/,
        /\bconftest\b/,
        /\bkyverno-cli\b/,
        /\byq\b/,
        /\bnpm run ci\b/,
        /\bnpm test\b/,
        /\bnpx tsc\b/,
        /\bdocker build\b/,
        /\bdocker scout\b/,
        /\bgcloud\b/,
        /\bcurl\b/,
        /\bk3d cluster\b/,
        /\bdbt\b/,
        /\bpg_dump\b/,
        /`[a-z][a-z0-9_-]*(?:\s+[^`]+)+`/,
    ];
    return commandPatterns.some((re) => re.test(content));
}

// ---------------------------------------------------------------------------
// Tests — Red phase: these FAIL until Eva/DWH content is written.
// ---------------------------------------------------------------------------

describe('persona: Eva data-engineering agent (AGENTS.md)', () => {
    it('1. AGENTS.md introduces Eva as the data-engineering agent', () => {
        assert.match(readAgents(), /\bEva\b/, 'AGENTS.md must mention Eva');
    });

    it('2. AGENTS.md no longer references the Sayuri persona', () => {
        assert.doesNotMatch(readAgents(), /Sayuri/, 'AGENTS.md must not contain Sayuri');
    });

    it('3. AGENTS.md mentions dbt', () => {
        assert.match(readAgents(), /\bdbt\b/i, 'AGENTS.md must mention dbt');
    });

    it('4. AGENTS.md mentions BigQuery', () => {
        assert.match(readAgents(), /\bBigQuery\b/, 'AGENTS.md must mention BigQuery');
    });

    it('5. AGENTS.md mentions data-warehouse modeling (DWH / data warehouse / dimensional)', () => {
        assert.match(
            readAgents(),
            /\b(?:DWH|data\s*warehouse|dimensional(?![ -]analysis))\b/i,
            'AGENTS.md must reference data-warehouse modeling concepts',
        );
    });

    it('6. AGENTS.md has no Core Domains section listing Physics or Mathematics', () => {
        const body = sectionBody(readAgents(), 'Core Domains');
        assert.ok(
            body === null || !/\b(Physics|Mathematics)\b/.test(body),
            'AGENTS.md must not keep a Core Domains section listing Physics or Mathematics',
        );
    });
});

describe('persona: Eva data-engineering agent (skills layout)', () => {
    it('7. the dwh-modeling skill exists and is non-empty', () => {
        const p = skillPath('dwh-modeling');
        assert.ok(existsSync(p), 'SKILL.md missing for dwh-modeling');
        assert.ok(readFileSync(p, 'utf-8').trim().length > 0, 'SKILL.md for dwh-modeling is empty');
    });

    it('8. the cs-physics-math skill is still present (required, must not be deleted)', () => {
        const p = skillPath('cs-physics-math');
        assert.ok(existsSync(p), 'SKILL.md missing for cs-physics-math (required skill)');
        assert.ok(readFileSync(p, 'utf-8').trim().length > 0, 'SKILL.md for cs-physics-math is empty');
    });

    it('9. no SKILL.md under .pi/skills contains the Sayuri persona', () => {
        const offenders = SKILL_NAMES.filter((name) => /Sayuri/.test(readSkill(name)));
        assert.deepStrictEqual(
            offenders,
            [],
            `no SKILL.md may mention Sayuri; found: ${offenders.join(', ') || '(none)'}`,
        );
    });
});

// ---------------------------------------------------------------------------
// Structural criteria — every discovered skill must keep satisfying these.
// ---------------------------------------------------------------------------

for (const name of SKILL_NAMES) {
    describe(`SKILL: ${name}`, () => {
        let content: string;

        it('1. exists and is non-empty', () => {
            assert.ok(checkExistsNonEmpty(name), `SKILL.md for ${name} is missing or empty`);
            content = readSkill(name);
        });

        it('2. contains a "Do NOT" or "Do not" section', () => {
            content = content ?? readSkill(name);
            assert.ok(
                checkDoNotSection(content),
                `SKILL.md for ${name} must contain explicit negative constraints (e.g. "Do NOT invent APIs")`,
            );
        });

        it('3. contains a scope boundary', () => {
            content = content ?? readSkill(name);
            assert.ok(
                checkScopeBoundary(content),
                `SKILL.md for ${name} must state what it applies to AND what it does NOT apply to`,
            );
        });

        it('4. contains blocker-handling guidance', () => {
            content = content ?? readSkill(name);
            assert.ok(
                checkBlockerGuidance(content),
                `SKILL.md for ${name} must explain when to stop and call record_issue instead of guessing`,
            );
        });

        it('5. contains at least one concrete example', () => {
            content = content ?? readSkill(name);
            assert.ok(
                checkConcreteExample(content),
                `SKILL.md for ${name} must include a fenced code block, indented config block, or structured syntax example`,
            );
        });

        it('6. contains at least one verifiable command', () => {
            content = content ?? readSkill(name);
            assert.ok(
                checkVerifiableCommand(content),
                `SKILL.md for ${name} must include a shell command the agent can run to verify correctness (e.g. "node --test", "kubeconform")`,
            );
        });
    });
}
