import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
    MESSAGES, SetPropertiesVerdict, buildArgs, childEnv, commandLineTooLong, forLog, interpret, isCommitId,
    isCommitTime, isPullRequestBuild, parseIncludeKeys, parseProperties
} from '../props';
import { COMMIT_DATE, KEY_ID, KEY_SECRET, STALE_ERROR, failedJson, okJson } from './fixtures';

const STALE_TEXT = 'Not written: ReARM already holds properties of this repository observed later than this commit '
    + '(written by a run of a newer commit, or by another branch or pipeline holding this key).';

test('T-1201 parses one property per line', () => {
    assert.deepEqual(parseProperties('team=a\ntier=gold'), {
        entries: [{ key: 'team', value: 'a', line: 1 }, { key: 'tier', value: 'gold', line: 2 }], error: null
    });
});

test('T-1202 removes the CR of CRLF lines', () => {
    const r = parseProperties('team=a\r\ntier=gold\r\n');
    assert.deepEqual(r, { entries: [{ key: 'team', value: 'a', line: 1 }, { key: 'tier', value: 'gold', line: 2 }], error: null });
    for (const e of r.entries) {
        assert.ok(!e.value.includes('\r'));
    }
});

test('T-1203 skips blank and comment lines and keeps physical line numbers', () => {
    assert.deepEqual(parseProperties('\n   \n\t\n# c\n  # d\nteam=a\n'), {
        entries: [{ key: 'team', value: 'a', line: 6 }], error: null
    });
});

test('T-1204 splits at the first =', () => {
    assert.deepEqual(parseProperties('url=a=b=c').entries, [{ key: 'url', value: 'a=b=c', line: 1 }]);
    assert.deepEqual(parseProperties('q==x').entries, [{ key: 'q', value: '=x', line: 1 }]);
});

test('T-1205 trims spaces and tabs around key and value', () => {
    assert.deepEqual(parseProperties('  team =  a b  \t').entries, [{ key: 'team', value: 'a b', line: 1 }]);
});

test('T-1206 keeps repeated keys and exact duplicates in order', () => {
    assert.deepEqual(parseProperties('env=dev\nenv=prod\nenv=dev').entries, [
        { key: 'env', value: 'dev', line: 1 }, { key: 'env', value: 'prod', line: 2 }, { key: 'env', value: 'dev', line: 3 }
    ]);
});

test('T-1207 refuses a line without = or with an empty key by line number only', () => {
    const cases: [string, string][] = [
        ['team=a\n\nnoequals-SECRETV', 'properties line 3 must be key=value. Nothing was sent.'],
        ['=v', 'properties line 1 has an empty key. Nothing was sent.'],
        [' \t= v', 'properties line 1 has an empty key. Nothing was sent.'],
        ['a=b\nc', 'properties line 2 must be key=value. Nothing was sent.']
    ];
    for (const [input, error] of cases) {
        const r = parseProperties(input);
        assert.deepEqual(r, { entries: [], error });
        assert.ok(!r.error!.includes('SECRETV'));
    }
});

test('T-1208 refuses an unexpanded macro in key or value', () => {
    const refused = 'properties line 1 holds $(...), a pipeline variable that is not defined. Nothing was sent.';
    for (const input of ['team=$(rearmTeam)', '$(k)=v', 'a=$()', 'a=x$(y.z)w']) {
        assert.deepEqual(parseProperties(input), { entries: [], error: refused }, input);
    }
    assert.deepEqual(parseProperties('a=$5'), { entries: [{ key: 'a', value: '$5', line: 1 }], error: null });
    assert.deepEqual(parseProperties('a=$(b'), { entries: [{ key: 'a', value: '$(b', line: 1 }], error: null });
});

test('T-1209 an empty input gives no entries and no error', () => {
    assert.deepEqual(parseProperties(''), { entries: [], error: null });
    assert.deepEqual(parseProperties('# only\n\n'), { entries: [], error: null });
});

test('T-1210 a line starting with # is a comment', () => {
    assert.deepEqual(parseProperties('#team=a\nteam=b'), { entries: [{ key: 'team', value: 'b', line: 2 }], error: null });
});

test('T-1211 includeKeys splits on LF and commas', () => {
    assert.deepEqual(parseIncludeKeys('team\n tier , env*\r\n#x\n,,\n'), ['team', 'tier', 'env*']);
});

test('T-1212 buildArgs builds the elements in order', () => {
    const base = {
        rearmUrl: 'U', rearmApiKeyId: KEY_ID, vcsUri: 'V', observedAt: COMMIT_DATE,
        entries: [
            { key: '-k', value: 'v', line: 1 }, { key: 'team', value: 'a b=c', line: 2 },
            { key: 'x', value: '; rm -rf / "q"', line: 3 }
        ],
        includeKeys: ['team', '-k']
    };
    const expected = ['--uri=U', '--apikeyid=K-ID-1', '--auth=key', 'setproperties', '--vcsuri=V',
        '--observedat=2026-12-20T10:00:00+02:00', '--property=-k=v', '--property=team=a b=c',
        '--property=x=; rm -rf / "q"', '--include-key=team', '--include-key=-k'];
    assert.deepEqual(buildArgs({ ...base, allowEmpty: true }), [...expected, '--allow-empty']);
    assert.deepEqual(buildArgs({ ...base, allowEmpty: false }), expected);
});

