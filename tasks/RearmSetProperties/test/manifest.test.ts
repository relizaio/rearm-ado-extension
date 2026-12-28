// Repository files: versions in lockstep, the manifest entry, the unchanged CLI
// pin of RearmCliInstall, plain ASCII.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';

const TASK_DIR = path.join(__dirname, '..');
const ROOT = path.join(TASK_DIR, '..', '..');
const TASKS = ['RearmCliInstall', 'RearmReleaseInitialize', 'RearmReleaseFinalize', 'RearmAddMultiRelease', 'RearmSetProperties'];
const VERSION = '1.8.0';

function readJson(...parts: string[]): any {
    return JSON.parse(fs.readFileSync(path.join(ROOT, ...parts), 'utf-8'));
}

test('T-1240 every version is 1.8.0', () => {
    assert.equal(readJson('package.json').version, VERSION);
    const rootLock = readJson('package-lock.json');
    assert.equal(rootLock.version, VERSION);
    assert.equal(rootLock.packages[''].version, VERSION);
    assert.equal(readJson('vss-extension.json').version, VERSION);
    for (const t of TASKS) {
        assert.equal(readJson('tasks', t, 'package.json').version, VERSION, t);
        const lock = readJson('tasks', t, 'package-lock.json');
        assert.equal(lock.version, VERSION, t);
        assert.equal(lock.packages[''].version, VERSION, t);
        const v = readJson('tasks', t, 'task.json').version;
        assert.equal(`${v.Major}.${v.Minor}.${v.Patch}`, VERSION, t);
    }
});

test('T-1241 the manifest and task.json of RearmSetProperties', () => {
    const ext = readJson('vss-extension.json');
    assert.ok(ext.files.some((f: any) => f.path === 'tasks/RearmSetProperties'));
    const contributions = ext.contributions.filter((c: any) => c.id === 'rearm-set-properties');
    assert.equal(contributions.length, 1);
    assert.deepEqual(contributions[0], {
        id: 'rearm-set-properties',
        type: 'ms.vss-distributed-task.task',
        targets: ['ms.vss-distributed-task.tasks'],
        properties: { name: 'tasks/RearmSetProperties' }
    });

    const task = readJson('tasks', 'RearmSetProperties', 'task.json');
    assert.equal(task.id, '5c1e8f3a-9b2d-4e47-a6c1-0d8e2f7b4a93');
    assert.equal(task.name, 'RearmSetProperties');
    assert.deepEqual(task.inputs.map((i: any) => [i.name, i.type, i.required]), [
        ['rearmApiKey', 'string', true],
        ['rearmApiKeyId', 'string', true],
        ['rearmUrl', 'string', true],
        ['properties', 'multiLine', false],
        ['includeKeys', 'multiLine', false],
        ['allowEmpty', 'boolean', false],
        ['workingDirectory', 'filePath', false]
    ]);
    assert.equal(task.inputs.find((i: any) => i.name === 'allowEmpty').defaultValue, 'false');
    assert.deepEqual(Object.keys(task.execution).sort(), ['Node16', 'Node20_1']);
    for (const handler of Object.values(task.execution) as any[]) {
        assert.equal(handler.target, 'index.js');
    }

    const ids = TASKS.map(t => readJson('tasks', t, 'task.json').id);
    assert.equal(new Set(ids).size, TASKS.length);
});

test('T-1242 RearmCliInstall keeps its pinned 26.12.1 and digests', () => {
    const source = fs.readFileSync(path.join(ROOT, 'tasks', 'RearmCliInstall', 'index.ts'), 'utf-8');
    assert.ok(source.includes("const DEFAULT_REARM_CLI_VERSION = '26.12.1';"));
    const digests: [string, string][] = [
        ['darwin-amd64', '859fac71bbececc359c15144e721187f84c36de0519ebb43d16e1e7abf2a95e3'],
        ['darwin-arm64', '872992d7780d296494abd448edfbd457468cd1a2475954c0ac6a8ac80d8fc9bf'],
        ['freebsd-386', '3fc0a77ef7f1aad5ae02142f4bd72db6ef23f06023f6f098406984ff6930c17f'],
        ['freebsd-amd64', '665e02151835acf8183721892c4073d917977145cc5d02e5fd19801212f683ed'],
        ['freebsd-arm', 'c5402758622a4a277e85dc9c9b978a153ed5161392b66934260c2fb0e3684d41'],
        ['linux-386', '1e427262a058aaccca0024e3485cdeff321af062d8a2f51d6d3c27589c360076'],
        ['linux-amd64', '943454b7924cafe4302d3f1257490c22cb434a1f9b881fb3ceb1956f573d9a37'],
        ['linux-arm', 'ad0caabb51f3a3916e5f013b1e33a924a9daf69b837a94839d24b13fd14c114b'],
        ['linux-arm64', '5d07af31a6bfd4ac3eb31d64e53e472cd06dbe0e37a0e35f572e61f9971536fc'],
        ['openbsd-386', '6416775fb4257a5f41d1a7a8e749ada995f45bd105ffc3935c010775218dad5c'],
        ['openbsd-amd64', '9b8460be9f92bc418e1f1ed2c87476079c9fe3a4264803630ba1ecaad54692f2'],
        ['solaris-amd64', 'edb5fa6a48d0e00033df21b43d8bfa5951944d9f3817a0de5787407eb4bf5058'],
        ['windows-386', '0c0e3acb7cf6b361485c5c1fa45310a0e84dd50aed784eb8c9ffa7e51c957fed'],
        ['windows-amd64', '4ad8cde44a8553b001f2f1bc5c51848f18bf1a38c869210b83f7ca9eb6d297ea']
    ];
    const found = [...source.matchAll(/'([a-z0-9]+-[a-z0-9]+)': '([0-9a-f]{64})'/g)].map(m => [m[1], m[2]]);
    assert.deepEqual(found, digests);
    const task = readJson('tasks', 'RearmCliInstall', 'task.json');
    assert.equal(task.inputs.find((i: any) => i.name === 'rearmCliVersion').defaultValue, '26.12.1');
});

function filesUnder(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules') {
            continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...filesUnder(full));
        } else if (entry.isFile()) {
            out.push(full);
        }
    }
    return out;
}

// The files this change touches outside the new task: the root files and the
// version files of the other four tasks.
const CHANGED_FILES = [
    'package.json', 'package-lock.json', 'vss-extension.json', 'README.md', 'overview.md',
    ...TASKS.filter(t => t !== 'RearmSetProperties').flatMap(t =>
        ['package.json', 'package-lock.json', 'task.json'].map(f => path.join('tasks', t, f)))
];

test('T-1243 the new task and every changed file are plain ASCII', () => {
    const files = [...filesUnder(TASK_DIR), ...CHANGED_FILES.map(f => path.join(ROOT, f))];
    assert.ok(files.length > 10);
    for (const f of files) {
        const bytes = fs.readFileSync(f);
        const at = bytes.findIndex(b => b > 0x7f);
        assert.equal(at, -1, `${path.relative(ROOT, f)} has a byte above 0x7F at offset ${at}`);
    }
});
