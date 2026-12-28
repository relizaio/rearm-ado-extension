// The process rig of the design's 4.2: the compiled index.js runs as a child
// with INPUT_* and agent variables in its environment, and a fake (or the real)
// rearm on PATH. No ADO agent and no MockTestRunner.
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { COMMIT_DATE, KEY_ID, KEY_SECRET, VCS_URI } from './fixtures';

export const TASK_SCRIPT = path.join(__dirname, '..', 'index.js');

const FAKE_REARM = `#!/usr/bin/env node
const fs = require('fs');
const env = {};
for (const name of Object.keys(process.env)) {
    if (/^(rearm_|input_|secret_)/i.test(name)) {
        env[name] = process.env[name];
    }
}
fs.appendFileSync(process.env.FAKE_REARM_RECORD, JSON.stringify({ argv: process.argv.slice(2), env }) + '\\n');
if (process.env.FAKE_REARM_STDOUT) {
    process.stdout.write(fs.readFileSync(process.env.FAKE_REARM_STDOUT));
}
if (process.env.FAKE_REARM_STDERR) {
    process.stderr.write(fs.readFileSync(process.env.FAKE_REARM_STDERR));
}
process.exitCode = Number(process.env.FAKE_REARM_EXIT || '0');
`;

const created: string[] = [];
process.on('exit', () => {
    for (const dir of created) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// A fresh temporary directory, removed when the test process exits.
export function tempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rearm-set-properties-${prefix}-`));
    created.push(dir);
    return dir;
}

// A git repository with one empty commit dated COMMIT_DATE; returns its dir and HEAD.
export function makeGitRepo(): { dir: string; head: string; } {
    const dir = tempDir('git');
    const gitEnv = {
        ...process.env, GIT_COMMITTER_DATE: COMMIT_DATE, GIT_AUTHOR_DATE: COMMIT_DATE,
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'
    };
    const git = (args: string[]) => {
        const r = spawnSync('git', args, { cwd: dir, env: gitEnv, encoding: 'utf-8' });
        if (r.status !== 0) {
            throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
        }
        return r.stdout.trim();
    };
    git(['init', '-q']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '--allow-empty', '-m', 'c']);
    const shown = git(['show', '-s', '--format=%cI', 'HEAD']);
    if (shown !== COMMIT_DATE) {
        throw new Error(`unexpected commit date ${shown}`);
    }
    return { dir, head: git(['rev-parse', 'HEAD']) };
}

// A directory holding an executable fake rearm.
export function makeFakeRearmDir(): string {
    const dir = tempDir('bin');
    const file = path.join(dir, 'rearm');
    fs.writeFileSync(file, FAKE_REARM);
    fs.chmodSync(file, 0o755);
    return dir;
}

export interface FakeOutput {
    stdout?: string;
    stderr?: string;
    exit?: number;
}

export interface TaskRun {
    stdout: string;
    lines: string[];
    records: { argv: string[]; env: { [name: string]: string } }[] | null;
    recordFile: string;
}

export interface RigOptions {
    binDir: string | null;
    repo: { dir: string; head: string; };
    properties?: string;
    includeKeys?: string;
    allowEmpty?: string;
    rearmUrl?: string;
    fake?: FakeOutput;
    // Variables added to (or, with undefined, removed from) the task's environment.
    extraEnv?: { [name: string]: string | undefined };
}

export function runTask(o: RigOptions): TaskRun {
    const work = tempDir('run');
    const recordFile = path.join(work, 'record.jsonl');
    const pathDirs = [path.dirname(process.execPath), '/usr/bin', '/bin'];
    if (o.binDir !== null) {
        pathDirs.unshift(o.binDir);
    }
    const env: { [name: string]: string | undefined } = {
        PATH: pathDirs.join(':'),
        HOME: work,
        AGENT_TEMPDIRECTORY: work,
        INPUT_REARMAPIKEY: KEY_SECRET,
        INPUT_REARMAPIKEYID: KEY_ID,
        INPUT_REARMURL: o.rearmUrl || 'http://127.0.0.1:9',
        INPUT_PROPERTIES: o.properties || '',
        INPUT_INCLUDEKEYS: o.includeKeys || '',
        INPUT_ALLOWEMPTY: o.allowEmpty || 'false',
        INPUT_WORKINGDIRECTORY: o.repo.dir,
        BUILD_REPOSITORY_URI: VCS_URI,
        BUILD_SOURCEVERSION: o.repo.head,
        BUILD_REASON: 'IndividualCI',
        DISTRIBUTEDTASK_TASKS_NODE_SKIPDEBUGLOGSWHENDEBUGMODEOFF: 'true',
        FAKE_REARM_RECORD: recordFile,
        FAKE_REARM_EXIT: String(o.fake?.exit ?? 0)
    };
    if (o.fake?.stdout !== undefined) {
        env.FAKE_REARM_STDOUT = path.join(work, 'fake.stdout');
        fs.writeFileSync(env.FAKE_REARM_STDOUT, o.fake.stdout);
    }
    if (o.fake?.stderr !== undefined) {
        env.FAKE_REARM_STDERR = path.join(work, 'fake.stderr');
        fs.writeFileSync(env.FAKE_REARM_STDERR, o.fake.stderr);
    }
    for (const [name, value] of Object.entries(o.extraEnv || {})) {
        env[name] = value;
    }
    const clean: { [name: string]: string } = {};
    for (const [name, value] of Object.entries(env)) {
        if (value !== undefined) {
            clean[name] = value;
        }
    }
    const r = spawnSync(process.execPath, [TASK_SCRIPT], { env: clean, cwd: work, encoding: 'utf-8' });
    const stdout = r.stdout || '';
    const records = fs.existsSync(recordFile)
        ? fs.readFileSync(recordFile, 'utf-8').split('\n').filter(l => l !== '').map(l => JSON.parse(l))
        : null;
    return { stdout, lines: stdout.split(/\r?\n/), records, recordFile };
}

// Logging-command data unescaped as taskcommand.js escapes it.
export function unescapeData(s: string): string {
    return s.replace(/%0D/g, '\r').replace(/%0A/g, '\n').replace(/%AZP25/g, '%');
}

const COMPLETE = /^##vso\[task\.complete result=([A-Za-z]+);\](.*)$/;
const WARNING = '##vso[task.issue type=warning;source=TaskInternal;]';

export function result(run: TaskRun): { result: string; message: string; } {
    const found = run.lines.map(l => COMPLETE.exec(l)).filter(m => m !== null) as RegExpExecArray[];
    if (found.length !== 1) {
        throw new Error(`expected one task.complete line, got ${found.length}:\n${run.stdout}`);
    }
    return { result: found[0][1], message: unescapeData(found[0][2]) };
}

export function warnings(run: TaskRun): string[] {
    return run.lines.filter(l => l.startsWith(WARNING)).map(l => unescapeData(l.slice(WARNING.length)));
}
