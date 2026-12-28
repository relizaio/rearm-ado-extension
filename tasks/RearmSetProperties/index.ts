import * as tl from 'azure-pipelines-task-lib/task';
import { ToolRunner } from 'azure-pipelines-task-lib/toolrunner';
import { spawnSync } from 'child_process';
import {
    MESSAGES, SetPropertiesVerdict, buildArgs, childEnv, commandLineTooLong, forLog, interpret, isCommitId,
    isCommitTime, isPullRequestBuild, parseIncludeKeys, parseProperties
} from './props';

// Writes this pipeline's repository's custom properties to ReARM with
// `rearm setproperties`. The argv is built element by element with a bare
// ToolRunner (no shell, and no debug listener as tl.tool adds, so no argument
// reaches a debug line); the key secret goes only into the child's environment.
// The CLI runs silent: its stdout JSON echoes every value and is parsed, never
// logged; every outside text the task prints passes forLog.
async function run(): Promise<void> {
    try {
        const rearmApiKey = tl.getInput('rearmApiKey', true)!;
        const rearmApiKeyId = tl.getInput('rearmApiKeyId', true)!;
        const rearmUrl = tl.getInput('rearmUrl', true)!;
        const propertiesInput = tl.getInput('properties', false) || '';
        const includeKeysInput = tl.getInput('includeKeys', false) || '';
        const allowEmpty = tl.getBoolInput('allowEmpty', false);
        const workingDirectory = tl.getPathInput('workingDirectory', false)
            || tl.getVariable('Build.SourcesDirectory')
            || tl.getVariable('System.DefaultWorkingDirectory')
            || process.cwd();
        tl.setSecret(rearmApiKey);

        if (isPullRequestBuild(tl.getVariable('Build.Reason'), tl.getVariable('System.PullRequest.PullRequestId'))) {
            tl.warning(MESSAGES.PR_SKIP);
            tl.setResult(tl.TaskResult.Succeeded, MESSAGES.PR_SKIP);
            return;
        }

        const parsed = parseProperties(propertiesInput);
        if (parsed.error !== null) {
            tl.setResult(tl.TaskResult.Failed, parsed.error);
            return;
        }
        const includeKeys = parseIncludeKeys(includeKeysInput);

        const vcsUri = tl.getVariable('Build.Repository.Uri');
        if (!vcsUri) {
            tl.setResult(tl.TaskResult.Failed, MESSAGES.NO_URI);
            return;
        }
        const sha = tl.getVariable('Build.SourceVersion');
        if (!sha || !isCommitId(sha)) {
            tl.setResult(tl.TaskResult.Failed, MESSAGES.BAD_COMMIT_ID);
            return;
        }

        const git = spawnSync('git', ['show', '-s', '--format=%cI', sha], { cwd: workingDirectory, encoding: 'utf-8' });
        const observedAt = typeof git.stdout === 'string' ? git.stdout.trim() : '';
        if (git.error || git.status !== 0 || !isCommitTime(observedAt)) {
            tl.setResult(tl.TaskResult.Failed, MESSAGES.commitTime(sha, workingDirectory));
            return;
        }

        let rearmPath: string;
        try {
            rearmPath = tl.which('rearm', true);
        } catch {
            tl.setResult(tl.TaskResult.Failed, MESSAGES.NO_CLI);
            return;
        }

        const argv = buildArgs({
            rearmUrl, rearmApiKeyId, vcsUri, observedAt, entries: parsed.entries, includeKeys, allowEmpty
        });
        if (commandLineTooLong(argv, process.platform)) {
            tl.setResult(tl.TaskResult.Failed, MESSAGES.WINDOWS_LENGTH);
            return;
        }

        console.log(forLog(`Repository: ${vcsUri}`));
        console.log(forLog(`Commit ${sha} observed at ${observedAt}`));
        console.log(forLog(`Properties: ${parsed.entries.length} (keys: ${parsed.entries.map(e => e.key).join(', ')})`));
        if (includeKeys.length > 0) {
            console.log(forLog(`Include keys: ${includeKeys.join(', ')}`));
        }
        if (allowEmpty) {
            console.log('Allow empty: true');
        }

        const tool = new ToolRunner(rearmPath);
        tool.arg(argv);
        let out = '';
        let err = '';
        tool.on('stdout', (d: Buffer) => { out += d.toString('utf8'); });
        tool.on('stderr', (d: Buffer) => { err += d.toString('utf8'); });
        const code = await tool.execAsync({
            env: childEnv(process.env, rearmApiKey),
            cwd: workingDirectory,
            silent: true,
            ignoreReturnCode: true
        });

        for (const line of err.split('\n')) {
            const l = line.endsWith('\r') ? line.slice(0, -1) : line;
            if (l.trim() !== '') {
                console.log(forLog(l));
            }
        }

        const r = interpret(code, out, err);
        if (r.verdict === SetPropertiesVerdict.WRITTEN) {
            tl.setResult(tl.TaskResult.Succeeded, r.message);
        } else if (r.verdict === SetPropertiesVerdict.STALE) {
            // setResult writes the one warning issue itself.
            tl.setResult(tl.TaskResult.SucceededWithIssues, r.message);
        } else {
            tl.setResult(tl.TaskResult.Failed, r.message);
        }
    } catch (e: any) {
        tl.setResult(tl.TaskResult.Failed, forLog((e && e.message) || '') || 'Unknown error occurred');
    }
}

run();
