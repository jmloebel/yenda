#!/usr/bin/env node
// Interactive, synthetic-only browser qualification. Never an installation server.
import {mkdtemp, realpath, mkdir, symlink, writeFile, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createEditorBrowserProxy} from './lib/editor-browser-proxy.mjs';

const arguments_ = process.argv.slice(2);
const groupReorder = arguments_.length === 1 && arguments_[0] === '--group-reorder';
if (arguments_.length && !groupReorder) throw new Error('No existing root, origin, database or credentials are accepted. Only --group-reorder is supported.');
if (process.getuid?.() === 0) throw new Error('Run as a non-root developer.');
const repository = fileURLToPath(new URL('../', import.meta.url));
const root = await mkdtemp(path.join(await realpath(tmpdir()), 'yenda-editor-browser-'));
let child, worker, proxy;
const abort = new AbortController();
const interrupt = () => { abort.abort(); child?.kill('SIGTERM'); worker?.kill('SIGTERM'); };
process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
try {
    const allocatePort = async () => {
        const socket = createServer();
        await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
        const port = socket.address().port;
        await new Promise(resolve => socket.close(resolve)); return port;
    };
    const port = await allocatePort(), websocketPort = await allocatePort();
    proxy = await createEditorBrowserProxy({httpPort: port, websocketPort});
    const {origin} = proxy;
    await writeFile(path.join(root, 'runtime.json'), JSON.stringify({profile: 'yenda-editor-browser-v1', origin,
        secret: randomBytes(32).toString('hex'), password: randomBytes(16).toString('hex')}), {mode: 0o600, flag: 'wx'});
    for (const directory of ['app', 'app/var', 'app/var/log', 'media', 'sessions']) await mkdir(path.join(root, directory), {mode: 0o700});
    for (const entry of ['config', 'src', 'vendor', 'migrations', 'resources', 'composer.json']) await symlink(path.join(repository, entry), path.join(root, 'app', entry));
    await promisify(execFile)('php', ['tests/fixtures/editor-browser/state.php', root, groupReorder ? 'prepare-group-reorder' : 'prepare'], {cwd: repository, timeout: 60000, signal: abort.signal});
    child = spawn('php', ['-d', `session.save_path=${root}/sessions`, '-S', `127.0.0.1:${port}`, '-t', 'public', 'tests/fixtures/editor-browser/router.php'], {
        cwd: repository, env: {...process.env, YENDA_EDITOR_BROWSER_ROOT: root}, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output = (output + bytes).slice(-8192); });
    worker = spawn('php', ['tests/fixtures/editor-browser/notification-server.php', root, String(websocketPort)], {
        cwd: repository, env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let workerOutput = '';
    for (const stream of [worker.stdout, worker.stderr]) stream.on('data', bytes => {workerOutput = (workerOutput + bytes).slice(-8192);});
    let startupError;
    const stopped = new Promise(resolve => { child.once('error', error => { startupError = error; resolve(1); }); child.once('exit', resolve); });
    const workerStopped = new Promise(resolve => {worker.once('error', error => {startupError = error; resolve(1);}); worker.once('exit', resolve);});
    const deadline = Date.now() + 30000;
    let ready = false;
    while (Date.now() < deadline && !ready) {
        abort.signal.throwIfAborted();
        if (startupError) throw startupError;
        if (child.exitCode !== null) throw new Error(`Owned PHP server exited: ${output}`);
        if (worker.exitCode !== null) throw new Error(`Owned notification worker exited: ${workerOutput}`);
        ready = workerOutput.includes('websocket listening') && await fetch(origin+'/api/browser/session', {signal: AbortSignal.timeout(2000)}).then(response => response.status === 200, () => false);
        if (!ready) await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!ready) throw new Error('Owned editor fixture did not become ready.');
    console.log(JSON.stringify({origin, fixture: root, credentialsFile: path.join(root, 'runtime.json'),
        username: 'browser_admin', guestUsername: 'browser_guest', researcherUsername: 'browser_user',
        scenario: groupReorder ? 'group-reorder' : 'core-editor',
        groupInstructions: groupReorder ? 'Open Browser research A → Research selection. Its Text and URL can be reordered. Import remains intentionally unsorted.' : 'Research selection is empty; transfer items there before testing reordering. Import cannot be reordered.',
        instructions: 'Use the real app login; no debug bypass. HTTP and real Amp notifications share this origin. Use separate browser profiles for different accounts. Ctrl-C stops only these owned processes. Fixture retained for inspection.',
        entities: JSON.parse(await readFile(path.join(root, 'entities.json'), 'utf8'))}, null, 2));
    const code = await Promise.race([stopped, workerStopped]);
    if (code && !abort.signal.aborted) throw new Error(`Owned PHP server exited (${code}): ${output}`);
} finally {
    await proxy?.close();
    for (const process of [child, worker]) if (process?.pid && process.exitCode === null && process.signalCode === null) {
        await new Promise(resolve => { const timer = setTimeout(() => process.kill('SIGKILL'), 5000); process.once('exit', () => {clearTimeout(timer); resolve();}); process.kill('SIGTERM'); });
    }
    console.error(`Private synthetic fixture retained: ${root}`);
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
}
