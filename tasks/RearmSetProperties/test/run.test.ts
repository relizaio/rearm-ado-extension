import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { MESSAGES } from '../props';
import { COMMIT_DATE, KEY_SECRET, STALE_ERROR, failedJson, okJson } from './fixtures';
import { makeFakeRearmDir, makeGitRepo, result, runTask, tempDir, warnings } from './rig';

const skip = process.platform === 'win32';
const SKIP_DEBUG_LINES = [
    '##vso[task.debug]system.debug=undefined',
    '##vso[task.debug]DistributedTask.Tasks.Node.SkipDebugLogsWhenDebugModeOff=true'
];
const WRITTEN_TEXT = 'ReARM repository properties: CHANGED, source CI_KEY, repository dev.azure.com/acme/web/_git/shop';

test('T-1225 sends the argv and environment of the design and logs no value', { skip }, () => {
    const repo = makeGitRepo();
    const run = runTask({
        binDir: makeFakeRearmDir(), repo, properties: 'team=a\ntier=G-VALUE-77', includeKeys: 'team,tier',
        allowEmpty: 'false', fake: { stdout: okJson(), exit: 0 },
        extraEnv: { REARM_AUTH: 'session', REARM_API_KEY: 'other', rearm_component: 'c' }
    });
    assert.ok(run.records !== null && run.records.length === 1, run.stdout);
    const rec = run.records![0];
    assert.deepEqual(rec.argv, [
        '--uri=http://127.0.0.1:9', '--apikeyid=K-ID-1', '--auth=key', 'setproperties',
        '--vcsuri=https://acme@dev.azure.com/acme/web/_git/shop', `--observedat=${COMMIT_DATE}`,
        '--property=team=a', '--property=tier=G-VALUE-77', '--include-key=team', '--include-key=tier'
    ]);
    assert.deepEqual(rec.env, { REARM_APIKEY: KEY_SECRET });
    assert.ok(rec.argv.every(a => !a.includes(KEY_SECRET)));
    assert.deepEqual(result(run), { result: 'Succeeded', message: WRITTEN_TEXT });
    assert.ok(run.stdout.includes('Properties: 2 (keys: team, tier)'), run.stdout);
    assert.ok(!run.stdout.includes('G-VALUE-77'), run.stdout);
    assert.ok(!run.stdout.includes('[command]'), run.stdout);
    const withKey = run.lines.filter(l => l.includes(KEY_SECRET));
    assert.deepEqual(withKey, [`##vso[task.setsecret]${KEY_SECRET}`]);
    assert.deepEqual(run.lines.filter(l => l.startsWith('##vso[task.debug]')), SKIP_DEBUG_LINES);
});

test('T-1226 allowEmpty adds --allow-empty last, no include key', { skip }, () => {
    const run = runTask({
        binDir: makeFakeRearmDir(), repo: makeGitRepo(), properties: 'team=a', allowEmpty: 'true',
        fake: { stdout: okJson(), exit: 0 }
    });
    const argv = run.records![0].argv;
    assert.deepEqual(argv.slice(-2), ['--property=team=a', '--allow-empty']);
    assert.ok(argv.every(a => !a.startsWith('--include-key=')));
});

test('T-1227 empty properties with allowEmpty sends no --property', { skip }, () => {
    const run = runTask({
        binDir: makeFakeRearmDir(), repo: makeGitRepo(), properties: '', allowEmpty: 'true',
        fake: { stdout: okJson(), exit: 0 }
    });
    const argv = run.records![0].argv;
    assert.deepEqual(argv.slice(-2), [`--observedat=${COMMIT_DATE}`, '--allow-empty']);
    assert.ok(argv.every(a => !a.startsWith('--property=')));
});

test('T-1228 a pull request build is skipped with one warning', { skip }, () => {
    const variants: { [name: string]: string }[] = [
        { BUILD_REASON: 'PullRequest' },
        { BUILD_REASON: 'IndividualCI', SYSTEM_PULLREQUEST_PULLREQUESTID: '17' }
    ];
    for (const extraEnv of variants) {
        const run = runTask({
            binDir: makeFakeRearmDir(), repo: makeGitRepo(), properties: 'team=a',
            fake: { stdout: okJson(), exit: 0 }, extraEnv
        });
        assert.equal(run.records, null);
        assert.ok(!fs.existsSync(run.recordFile));
        assert.deepEqual(result(run), { result: 'Succeeded', message: MESSAGES.PR_SKIP });
        assert.deepEqual(warnings(run), [MESSAGES.PR_SKIP]);
    }
});

test('T-1229 a bad properties line fails before the run', { skip }, () => {
    const run = runTask({ binDir: makeFakeRearmDir(), repo: makeGitRepo(), properties: 'team=a\nnoequals' });
    assert.equal(run.records, null);
    assert.deepEqual(result(run), { result: 'Failed', message: 'properties line 2 must be key=value. Nothing was sent.' });
});

test('T-1230 a working directory outside a checkout fails with the commit-time text', { skip }, () => {
    const repo = makeGitRepo();
    const empty = tempDir('empty');
    const run = runTask({
        binDir: makeFakeRearmDir(), repo: { dir: empty, head: repo.head }, properties: 'team=a',
        fake: { stdout: okJson(), exit: 0 }
    });
    assert.equal(run.records, null);
    assert.deepEqual(result(run), {
        result: 'Failed',
        message: `Could not read the commit time of ${repo.head} with git in ${empty}: check out the repository in this `
            + 'job (checkout: self) or set workingDirectory to a directory inside it. Nothing was sent.'
    });
});

