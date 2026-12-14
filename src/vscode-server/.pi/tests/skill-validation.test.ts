import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SKILLS_DIR = resolve('.pi', 'skills');

/** Dynamically discover all skill directories under .pi/skills/. */
function discoverSkills(): string[] {
    return readdirSync(SKILLS_DIR)
        .filter((entry) => statSync(join(SKILLS_DIR, entry)).isDirectory())
        .sort();
}

const SKILL_NAMES = discoverSkills();

function readSkill(name: string): string {
    const p = join(SKILLS_DIR, name, 'SKILL.md');
    return readFileSync(p, 'utf-8');
}

function skillExists(name: string): void {
    const p = join(SKILLS_DIR, name, 'SKILL.md');
    assert.ok(existsSync(p), `SKILL.md missing for ${name}`);
}

// ---------------------------------------------------------------------------
// Criteria helpers — each returns a boolean so failures get a clear message
// ---------------------------------------------------------------------------

/** Criterion 1: exists and is non-empty. */
function checkExistsNonEmpty(name: string): boolean {
    const p = join(SKILLS_DIR, name, 'SKILL.md');
    if (!existsSync(p)) return false;
    return readFileSync(p, 'utf-8').trim().length > 0;
}

/** Criterion 2: contains a "Do NOT" or "Do not" section. */
function checkDoNotSection(content: string): boolean {
    // Matches section headings like "## Do NOT …" or "### Do not …" as well
    // as inline bold markers: **Do NOT**  or  **Do not**
    return /\bDo [nN][oO][tT]\b/.test(content);
}

/** Criterion 3: contains a scope boundary — what the skill applies to and not. */
function checkScopeBoundary(content: string): boolean {
    // A scope boundary typically uses phrases like "applies to", "use whenever",
    // "do not use for", "does not apply", "out of scope", "only for".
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
    // Fenced code block: ``` … ```
    if (/```[\s\S]*?```/.test(content)) return true;
    // Indented code block (4+ spaces after a blank line — YAML/config-ish)
    if (/^    (apiVersion|kind:|metadata:|name:|spec:|replicas:|containers:|type:|scaleTargetRef:|strategy:)/m.test(content))
        return true;
    // Command block: lines starting with `$ ` or `> `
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
        // catch any backtick-quoted shell command: `some-command arg`
        /`[a-z][a-z0-9_-]*(?:\s+[^`]+)+`/,
    ];
    return commandPatterns.some((re) => re.test(content));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

for (const name of SKILL_NAMES) {
    describe(`SKILL: ${name}`, () => {
        let content: string;

        it('1. exists and is non-empty', () => {
            skillExists(name);
            content = readSkill(name);
            assert.ok(content.trim().length > 0, `SKILL.md for ${name} is empty`);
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