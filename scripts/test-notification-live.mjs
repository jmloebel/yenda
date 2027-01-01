#!/usr/bin/env node
// Real HTTP sessions + production Amp worker, entirely disposable and loopback.
import assert from 'node:assert/strict';
import {mkdtemp, realpath, mkdir, symlink, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {request as httpRequest} from 'node:http';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import YLServiceManager from '../public/js/YLServiceManager.js';
import YLProject from '../public/js/model/YLProject.js';
import {createEditorBrowserProxy} from './lib/editor-browser-proxy.mjs';

if (process.argv.length !== 2) throw new Error('No installation arguments are accepted.');
if (process.getuid?.() === 0) throw new Error('Run as a non-root developer.');
const repository = fileURLToPath(new URL('../', import.meta.url));
const root = await mkdtemp(path.join(await realpath(tmpdir()), 'yenda-editor-browser-'));
const run = promisify(execFile), children = [], sockets = [], managers = [];
let gateway;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const abort = new AbortController();
const interrupt = () => abort.abort();
process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
const timeout = setTimeout(interrupt, 60000);
async function until(check, description, ms = 6000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        abort.signal.throwIfAborted();
        if (await check()) return;
        await pause(30);
    }
    throw new Error(`Timed out: ${description}`);
}
async function port() {
    const socket = createServer();
    await new Promise((resolve, reject) => {socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve);});
    const value = socket.address().port; await new Promise(resolve => socket.close(resolve)); return value;
}
function launch(args, env = {}) {
    const child = spawn('php', args, {cwd: repository, env: {...process.env, ...env}, stdio: ['ignore', 'pipe', 'pipe']});
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => {output = (output + bytes).slice(-8192);});
    let failure; child.on('error', error => {failure = error;});
    const record = {child, ended: new Promise(resolve => {child.once('exit', resolve); child.once('error', resolve);}), check() {
        if (failure) throw failure;
        if (child.exitCode !== null) throw new Error(`Owned fixture process failed: ${output}`);
        return output;
    }};
    children.push(record); return record;
}
async function stop({child, ended}) {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
        const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
        child.kill('SIGTERM'); await ended; clearTimeout(kill);
    }
}
try {
    const httpPort = await port(), wsPort = await port();
    gateway = await createEditorBrowserProxy({httpPort, websocketPort: wsPort});
    const {origin} = gateway;
    const password = randomBytes(16).toString('hex');
    await writeFile(path.join(root, 'runtime.json'), JSON.stringify({profile: 'yenda-editor-browser-v1', origin,
        secret: randomBytes(32).toString('hex'), password}), {mode: 0o600, flag: 'wx'});
    for (const directory of ['app', 'app/var', 'app/var/log', 'media', 'sessions']) await mkdir(path.join(root, directory), {mode: 0o700});
    for (const entry of ['config', 'src', 'vendor', 'migrations', 'resources', 'composer.json']) await symlink(path.join(repository, entry), path.join(root, 'app', entry));
    const fixture = async (file, phase) => (await run('php', [`tests/fixtures/editor-browser/${file}.php`, root, phase], {cwd: repository, timeout: 30000, signal: abort.signal})).stdout;
    await fixture('state', 'prepare');
    const http = launch(['-d', `session.save_path=${root}/sessions`, '-S', `127.0.0.1:${httpPort}`, '-t', 'public', 'tests/fixtures/editor-browser/router.php'], {YENDA_EDITOR_BROWSER_ROOT: root});
    let worker = launch(['tests/fixtures/editor-browser/notification-server.php', root, String(wsPort)]);
    await until(() => {http.check(); return fetch(origin+'/api/browser/session', {signal: AbortSignal.timeout(1000)}).then(r => r.status === 200, () => false);}, 'HTTP startup', 20000);
    await until(() => worker.check().includes('websocket listening'), 'Amp worker startup', 20000);
    const foreignHostStatus = await new Promise((resolve, reject) => {
        const call = httpRequest(origin+'/api/browser/session', {headers: {Host: 'foreign.example'}}, response => {
            response.resume(); resolve(response.statusCode);
        });
        call.on('error', reject); call.setTimeout(2000, () => call.destroy()); call.end();
    });
    assert.equal(foreignHostStatus, 421);
    const rejectedUpgrade = (route, headers = {}) => new Promise((resolve, reject) => {
        const call = httpRequest(origin+route, {headers: {Connection: 'Upgrade', Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'), ...headers}}, response => {
            response.resume(); resolve(response.statusCode);
        });
        call.on('error', reject); call.setTimeout(2000, () => call.destroy(new Error('Upgrade refusal timed out'))); call.end();
    });
    assert.equal(await rejectedUpgrade('/not-a-notification'), 404);
    assert.equal(await rejectedUpgrade('/api/legacy/notification', {Origin: 'https://foreign.example'}), 403);
    async function request(session, method, route, body) {
        const response = await fetch(origin+route, {method, headers: {'Content-Type': 'application/json',
            ...(session.cookie ? {Cookie: session.cookie} : {}), ...(session.csrf ? {'X-Yenda-CSRF-Token': session.csrf} : {})},
            ...(body === undefined ? {} : {body: JSON.stringify(body)}), signal: AbortSignal.timeout(5000)});
        for (const cookie of response.headers.getSetCookie()) session.cookie = cookie.split(';')[0];
        const text = await response.text(); return {status: response.status, data: text ? JSON.parse(text) : null};
    }
    async function login(username) {
        const session = {};
        const bootstrap = await request(session, 'GET', '/api/browser/session'); assert.equal(bootstrap.status, 200);
        assert.match(session.cookie, /^YENDA_TEST_[a-f0-9]{20}=/);
        session.csrf = bootstrap.data.csrfToken;
        const response = await request(session, 'POST', '/api/browser/session', {username, password}); assert.equal(response.status, 200);
        session.csrf = response.data.csrfToken; session.credentials = 'session:'+response.data.notificationToken;
        return session;
    }
    async function connect(credentials, projectID = 1) {
        const ws = new WebSocket(origin.replace('http:', 'ws:')+'/api/legacy/notification');
        const peer = {ws, events: [], closed: null}; sockets.push(peer);
        ws.addEventListener('message', e => peer.events.push(JSON.parse(e.data)));
        ws.addEventListener('close', e => {peer.closed = e.code;});
        ws.addEventListener('error', () => {});
        await until(() => {worker.check(); return ws.readyState === WebSocket.OPEN;}, 'socket open');
        peer.subscribe = id => ws.send(JSON.stringify({credentials, request: 'subscribe-project', projectID: id}));
        peer.subscribe(projectID); return peer;
    }
    const guest = await login('browser_guest'), admin = await login('browser_admin'), outsider = await login('browser_outsider');
    const ids = JSON.parse(await readFile(path.join(root, 'entities.json'), 'utf8'));
    await connect(admin.credentials);
    // Actual browser service-manager transport, running over Node's native socket;
    // not a rendered-browser claim and not an imitation of the retry implementation.
    const manager = Object.create(YLServiceManager.prototype), received = [];
    Object.assign(manager, {_state: 2, _browserSessionActive: true,
        _browserNotificationToken: guest.credentials.slice('session:'.length),
        _notificationURL: origin.replace('http:', 'ws:')+'/api/legacy/notification',
        _project: new YLProject({id: 1, defLang: {id: 'de'}, languages: [], metadata: [], preferences: [], templates: []}),
        receiveNotification: event => received.push(JSON.parse(event.data))});
    managers.push(manager);
    manager.sendNotification('subscribe-project', 1);
    const hasPresence = () => received.some(e => ['project-subscribers', 'subscribe-project'].includes(e.message));
    await until(hasPresence, 'manager initial subscription');
    const originalSocket = manager.notificationSocket;
    received.length = 0;
    await stop(worker);
    worker = launch(['tests/fixtures/editor-browser/notification-server.php', root, String(wsPort)]);
    await until(() => worker.check().includes('websocket listening'), 'restarted Amp worker', 20000);
    const restartedObserver = await connect(admin.credentials);
    await until(() => manager.notificationSocket !== originalSocket && hasPresence(),
        'automatic service-manager resubscription after worker restart', 12000);
    const repaired = await request(admin, 'PATCH', '/api/legacy/updateLayerProperties', {id: ids.layer11, red: 74});
    assert.equal(repaired.status, 200);
    await until(() => received.some(e => e.message === 'update-element' && e.data.id === ids.layer11),
        'cross-user delivery resumes after restart');
    manager._browserNotificationToken = 'invalid-after-restart'; manager._reconnectNotificationSocket();
    await until(() => manager._notificationConnection.blocked, 'manager stops on real policy refusal');
    assert.equal(manager._notificationConnection.retryTimer, null);
    assert.equal(manager.isBrowserSessionActive(), true, 'notification refusal alone does not log out an HTTP session');
    assert.equal((await request(guest, 'GET', '/api/browser/session')).status, 200);
    manager._applyRefreshedBrowserSession({csrfToken: guest.csrf, notificationToken: guest.credentials.slice('session:'.length)});
    received.length = 0;
    await until(() => received.some(e => e.message === 'project-subscribers'), 'fresh credentials resume refused connection');
    manager.sendNotification('subscribe-project', 0);
    assert.equal(manager.notificationSocket, null);
    restartedObserver.ws.close();
    const reader = await connect(guest.credentials), writer = await connect(admin.credentials);
    await until(() => writer.events.some(e => e.message === 'project-subscribers'), 'cross-user presence');
    const observer = await connect(`sysop:${password}`);
    await until(() => observer.events.some(e => e.message === 'project-subscribers'), 'legacy sysop without explicit role');
    const denied = await connect(outsider.credentials);
    await until(() => denied.closed === 1008, 'authenticated nonmember refusal'); assert.deepEqual(denied.events, []);
    const missing = await connect(admin.credentials, 999999);
    await until(() => missing.closed === 1008, 'missing project refusal'); assert.deepEqual(missing.events, []);
    const invalid = await connect('not-a-valid-credential');
    await until(() => invalid.closed === 1008, 'invalid credential refusal'); assert.deepEqual(invalid.events, []);
    const expired = JSON.parse(await fixture('notification-state', 'expired-token'));
    const expiredPeer = await connect('session:'+expired.token);
    await until(() => expiredPeer.closed === 1008, 'expired token refusal'); assert.deepEqual(expiredPeer.events, []);
    const update = async red => {
        const response = await request(admin, 'PATCH', '/api/legacy/updateLayerProperties', {id: ids.layer11, red});
        assert.equal(response.status, 200); assert.equal(response.data, true);
    };
    await update(81);
    await until(() => reader.events.some(e => e.message === 'update-element'), 'HTTP write → outbox → second-user socket');
    const event = reader.events.find(e => e.message === 'update-element');
    assert.equal(event.from.username, 'browser_admin'); assert.equal(event.projectID, 1);
    assert.equal(event.data.id, ids.layer11); assert.equal(event.data.label, 'Front region 1'); assert.equal(event.data.relatedID, ids.view1);
    assert.equal(writer.events.some(e => e.message === 'update-element'), false, 'no own-account echo');
    reader.subscribe(2);
    await until(() => writer.events.some(e => e.message === 'unsubscribe-project' && e.from.username === 'browser_guest'), 'project switch');
    reader.events.length = 0; observer.events.length = 0;
    await update(82);
    await until(() => observer.events.some(e => e.message === 'update-element'), 'second event delivered');
    assert.equal(reader.events.some(e => e.projectID === 1), false, 'no previous-project disclosure');
    reader.subscribe(1);
    await until(() => reader.events.some(e => e.message === 'project-subscribers'), 'resubscribe');
    await fixture('notification-state', 'revoke-guest');
    await until(() => reader.closed === 1008, 'membership revocation without another edit');
    const removed = await connect(guest.credentials);
    await until(() => removed.closed === 1008, 'revoked member reconnect refused'); assert.deepEqual(removed.events, []);
    assert.equal((await request(admin, 'DELETE', '/api/browser/session')).status, 204);
    await until(() => writer.closed === 1008, 'logout revokes already-open socket');
    const legacy = await connect(`browser_user:${password}`);
    await until(() => legacy.events.some(e => e.message === 'project-subscribers'), 'legacy member subscription');
    await fixture('notification-state', 'rotate-password');
    await until(() => legacy.closed === 1008, 'legacy credential rotation');
    const oldPassword = await connect(`browser_user:${password}`);
    await until(() => oldPassword.closed === 1008, 'old credentials refused despite warmed ORM');
    const newPassword = await connect(`browser_user:${password}-changed`);
    await until(() => newPassword.events.some(e => e.message === 'project-subscribers'), 'new credentials accepted without worker restart');
    await fixture('notification-state', 'break-access-store');
    await until(() => newPassword.closed === 1008, 'unavailable authorization storage fails closed');
    console.log('PASS: service-manager recovery after real Amp restart, refusal/credential renewal, real HTTP/Amp cross-user typed delivery, project isolation, Guest/sysop/legacy access, invalid/expired credentials, membership/logout/password revocation and fail-closed storage.');
} finally {
    clearTimeout(timeout);
    for (const manager of managers) manager._notificationConnection?.stop();
    for (const {ws} of sockets) if (ws.readyState === WebSocket.OPEN) ws.close();
    await gateway?.close();
    for (const record of children.reverse()) await stop(record);
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
    // Only this process's newly allocated private synthetic fixture, never inputs.
    await rm(root, {recursive: true, force: true});
}
