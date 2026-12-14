import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import {
    readFile as fsReadFile,
    writeFile as fsWriteFile,
    mkdir as fsMkdir,
    access as fsAccess,
} from 'node:fs/promises';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SpawnFn = (command: string, args: string[], options?: SpawnOptions) => ChildProcess;
export type WriteFileFn = (path: string, data: string) => Promise<void>;
export type ReadFileFn = (path: string) => Promise<string>;
export type MkdirFn = (path: string, opts?: { recursive?: boolean }) => Promise<string | undefined>;
export type AccessFn = (path: string) => Promise<void>;

export interface DbtParseOptions {
    projectDir: string;
    profilesDir: string;
    outputDir: string;
    dbtBinary: string;
}

export interface DbtParseDeps {
    spawn?: SpawnFn;
    writeFile?: WriteFileFn;
    readFile?: ReadFileFn;
    mkdir?: MkdirFn;
    access?: AccessFn;
}

export interface DbtParseResult {
    nodeCount: number;
    manifestPath: string;
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULTS = {
    projectDir: process.env.DBT_PROJECT_DIR || '/dbt-project',
    profilesDir: process.env.DBT_PROFILES_DIR || '/etc/dbt',
    outputDir: process.env.ARTIFACTS_DIR || '/artefacts',
    dbtBinary: process.env.DBT_BINARY || 'dbt',
} as const;

// ---------------------------------------------------------------------------
// Core logic
// ---------------------------------------------------------------------------

export async function runDbtParse(
    options: Partial<DbtParseOptions> = {},
    deps: DbtParseDeps = {},
): Promise<DbtParseResult> {
    const projectDir = options.projectDir ?? DEFAULTS.projectDir;
    const profilesDir = options.profilesDir ?? DEFAULTS.profilesDir;
    const outputDir = options.outputDir ?? DEFAULTS.outputDir;
    const dbtBinary = options.dbtBinary ?? DEFAULTS.dbtBinary;

    const spawn = deps.spawn ?? nodeSpawn;
    const writeFile = deps.writeFile ?? fsWriteFile;
    const readFile = deps.readFile ?? fsReadFile;
    const mkdir = deps.mkdir ?? fsMkdir;
    const access = deps.access ?? fsAccess;

    // 1. Verify profiles.yml exists
    const profilesPath = join(profilesDir, 'profiles.yml');
    try {
        await access(profilesPath);
    } catch {
        throw new Error(
            `profiles.yml not found at '${profilesPath}'. Mount your dbt profile at ${profilesDir}/profiles.yml.`,
        );
    }

    // 2. Execute dbt parse
    await executeDbtParse(spawn, dbtBinary, projectDir, profilesDir);

    // 3. Read the resulting manifest.json
    const manifestPath = join(projectDir, 'target', 'manifest.json');
    let manifestRaw: string;
    try {
        manifestRaw = await readFile(manifestPath);
    } catch {
        throw new Error(
            `manifest.json not found at '${manifestPath}' after dbt parse. Check that your dbt project has models defined.`,
        );
    }

    const manifest = JSON.parse(manifestRaw);
    const nodeCount = Object.keys(manifest.nodes ?? {}).length;

    // 4. Store in output directory
    await mkdir(outputDir, { recursive: true });
    const outputPath = join(outputDir, 'manifest.json');
    await writeFile(outputPath, manifestRaw);

    return { nodeCount, manifestPath: outputPath };
}

// ---------------------------------------------------------------------------
// dbt parse subprocess
// ---------------------------------------------------------------------------

function executeDbtParse(
    spawn: SpawnFn,
    binary: string,
    projectDir: string,
    profilesDir: string,
): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn(binary, ['parse', '--project-dir', projectDir, '--profiles-dir', profilesDir], {
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        let stderr = '';

        child.stderr?.on('data', (data: Buffer) => {
            stderr += data.toString();
        });

        child.on('error', (err: NodeJS.ErrnoException) => {
            if (err.code === 'ENOENT') {
                reject(
                    new Error(
                        `dbt binary not found at '${binary}'. Ensure dbt is installed and available on PATH.`,
                    ),
                );
            } else {
                reject(new Error(`Failed to execute dbt: ${err.message}`));
            }
        });

        child.on('close', (code: number | null) => {
            if (code === 0) {
                resolve();
            } else {
                reject(
                    new Error(
                        `dbt parse failed with exit code ${code}${stderr ? ': ' + stderr.trim() : '.'}`,
                    ),
                );
            }
        });
    });
}

// ---------------------------------------------------------------------------
// CLI entry point
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
    try {
        const result = await runDbtParse();
        console.log(`Manifest stored at: ${result.manifestPath}`);
        console.log(`Nodes in manifest: ${result.nodeCount}`);
    } catch (err) {
        console.error('dbt Runner failed:', (err as Error).message);
        process.exit(1);
    }
}

// Run when executed directly (not imported)
const isMain =
    process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href;
if (isMain) {
    main();
}