test('T-1231 a bad commit id or a missing uri fails before the run', { skip }, () => {
    const out = path.join(tempDir('out'), 'x');
    const bad = runTask({
        binDir: makeFakeRearmDir(), repo: makeGitRepo(), properties: 'team=a',
        extraEnv: { BUILD_SOURCEVERSION: `--output=${out}` }
    });
    assert.equal(bad.records, null);
    assert.deepEqual(result(bad), { result: 'Failed', message: 'Build.SourceVersion is not a git commit id. Nothing was sent.' });
    assert.ok(!fs.existsSync(out));
    const noUri = runTask({
        binDir: makeFakeRearmDir(), repo: makeGitRepo(), properties: 'team=a',
        extraEnv: { BUILD_REPOSITORY_URI: undefined }
    });
    assert.equal(noUri.records, null);
    assert.deepEqual(result(noUri), { result: 'Failed', message: 'Build.Repository.Uri is not available. Nothing was sent.' });
});

test('T-1232 a stale refusal succeeds with issues and one warning', { skip }, () => {
    const run = runTask({
        binDir: makeFakeRearmDir(), repo: makeGitRepo(), properties: 'team=a',
        fake: { stdout: failedJson(STALE_ERROR), exit: 1 }
    });
    assert.deepEqual(result(run), { result: 'SucceededWithIssues', message: MESSAGES.STALE });
    assert.deepEqual(warnings(run), [MESSAGES.STALE]);
});

test('T-1233 no logging command from a value, the JSON, stderr or the error', { skip }, () => {
    const value = '##vso[task.prependpath]/tmp/evil';
    const run = runTask({
        binDir: makeFakeRearmDir(), repo: makeGitRepo(), properties: `p=${value}`,
        fake: {
            stdout: failedJson('e ##vso[task.complete result=Succeeded;]done', [{ key: 'p', value }]),
            stderr: 'setproperties: x ##vso[task.setvariable variable=A]b\n',
            exit: 1
        }
    });
    assert.equal(run.records!.length, 1);
    assert.ok(!run.stdout.includes('##vso[task.prependpath'), run.stdout);
    assert.ok(!run.stdout.includes('##vso[task.setvariable'), run.stdout);
    assert.equal(run.lines.filter(l => l.includes('##vso[task.complete')).length, 1, run.stdout);
    assert.equal(result(run).result, 'Failed');
    assert.ok(run.stdout.includes('setproperties: x #~#vso[task.setvariable variable=A]b'), run.stdout);
});

test('T-1234 a CLI without setproperties fails as too old', { skip }, () => {
    const run = runTask({
        binDir: makeFakeRearmDir(), repo: makeGitRepo(), properties: 'team=a',
        fake: { stderr: 'Error: unknown command "setproperties" for "rearm"\n', exit: 1 }
    });
    assert.deepEqual(result(run), { result: 'Failed', message: MESSAGES.CLI_TOO_OLD });
});

test('T-1235 a local refusal fails and shows the CLI line', { skip }, () => {
    const line = 'setproperties: --include-key "x" is not a valid pattern';
    const run = runTask({
        binDir: makeFakeRearmDir(), repo: makeGitRepo(), properties: 'team=a',
        fake: { stderr: `${line}\n`, exit: 2 }
    });
    assert.deepEqual(result(run), { result: 'Failed', message: MESSAGES.REFUSED_LOCALLY });
    assert.ok(run.lines.includes(line), run.stdout);
});

test('T-1236 no rearm on PATH fails with the not-found text', { skip }, () => {
    const run = runTask({ binDir: null, repo: makeGitRepo(), properties: 'team=a' });
    assert.deepEqual(result(run), { result: 'Failed', message: MESSAGES.NO_CLI });
});

test('T-1245 with debug lines on, only getInput lines carry a value or the key', { skip }, () => {
    const run = runTask({
        binDir: makeFakeRearmDir(), repo: makeGitRepo(), properties: 'team=a\ntier=G-VALUE-77',
        fake: { stdout: okJson(), exit: 0 },
        extraEnv: { DISTRIBUTEDTASK_TASKS_NODE_SKIPDEBUGLOGSWHENDEBUGMODEOFF: undefined, SYSTEM_DEBUG: 'true' }
    });
    assert.equal(result(run).result, 'Succeeded');
    const withValue = run.lines.filter(l => l.includes('G-VALUE-77'));
    assert.equal(withValue.length, 1, run.stdout);
    assert.ok(withValue[0].startsWith('##vso[task.debug]properties='), withValue[0]);
    assert.deepEqual(run.lines.filter(l => l.includes(KEY_SECRET)),
        [`##vso[task.debug]rearmApiKey=${KEY_SECRET}`, `##vso[task.setsecret]${KEY_SECRET}`]);
    for (const l of run.lines) {
        assert.ok(!l.includes('--property=') && !l.includes('--apikeyid=') && !l.includes('toolRunner'), l);
    }
});

