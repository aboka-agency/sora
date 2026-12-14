import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runDbtParse } from './run.js';
import type { SpawnFn } from './run.js';

// ---------------------------------------------------------------------------
// Mock child process
// ---------------------------------------------------------------------------

class MockChildProcess extends EventEmitter {
    stdout: EventEmitter;
    stderr: EventEmitter;

    constructor() {
        super();
        this.stdout = new EventEmitter();
        this.stderr = new EventEmitter();
    }
}

function successSpawn(): MockChildProcess {
    const child = new MockChildProcess();
    // dbt parse stdout with some typical output
    setImmediate(() => {
        child.stdout.emit('data', Buffer.from('Running dbt parse...\n'));
        child.stdout.emit('data', Buffer.from('Done parsing.\n'));
        child.emit('close', 0);
    });
    return child;
}

function failureSpawn(stderrMsg: string): MockChildProcess {
    const child = new MockChildProcess();
    setImmediate(() => {
        child.stderr.emit('data', Buffer.from(stderrMsg));
        child.emit('close', 1);
    });
    return child;
}

function enoentSpawn(): MockChildProcess {
    const child = new MockChildProcess();
    setImmediate(() => {
        const err = new Error('spawn dbt ENOENT') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        child.emit('error', err);
    });
    return child;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const manifestFixture = {
    nodes: {
        'model.sora.stg_users': { name: 'stg_users' },
        'model.sora.int_orders': { name: 'int_orders' },
        'model.sora.fct_revenue': { name: 'fct_revenue' },
    },
    sources: {},
    metrics: {},
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('runDbtParse', () => {
    let writtenFiles: Map<string, string>;
    let readFiles: Map<string, string>;
    let filesThatExist: Set<string>;

    function fakeWriteFile(path: string, data: string): Promise<void> {
        writtenFiles.set(path, data);
        return Promise.resolve();
    }

    function fakeReadFile(path: string): Promise<string> {
        const content = readFiles.get(path);
        if (content === undefined) {
            const err = new Error(`ENOENT: no such file '${path}'`) as NodeJS.ErrnoException;
            err.code = 'ENOENT';
            throw err;
        }
        return Promise.resolve(content);
    }

    function fakeMkdir(_path: string, _opts?: { recursive?: boolean }): Promise<string | undefined> {
        return Promise.resolve(undefined);
    }

    function fakeAccess(path: string): Promise<void> {
        if (!filesThatExist.has(path)) {
            const err = new Error(`ENOENT: no such file '${path}'`) as NodeJS.ErrnoException;
            err.code = 'ENOENT';
            throw err;
        }
        return Promise.resolve();
    }

    beforeEach(() => {
        writtenFiles = new Map();
        readFiles = new Map();
        filesThatExist = new Set();
        // Default: profiles.yml exists and manifest.json exists
        filesThatExist.add('/etc/dbt/profiles.yml');
        readFiles.set('/dbt-project/target/manifest.json', JSON.stringify(manifestFixture));
    });

    it('successful parse → reads manifest.json and stores it in the output dir', async () => {
        const spawnFn: SpawnFn = () => successSpawn();

        const result = await runDbtParse(
            {
                projectDir: '/dbt-project',
                profilesDir: '/etc/dbt',
                outputDir: '/artefacts',
                dbtBinary: 'dbt',
            },
            {
                spawn: spawnFn,
                writeFile: fakeWriteFile,
                readFile: fakeReadFile,
                mkdir: fakeMkdir,
                access: fakeAccess,
            },
        );

        assert.strictEqual(result.nodeCount, 3);
        assert.strictEqual(result.manifestPath, '/artefacts/manifest.json');
        assert.ok(writtenFiles.has('/artefacts/manifest.json'), 'manifest should be written to output dir');

        const written = JSON.parse(writtenFiles.get('/artefacts/manifest.json')!);
        assert.deepStrictEqual(written, manifestFixture);
    });

    it('failed parse → surfaces stderr in the error message', async () => {
        const spawnFn: SpawnFn = () => failureSpawn('Database connection refused');

        await assert.rejects(
            () =>
                runDbtParse(
                    {
                        projectDir: '/dbt-project',
                        profilesDir: '/etc/dbt',
                        outputDir: '/artefacts',
                        dbtBinary: 'dbt',
                    },
                    {
                        spawn: spawnFn,
                        writeFile: fakeWriteFile,
                        readFile: fakeReadFile,
                        mkdir: fakeMkdir,
                        access: fakeAccess,
                    },
                ),
            {
                message: /dbt parse failed with exit code 1.*Database connection refused/,
            },
        );
    });

    it('missing dbt binary → clear error surfaced', async () => {
        const spawnFn: SpawnFn = () => enoentSpawn();

        await assert.rejects(
            () =>
                runDbtParse(
                    {
                        projectDir: '/dbt-project',
                        profilesDir: '/etc/dbt',
                        outputDir: '/artefacts',
                        dbtBinary: '/usr/local/bin/dbt',
                    },
                    {
                        spawn: spawnFn,
                        writeFile: fakeWriteFile,
                        readFile: fakeReadFile,
                        mkdir: fakeMkdir,
                        access: fakeAccess,
                    },
                ),
            {
                message: /dbt binary not found.*\/usr\/local\/bin\/dbt/,
            },
        );
    });

    it('missing profiles.yml → error surfaced before spawning dbt', async () => {
        filesThatExist.delete('/etc/dbt/profiles.yml');

        // spawn should never be called — we track this
        let spawnCalled = false;
        const spawnFn: SpawnFn = () => {
            spawnCalled = true;
            return successSpawn();
        };

        await assert.rejects(
            () =>
                runDbtParse(
                    {
                        projectDir: '/dbt-project',
                        profilesDir: '/etc/dbt',
                        outputDir: '/artefacts',
                        dbtBinary: 'dbt',
                    },
                    {
                        spawn: spawnFn,
                        writeFile: fakeWriteFile,
                        readFile: fakeReadFile,
                        mkdir: fakeMkdir,
                        access: fakeAccess,
                    },
                ),
            {
                message: /profiles\.yml not found/,
            },
        );

        assert.strictEqual(spawnCalled, false, 'spawn should not be called when profiles.yml is missing');
    });
});
