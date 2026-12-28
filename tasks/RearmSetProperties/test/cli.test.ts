// Against the real CLI: REARM_CLI_LOCAL_BINARY names a rearm built from
// rearm-cli 2026-12-custom-props at 3bd29c607 or later. Nothing here commits or
// installs a CLI; without the variable every cell is skipped.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { buildArgs, childEnv } from '../props';
import { KEY_ID, KEY_SECRET } from './fixtures';
import { makeGitRepo, result, runTask, tempDir } from './rig';

const binary = process.env.REARM_CLI_LOCAL_BINARY;
const skip = !binary ? 'REARM_CLI_LOCAL_BINARY not set' : process.platform === 'win32';

function cliDir(): string {
    const dir = tempDir('cli');
    fs.symlinkSync(path.resolve(binary!), path.join(dir, 'rearm'));
    return dir;
}

// A port nothing listens on: bound on 127.0.0.1, read, then closed.
async function closedPort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as net.AddressInfo).port;
    await new Promise<void>(resolve => server.close(() => resolve()));
    return port;
}

function sessionHome(): string {
    const home = tempDir('home');
    fs.writeFileSync(path.join(home, '.rearm.yaml'), 'auth: session\n');
    return home;
}

function spawnCli(dir: string, argv: string[], home: string) {
    const env = childEnv({ PATH: process.env.PATH, HOME: home, REARM_AUTH: 'session' }, KEY_SECRET);
    return spawnSync(path.join(dir, 'rearm'), argv, { env, cwd: home, encoding: 'utf-8' });
}

function args(port: number, entries: { key: string; value: string; line: number }[], includeKeys: string[]): string[] {
    return buildArgs({
        rearmUrl: `http://127.0.0.1:${port}`, rearmApiKeyId: KEY_ID, vcsUri: 'dev.azure.com/o/p/_git/r',
        observedAt: '2026-12-26T12:00:00+01:00', entries, includeKeys, allowEmpty: false
    });
}

test('T-1237 the real CLI takes the argv and the key from the environment', { skip }, async () => {
    const dir = cliDir();
    const home = sessionHome();
    const argv = args(await closedPort(),
        [{ key: '-k', value: 'v', line: 1 }, { key: 'team', value: 'a b=c', line: 2 }], ['team', '-k']);
    const first = spawnCli(dir, argv, home);
    assert.equal(first.status, 1, first.stderr);
    const json = JSON.parse(first.stdout);
    assert.equal(json.observedAt, '2026-12-26T11:00:00.000Z');
    assert.deepEqual(json.properties, [{ key: '-k', value: 'v' }, { key: 'team', value: 'a b=c' }]);
    assert.deepEqual(json.includeKeys, ['team', '-k']);
    assert.equal(json.result, 'FAILED');
    assert.ok(json.error.startsWith('the call to ReARM failed: '), json.error);
    assert.ok(json.error.includes('connection refused'), json.error);
    assert.ok(!first.stderr.includes('--apikey'), first.stderr);
    assert.ok(!first.stderr.includes('browser-login'), first.stderr);

    // Control: without --auth=key the config file's auth: session is live.
    const second = spawnCli(dir, argv.filter(a => a !== '--auth=key'), home);
    assert.equal(second.status, 1);
    assert.equal(second.stdout, '');
    assert.equal(second.stderr.trim(), 'Error: no browser-login session on file; run `rearm login`');
});

test('T-1238 the real CLI refuses no entries without allowEmpty', { skip }, async () => {
    const r = spawnCli(cliDir(), args(await closedPort(), [], []), sessionHome());
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trim(), 'setproperties: give --property or --propertiesfile, or --allow-empty alone to clear the set');
});

test('T-1239 the task with the real CLI fails with the CLI error', { skip }, async () => {
    const run = runTask({
        binDir: cliDir(), repo: makeGitRepo(), properties: 'team=a', rearmUrl: `http://127.0.0.1:${await closedPort()}`
    });
    const r = result(run);
    assert.equal(r.result, 'Failed');
    assert.ok(r.message.startsWith('ReARM did not write the repository properties: the call to ReARM failed: '), r.message);
});