test('T-1213 childEnv drops every REARM_ variable and sets REARM_APIKEY', () => {
    const env = childEnv({
        PATH: '/bin', HTTPS_PROXY: 'p', REARM_AUTH: 'session', REARM_API_KEY: 'other', REARM_APIKEYID: 'x',
        rearm_component: 'c', Rearm_Uri: 'u', REARM_ORG: 'o', NOT_REARM: 'n', U: undefined
    }, KEY_SECRET);
    assert.deepEqual(env, { PATH: '/bin', HTTPS_PROXY: 'p', NOT_REARM: 'n', REARM_APIKEY: 'K-SECRET-1' });
});

test('T-1214 commandLineTooLong only on win32 above 32000', () => {
    const long = Array.from({ length: 100 }, () => 'x'.repeat(400));
    const short = Array.from({ length: 10 }, () => '--a=b');
    assert.equal(commandLineTooLong(long, 'win32'), true);
    assert.equal(commandLineTooLong(long, 'linux'), false);
    assert.equal(commandLineTooLong(short, 'win32'), false);
});

test('T-1215 isCommitId', () => {
    const hex40 = '0123456789abcdef0123456789abcdef01234567';
    assert.equal(isCommitId(hex40), true);
    assert.equal(isCommitId(hex40 + '0123456789abcdef01234567'), true);
    assert.equal(isCommitId(hex40.toUpperCase()), true);
    assert.equal(isCommitId(hex40.slice(1)), false);
    assert.equal(isCommitId(hex40 + 'a'), false);
    assert.equal(isCommitId('--output=x'), false);
    assert.equal(isCommitId('HEAD'), false);
    assert.equal(isCommitId(''), false);
});

test('T-1216 isCommitTime', () => {
    assert.equal(isCommitTime('2026-12-20T10:00:00+02:00'), true);
    assert.equal(isCommitTime('2026-12-20T08:00:00Z'), true);
    assert.equal(isCommitTime('2026-12-20 10:00:00 +0200'), false);
    assert.equal(isCommitTime('2026-12-20T10:00:00'), false);
    assert.equal(isCommitTime('x'), false);
    assert.equal(isCommitTime(''), false);
});

test('T-1217 interpret: written', () => {
    assert.deepEqual(interpret(0, okJson(), ''), {
        verdict: SetPropertiesVerdict.WRITTEN,
        message: 'ReARM repository properties: CHANGED, source CI_KEY, repository dev.azure.com/acme/web/_git/shop'
    });
});

test('T-1218 interpret: stale', () => {
    assert.deepEqual(interpret(1, failedJson(STALE_ERROR), ''), { verdict: SetPropertiesVerdict.STALE, message: STALE_TEXT });
    assert.equal(MESSAGES.STALE, STALE_TEXT);
});

test('T-1219 interpret: failed, error passed through forLog', () => {
    assert.deepEqual(interpret(1, failedJson('ReARM answered Not authorized: x ##vso[task.setvariable variable=A]b'), ''), {
        verdict: SetPropertiesVerdict.FAILED,
        message: 'ReARM did not write the repository properties: ReARM answered Not authorized: x '
            + '#~#vso[task.setvariable variable=A]b'
    });
});

test('T-1220 interpret: CLI too old', () => {
    assert.deepEqual(interpret(1, '', 'Error: unknown command "setproperties" for "rearm"\n'), {
        verdict: SetPropertiesVerdict.CLI_TOO_OLD,
        message: 'The ReARM CLI on PATH has no setproperties command: this task needs a ReARM CLI release that has it; '
            + 'raise the version RearmCliInstall installs.'
    });
});

test('T-1221 interpret: refused locally', () => {
    assert.deepEqual(interpret(2, '', 'setproperties: --property #1 has an empty key\n'), {
        verdict: SetPropertiesVerdict.REFUSED_LOCALLY,
        message: 'The ReARM CLI refused the input before sending it (exit code 2); see the setproperties line above. '
            + 'Nothing was sent.'
    });
});

test('T-1222 interpret: unexpected', () => {
    const cases: [number, string, string][] = [
        [0, 'not json', ''], [0, failedJson('x'), ''], [1, '', 'boom'], [3, okJson(), '']
    ];
    for (const [code, stdout, stderr] of cases) {
        assert.deepEqual(interpret(code, stdout, stderr), {
            verdict: SetPropertiesVerdict.UNEXPECTED,
            message: `The ReARM CLI exited with code ${code} without a setproperties result.`
        });
    }
});

test('T-1223 forLog breaks ## and replaces control characters', () => {
    assert.equal(forLog('a##vso[x]b'), 'a#~#vso[x]b');
    assert.equal(forLog('###'), '#~#~#');
    assert.equal(forLog('a\rb\nc\u0007d\u007fe'), 'a?b?c?d?e');
    assert.equal(forLog('# a #'), '# a #');
});

test('T-1224 isPullRequestBuild', () => {
    assert.equal(isPullRequestBuild('PullRequest', undefined), true);
    assert.equal(isPullRequestBuild('IndividualCI', '17'), true);
    assert.equal(isPullRequestBuild('IndividualCI', ''), false);
    assert.equal(isPullRequestBuild('Manual', undefined), false);
});
