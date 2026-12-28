// Pure functions of the RearmSetProperties task: input parsing, argv and
// environment building, the Windows length guard, the verdict on the CLI's
// result and log neutralisation. Nothing here touches the agent, so the tests
// call these directly.

export enum SetPropertiesVerdict {
    WRITTEN = 'WRITTEN',
    STALE = 'STALE',
    FAILED = 'FAILED',
    CLI_TOO_OLD = 'CLI_TOO_OLD',
    REFUSED_LOCALLY = 'REFUSED_LOCALLY',
    UNEXPECTED = 'UNEXPECTED'
}

export interface PropertyEntry {
    key: string;
    value: string;
    line: number;
}

export const MESSAGES = {
    PR_SKIP: 'Skipped: repository properties are not written from a pull request build.',
    NO_URI: 'Build.Repository.Uri is not available. Nothing was sent.',
    BAD_COMMIT_ID: 'Build.SourceVersion is not a git commit id. Nothing was sent.',
    NO_CLI: 'The ReARM CLI (rearm) is not on PATH: add the RearmCliInstall task before this one. Nothing was sent.',
    WINDOWS_LENGTH: 'The properties make a command line longer than 32000 characters, which a Windows agent cannot start; '
        + 'send fewer or shorter properties (includeKeys). Nothing was sent.',
    STALE: 'Not written: ReARM already holds properties of this repository observed later than this commit '
        + '(written by a run of a newer commit, or by another branch or pipeline holding this key).',
    CLI_TOO_OLD: 'The ReARM CLI on PATH has no setproperties command: this task needs a ReARM CLI release that has it; '
        + 'raise the version RearmCliInstall installs.',
    REFUSED_LOCALLY: 'The ReARM CLI refused the input before sending it (exit code 2); see the setproperties line above. '
        + 'Nothing was sent.',
    lineNotKeyValue: (n: number) => `properties line ${n} must be key=value. Nothing was sent.`,
    lineEmptyKey: (n: number) => `properties line ${n} has an empty key. Nothing was sent.`,
    lineMacro: (n: number) => `properties line ${n} holds $(...), a pipeline variable that is not defined. Nothing was sent.`,
    commitTime: (sha: string, workingDirectory: string) => `Could not read the commit time of ${forLog(sha)} with git in `
        + `${forLog(workingDirectory)}: check out the repository in this job (checkout: self) or set workingDirectory to a `
        + 'directory inside it. Nothing was sent.',
    written: (outcome: string, source: string, repositoryUri: string) => `ReARM repository properties: ${forLog(outcome)}, `
        + `source ${forLog(source)}, repository ${forLog(repositoryUri)}`,
    failed: (error: string) => `ReARM did not write the repository properties: ${forLog(error)}`,
    unexpected: (code: number) => `The ReARM CLI exited with code ${code} without a setproperties result.`
};

// The server's stale refusal (rearm-saas common/PropertyWriteRefusal), as the CLI passes it on in "error".
const STALE_MARKER = 'set of this repository was observed later';
const CLI_TOO_OLD_MARKER = 'unknown command "setproperties"';
const MACRO = /\$\([^()\r\n]*\)/;
const COMMIT_ID = /^[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$/;
const COMMIT_TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(Z|[+-][0-9]{2}:[0-9]{2})$/;
const WINDOWS_COMMAND_LINE_LIMIT = 32000;

// Removes ASCII spaces and tabs at both ends (not other whitespace).
function trimBlank(s: string): string {
    return s.replace(/^[ \t]+/, '').replace(/[ \t]+$/, '');
}

export function parseProperties(text: string): { entries: PropertyEntry[]; error: string | null; } {
    const entries: PropertyEntry[] = [];
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const n = i + 1;
        let line = lines[i];
        if (line.endsWith('\r')) {
            line = line.slice(0, -1);
        }
        const blank = trimBlank(line);
        if (blank === '' || blank.startsWith('#')) {
            continue;
        }
        const eq = line.indexOf('=');
        if (eq < 0) {
            return { entries: [], error: MESSAGES.lineNotKeyValue(n) };
        }
        const key = trimBlank(line.slice(0, eq));
        const value = trimBlank(line.slice(eq + 1));
        if (key === '') {
            return { entries: [], error: MESSAGES.lineEmptyKey(n) };
        }
        if (MACRO.test(key) || MACRO.test(value)) {
            return { entries: [], error: MESSAGES.lineMacro(n) };
        }
        entries.push({ key, value, line: n });
    }
    return { entries, error: null };
}

