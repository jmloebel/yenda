#!/usr/bin/env node
// Explicit integration evidence: requires a local PHP-FPM binary, never the live server.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, writeFile, chmod, readdir, rm, realpath} from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {startDisposableMariaDB} from './lib/disposable-mariadb.mjs';

const mariaDB = process.argv.includes('--mariadb');
if (process.argv.slice(2).some(arg => arg !== '--mariadb')) throw new Error('Only --mariadb is supported; no existing database paths or DSNs are accepted.');
if (mariaDB && process.getuid?.() === 0) throw new Error('Run disposable MariaDB qualification as a non-root developer, never with sudo.');

const repository = fileURLToPath(new URL('../', import.meta.url));
const root = await mkdtemp(path.join(await realpath(os.tmpdir()), 'yenda-native-worker-'));
const socketPath = path.join(root, 'fpm.sock');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let fpm, database, databaseReport, completed = false, output = '';
const interruption = new AbortController();
const interrupt = signal => {
    process.exitCode = signal === 'SIGINT' ? 130 : 143;
    interruption.abort(new Error('Qualification interrupted; stopping owned services.'));
};
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
async function waitFor(check, timeout = 20000) {
    const end = Date.now() + timeout;
    do { interruption.signal.throwIfAborted(); if (await check()) return; await sleep(50); } while (Date.now() < end);
    throw new Error('Timed out waiting for isolated worker evidence.\n' + output);
}
function record(type, body = Buffer.alloc(0)) {
    const header = Buffer.from([1, type, 0, 1, body.length >> 8, body.length & 255, 0, 0]);
    return Buffer.concat([header, body]);
}
function length(value) {
    if (value < 128) return Buffer.from([value]);
    const bytes = Buffer.alloc(4); bytes.writeUInt32BE((value | 0x80000000) >>> 0); return bytes;
}
async function request() {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({path: socketPath, signal: interruption.signal});
        let pending = Buffer.alloc(0), stdout = '', stderr = '';
        socket.setTimeout(30000, () => socket.destroy(new Error('FPM fixture request timed out.')));
        socket.on('error', reject);
        socket.on('connect', () => {
            const parameters = {GATEWAY_INTERFACE: 'CGI/1.1', REQUEST_METHOD: 'GET', SCRIPT_FILENAME: path.join(repository, 'tests/fixtures/native-worker/fpm.php'),
                SCRIPT_NAME: '/fixture.php', REQUEST_URI: '/fixture.php', SERVER_PROTOCOL: 'HTTP/1.1', SERVER_NAME: 'localhost', SERVER_PORT: '80', REMOTE_ADDR: '127.0.0.1'};
            const pairs = Object.entries(parameters).map(([key, value]) => { const k = Buffer.from(key), v = Buffer.from(value); return Buffer.concat([length(k.length), length(v.length), k, v]); });
            socket.write(Buffer.concat([record(1, Buffer.from([0, 1, 0, 0, 0, 0, 0, 0])), record(4, Buffer.concat(pairs)), record(4), record(5)]));
        });
        socket.on('data', chunk => {
            pending = Buffer.concat([pending, chunk]);
            while (pending.length >= 8) {
                const size = pending.readUInt16BE(4), padding = pending[6];
                if (pending.length < 8 + size + padding) return;
                const type = pending[1], body = pending.subarray(8, 8 + size);
                if (type === 6) stdout += body.toString();
                if (type === 7) stderr += body.toString();
                pending = pending.subarray(8 + size + padding);
                if (type === 3) { socket.end(); resolve({stdout, stderr}); }
            }
        });
    });
}
// Immutable artifact directories are deliberately read-only, including in this disposable fixture.
async function removeFixture(directory) {
    await chmod(directory, 0o700);
    for (const entry of await readdir(directory, {withFileTypes: true})) {
        if (entry.isDirectory()) await removeFixture(path.join(directory, entry.name));
    }
    await rm(directory, {recursive: true, force: true});
}
async function stopFpm() {
    if (!fpm?.pid || fpm.exitCode !== null || fpm.signalCode !== null) return;
    await new Promise(resolve => {
        const timer = setTimeout(() => fpm.kill('SIGKILL'), 3000);
        fpm.once('exit', () => { clearTimeout(timer); resolve(); });
        fpm.kill('SIGTERM');
    });
}
async function startFpm(config) {
    fpm = spawn(process.env.YENDA_TEST_FPM_BINARY || 'php-fpm', ['--nodaemonize', '--fpm-config', config], {cwd: repository, stdio: ['ignore', 'pipe', 'pipe']});
    let bootError;
    fpm.on('error', error => { bootError = error; });
    for (const stream of [fpm.stdout, fpm.stderr]) stream.on('data', bytes => { output = (output + bytes).slice(-16384); });
    await waitFor(async () => {
        if (bootError) throw bootError;
        if (fpm.exitCode !== null) throw new Error('PHP-FPM exited before listening.\n' + output);
        return (await readdir(root)).includes('fpm.sock');
    });
}
async function mediaFingerprint(directory) {
    const entries = [];
    for (const entry of (await readdir(directory, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(directory, entry.name);
        entries.push([entry.name, entry.isDirectory() ? await mediaFingerprint(full) : createHash('sha256').update(await readFile(full)).digest('hex')]);
    }
    return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}
try {
    if (mariaDB) {
        console.error('Qualifying an isolated MariaDB: additive upgrades, fresh registries and refusal paths…');
        database = await startDisposableMariaDB(root, 'php', repository, interruption.signal);
        databaseReport = JSON.parse(await database.run('prepare'));
    }
    const mediaBefore = mariaDB ? await mediaFingerprint(path.join(root, 'live')) : null;
    const config = path.join(root, 'fpm.conf');
    await writeFile(config, `[global]\npid = ${root}/fpm.pid\nerror_log = ${root}/fpm.log\ndaemonize = no\n[fixture]\nlisten = ${socketPath}\npm = static\npm.max_children = 1\ncatch_workers_output = yes\nsecurity.limit_extensions = .php\nenv[YENDA_NATIVE_WORKER_TEST_ROOT] = ${root}\nenv[YENDA_NATIVE_WORKER_DATABASE] = ${mariaDB ? 'mariadb' : 'sqlite'}\nenv[TMPDIR] = ${path.dirname(root)}\nphp_admin_value[sys_temp_dir] = ${path.dirname(root)}\nphp_admin_value[memory_limit] = 512M\n`);
    await startFpm(config);
    const response = await request();
    assert.doesNotMatch(response.stdout, /^Status: [45]/m, response.stdout + response.stderr);
    const body = response.stdout.split('\r\n\r\n').slice(1).join('\r\n\r\n');
    assert.match(body, /^\{/, response.stdout + response.stderr);
    const result = JSON.parse(body);
    assert.equal(result.sapi, 'fpm-fcgi');
    assert.notEqual(result.cli, result.binary);
    assert.equal(result.wrongFpmBinaryRejected, true);
    assert.equal(result.failedPreviewReason, 'publication_preview_worker_unavailable');
    assert.equal(result.exportStarted, true);
    const state = async (kind, id) => JSON.parse(await readFile(path.join(root, kind, id, 'state.json'), 'utf8'));
    await waitFor(async () => (await state('exports', result.exportId)).status === 'complete' && (await state('previews', result.previewId)).status === 'ready');
    const preview = await state('previews', result.previewId);
    const integrity = JSON.parse(await readFile(path.join(root, 'publications/validated', preview.revisionUuid, 'integrity.json'), 'utf8'));
    assert.ok(integrity.artifacts.length > 0);
    for (const [kind, id] of [['exports', result.exportId], ['previews', result.previewId]]) {
        assert.match(await readFile(path.join(root, kind, id, 'worker-started'), 'utf8'), /^[a-f0-9]{32}$/);
    }
    if (database) {
        console.error('First FPM/CLI jobs completed; verifying DML-only access, outage refusal and restart continuity…');
        assert.equal(JSON.parse(await database.run('verify')).dataAndSchemaUnchanged, true);
        await stopFpm();
        await database.stop();
        assert.equal(JSON.parse(await database.run('outage')).outageRefused, true);
        await database.start();
        await startFpm(config);
        const restartedResponse = await request();
        assert.doesNotMatch(restartedResponse.stdout, /^Status: [45]/m);
        const restarted = JSON.parse(restartedResponse.stdout.split('\r\n\r\n').slice(1).join('\r\n\r\n'));
        assert.notEqual(restarted.previewId, result.previewId);
        await waitFor(async () => (await state('exports', restarted.exportId)).status === 'complete' && (await state('previews', restarted.previewId)).status === 'ready');
        assert.deepEqual(await state('previews', result.previewId), preview, 'Restart must not rewrite an earlier completed preview.');
        databaseReport.restart = JSON.parse(await database.run('verify'));
        assert.equal(databaseReport.restart.runtimeDdlRefused, true);
        assert.equal(await mediaFingerprint(path.join(root, 'live')), mediaBefore);
        databaseReport.mediaSha256 = mediaBefore;
        databaseReport.outageRefused = true;
        databaseReport.fpmAndDatabaseRestart = 'new jobs complete; prior completed preview retained';
    }
    completed = true;
    console.log(JSON.stringify({passed: true, runtime: result.sapi, fpmBinary: result.binary, validatedCli: result.cli,
        invalidFpmExecutable: 'rejected with explicit preview worker failure; deliberate retry succeeds',
        export: 'complete', preview: 'ready/private validated artifacts', artifactCount: integrity.artifacts.length,
        database: databaseReport ?? {engine: 'SQLite'},
        scope: mariaDB ? 'Real FPM/CLI and owned socket-only MariaDB, additive installers and Doctrine baseline; synthetic data only. Not Apache, production, browser session or signed Docker qualification.'
            : 'Isolated real FPM to actual Symfony worker commands; disposable SQLite/media. Not Apache, MariaDB or production evidence.'}, null, 2));
} finally {
    await stopFpm();
    await database?.stop();
    if (completed) await removeFixture(root);
    else console.error(`Qualification failed; private synthetic fixture retained for diagnosis: ${root}`);
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
}