export function parseIncludeKeys(text: string): string[] {
    const globs: string[] = [];
    for (const piece of text.split(/[\n,]/)) {
        const g = piece.replace(/^[ \t\r]+/, '').replace(/[ \t\r]+$/, '');
        if (g === '' || g.startsWith('#')) {
            continue;
        }
        globs.push(g);
    }
    return globs;
}

export function isCommitId(s: string): boolean {
    return COMMIT_ID.test(s);
}

export function isCommitTime(s: string): boolean {
    return COMMIT_TIME.test(s);
}

export function buildArgs(a: {
    rearmUrl: string; rearmApiKeyId: string; vcsUri: string; observedAt: string;
    entries: PropertyEntry[]; includeKeys: string[]; allowEmpty: boolean;
}): string[] {
    const argv = [
        `--uri=${a.rearmUrl}`,
        `--apikeyid=${a.rearmApiKeyId}`,
        '--auth=key',
        'setproperties',
        `--vcsuri=${a.vcsUri}`,
        `--observedat=${a.observedAt}`
    ];
    for (const e of a.entries) {
        argv.push(`--property=${e.key}=${e.value}`);
    }
    for (const g of a.includeKeys) {
        argv.push(`--include-key=${g}`);
    }
    if (a.allowEmpty) {
        argv.push('--allow-empty');
    }
    return argv;
}

// The child's whole environment: the parent's without any REARM_* variable (any
// case), plus the key secret as REARM_APIKEY, so no pipeline variable can change
// whose credential the CLI uses.
export function childEnv(parent: { [name: string]: string | undefined }, apiKey: string): { [name: string]: string } {
    const env: { [name: string]: string } = {};
    for (const name of Object.keys(parent)) {
        const value = parent[name];
        if (value === undefined || /^rearm_/i.test(name)) {
            continue;
        }
        env[name] = value;
    }
    env.REARM_APIKEY = apiKey;
    return env;
}

// CreateProcess limits a command line to 32767 characters; each element costs
// its length plus a space and two quotes, and the margin covers the executable.
export function commandLineTooLong(argv: string[], platform: string): boolean {
    if (platform !== 'win32') {
        return false;
    }
    let total = 0;
    for (const arg of argv) {
        total += arg.length + 3;
    }
    return total > WINDOWS_COMMAND_LINE_LIMIT;
}

function parseJson(stdout: string): any {
    const trimmed = stdout.trim();
    if (trimmed === '') {
        return null;
    }
    try {
        const parsed = JSON.parse(trimmed);
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

export function interpret(exitCode: number, stdout: string, stderr: string): { verdict: SetPropertiesVerdict; message: string; } {
    const json = parseJson(stdout);
    if (exitCode === 0 && json !== null && json.result === 'OK' && typeof json.outcome === 'string'
        && typeof json.source === 'string' && typeof json.repositoryUri === 'string') {
        return { verdict: SetPropertiesVerdict.WRITTEN, message: MESSAGES.written(json.outcome, json.source, json.repositoryUri) };
    }
    if (exitCode === 1 && json !== null && json.result === 'FAILED') {
        const error = typeof json.error === 'string' ? json.error : '';
        if (error.includes(STALE_MARKER)) {
            return { verdict: SetPropertiesVerdict.STALE, message: MESSAGES.STALE };
        }
        return { verdict: SetPropertiesVerdict.FAILED, message: MESSAGES.failed(error) };
    }
    if (exitCode === 1 && json === null && stderr.includes(CLI_TOO_OLD_MARKER)) {
        return { verdict: SetPropertiesVerdict.CLI_TOO_OLD, message: MESSAGES.CLI_TOO_OLD };
    }
    if (exitCode === 2) {
        return { verdict: SetPropertiesVerdict.REFUSED_LOCALLY, message: MESSAGES.REFUSED_LOCALLY };
    }
    return { verdict: SetPropertiesVerdict.UNEXPECTED, message: MESSAGES.unexpected(exitCode) };
}

// Makes outside text safe for one log line: control characters become '?', and
// every '#' followed by '#' becomes '#~', so no '##vso[' (or '##[') survives.
export function forLog(s: string): string {
    return s.replace(/[\u0000-\u001f\u007f]/g, '?').replace(/#(?=#)/g, '#~');
}

export function isPullRequestBuild(reason: string | undefined, prId: string | undefined): boolean {
    return reason === 'PullRequest' || (typeof prId === 'string' && prId !== '');
}
