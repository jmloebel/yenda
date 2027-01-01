#!/usr/bin/env node
// Real loopback HTTPS -> Apache -> FPM -> Symfony/native PHP sessions; synthetic data only.
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, realpath, mkdir, readFile, writeFile, rename, symlink, rm, access} from 'node:fs/promises';
import {randomBytes, createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {request as httpsRequest} from 'node:https';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {apacheQualificationSite, dockerApacheQualificationSite, createNativeHttpRelease, writeNativeHttpFpm, nativeQualificationSetup} from './lib/native-http-fixture.mjs';

const dockerSite = process.argv[2] === '--docker-site';
if (process.argv.length > (dockerSite ? 3 : 2)) throw new Error('No host, database, installation path or credentials are accepted.');
if (process.getuid?.() === 0) throw new Error('Run this isolated qualification as a non-root developer, never with sudo.');
const repository = fileURLToPath(new URL('../', import.meta.url));
const root = await mkdtemp(path.join(await realpath(tmpdir()), 'yenda-native-http-'));
const controller = new AbortController();
const interrupt = () => controller.abort(new Error('Native HTTP qualification interrupted.'));
process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
const run = async (command, args) => (await promisify(execFile)(command, args, {cwd: repository, signal: controller.signal, timeout: 60000, maxBuffer: 1024 * 1024})).stdout;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const children = new Set();
let completed = false, certificate, origin, fpm, apache;
async function stop(child) {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise(resolve => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
        child.kill('SIGTERM');
    });
}
function start(command, args) {
    const child = spawn(command, args, {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
    children.add(child); child.output = '';
    child.on('error', error => { child.bootError = error; });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { child.output = (child.output + bytes).slice(-8192); });
    return child;
}
async function waitFor(check) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
        controller.signal.throwIfAborted();
        for (const child of [apache, fpm]) {
            if (child?.bootError) throw child.bootError;
            if (child && (child.exitCode !== null || child.signalCode !== null)) throw new Error(`Owned service exited: ${child.output}`);
        }
        if (await check()) return;
        await pause(100);
    }
    throw new Error('Native HTTP readiness timed out.');
}
async function freePort() {
    const server = createServer();
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}
function request(route, {method = 'GET', cookie = '', csrf = '', body, headers = {}} = {}) {
    assert.ok(route.startsWith('/') && !route.startsWith('//'), 'Only this fixture origin is permitted.');
    return new Promise((resolve, reject) => {
        const data = body === undefined ? undefined : JSON.stringify(body);
        const req = httpsRequest(origin + route, {method, ca: certificate, signal: controller.signal,
            headers: {'Accept': 'application/json', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty',
                ...(cookie ? {'Cookie': cookie} : {}), ...(csrf ? {'X-Yenda-CSRF-Token': csrf} : {}),
                ...(data ? {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data)} : {}), ...headers}}, response => {
            let text = '';
            response.on('data', chunk => { text += chunk; if (text.length > 2 * 1024 * 1024) req.destroy(new Error('Oversized fixture response.')); });
            response.on('end', () => resolve({status: response.statusCode, headers: response.headers, text,
                json: () => JSON.parse(text), cookie: response.headers['set-cookie']?.find(value => value.startsWith('YENDASESSID='))?.split(';')[0]}));
        });
        req.setTimeout(10000, () => req.destroy(new Error('Native HTTPS request timed out.')));
        req.on('error', reject); req.end(data);
    });
}
const state = (release, phase) => run('php', ['tests/fixtures/native-http/state.php', release, phase]);
async function activate(release) {
    const next = path.join(root, 'next'); await symlink(release, next); await rename(next, path.join(root, 'current'));
}
async function fingerprint() {
    return createHash('sha256').update(await readFile(path.join(root, 'shared/database.sqlite'))).digest('hex');
}
try {
    console.error('Preparing owned native HTTPS releases and production-configured PHP sessions…');
    for (const directory of ['releases', 'shared/var', 'shared/sessions', 'shared/media', 'apache-runtime']) await mkdir(path.join(root, directory), {recursive: true, mode: 0o700});
    const port = await freePort(); origin = `https://127.0.0.1:${port}`;
    const runtime = {profile: 'yenda-native-http-v1', origin, secret: randomBytes(32).toString('hex'), password: randomBytes(24).toString('hex')};
    await writeFile(path.join(root, 'runtime.json'), JSON.stringify(runtime), {mode: 0o600, flag: 'wx'});
    const a = await createNativeHttpRelease(repository, root, 'a');
    const b = await createNativeHttpRelease(repository, root, 'b');
    await state(a, 'prepare');
    const initial = await fingerprint();
    await state(a, 'warm'); await state(b, 'warm');
    await activate(a);

    const setup = await nativeQualificationSetup(repository);
    const fpmConfig = await writeNativeHttpFpm(setup, root);
    const fpmBinary = process.env.YENDA_TEST_FPM_BINARY || 'php-fpm';
    fpm = start(fpmBinary, ['--nodaemonize', '--fpm-config', fpmConfig]);
    await waitFor(async () => access(path.join(root, 'fpm.sock')).then(() => true, () => false));
    await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(root, 'key.pem'),
        '-out', path.join(root, 'certificate.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost', '-addext', 'basicConstraints=critical,CA:FALSE']);
    certificate = await readFile(path.join(root, 'certificate.pem'));
    const apacheBinary = process.env.YENDA_TEST_APACHE_BINARY || 'httpd';
    const apacheVersion = await run(apacheBinary, ['-V']);
    const compiled = await run(apacheBinary, ['-l']);
    const apacheRoot = apacheVersion.match(/HTTPD_ROOT="([^"]+)"/)?.[1];
    let modules;
    for (const candidate of [process.env.YENDA_TEST_APACHE_MODULE_DIR, apacheRoot && path.join(apacheRoot, 'lib/httpd/modules'), apacheRoot && path.join(apacheRoot, 'modules'), '/usr/lib/apache2/modules', '/usr/libexec/apache2'].filter(Boolean)) {
        if (await access(path.join(candidate, 'mod_proxy_fcgi.so')).then(() => true, () => false)) { modules = candidate; break; }
    }
    assert.ok(modules, 'Apache modules not found; specify YENDA_TEST_APACHE_MODULE_DIR.');
    const names = ['mpm_prefork', 'unixd', 'authz_core', 'dir', 'mime', 'rewrite', 'headers', 'setenvif', 'log_config', 'proxy', 'proxy_fcgi', 'ssl', 'socache_shmcb'];
    const loads = names.filter(name => !compiled.includes(`mod_${name}.c`)).map(name => `LoadModule ${name}_module "${modules}/mod_${name}.so"`).join('\n');
    await writeFile(path.join(root, 'mime.types'), 'text/html html\ntext/css css\ntext/javascript js mjs\napplication/json json\nimage/svg+xml svg\n');
    const config = path.join(root, 'httpd.conf');
    const site = dockerSite ? dockerApacheQualificationSite(await readFile(path.join(repository, 'docker/apache/yenda.conf'), 'utf8'), root, port)
        : apacheQualificationSite(setup, root, port);
    await writeFile(config, `ServerRoot "${root}"\n${loads}\nDefaultRuntimeDir "${root}/apache-runtime"\nPidFile "${root}/apache.pid"\nListen 127.0.0.1:${port}\nServerName 127.0.0.1\nUser #${process.getuid()}\nGroup #${process.getgid()}\nServerLimit 16\nStartServers 4\nMinSpareServers 4\nMaxSpareServers 8\nMaxRequestWorkers 16\nKeepAliveTimeout 1\nSSLSessionCache "shmcb:${root}/apache-runtime/ssl_cache(512000)"\nLogFormat "%m %U %>s" combined\nErrorLog "${root}/apache.log"\nLogLevel warn\nTypesConfig "${root}/mime.types"\n${site}\n`);
    await run(apacheBinary, ['-t', '-f', config]);
    apache = start(apacheBinary, ['-DFOREGROUND', '-f', config]);
    await waitFor(async () => request('/api/browser/session').then(result => result.status === 200, () => false));

    const sysopIndex = await readFile(path.join(repository, 'public/sysop/index.html'), 'utf8');
    for (const route of ['/sysop/', '/sysop/index.html']) {
        const response = await request(route);
        assert.equal(response.status, 200, `${route}: ${response.text}`);
        assert.equal(response.text, sysopIndex);
        assert.match(response.headers['content-type'], /text\/html/);
    }
    const sysopRedirect = await request('/sysop');
    assert.ok([301, 308].includes(sysopRedirect.status));
    assert.equal(new URL(sysopRedirect.headers.location, origin).pathname, '/sysop/');
    for (const route of ['/sysop/app.js', '/sysop/style.css', '/js/YLServiceManager.js']) assert.equal((await request(route)).status, 200, route);
    assert.equal((await request('/')).status, 200, 'Symfony PHP front controller remains the root index.');
    assert.equal((await request('/api/legacy/sysopGetUsers')).status, 401, 'Public Sysop shell does not authorize its API.');

    const bootstrap = await request('/api/browser/session');
    assert.equal(bootstrap.headers['x-yenda-qualification-sapi'], 'fpm-fcgi');
    assert.equal(bootstrap.json().authenticated, false);
    assert.match(bootstrap.headers['cache-control'], /no-store/);
    assert.match(bootstrap.headers['cache-control'], /private/);
    const cookieHeader = bootstrap.headers['set-cookie'].find(value => value.startsWith('YENDASESSID='));
    for (const attribute of [/; secure/i, /; httponly/i, /; samesite=strict/i]) assert.match(cookieHeader, attribute);
    assert.doesNotMatch(cookieHeader, /Max-Age=|Expires=/i, 'Browser-session cookie must not become a persistent login cookie.');
    const preAuth = bootstrap.cookie, anonymousCsrf = bootstrap.json().csrfToken;
    const denied = await request('/api/legacy/getProjects');
    assert.equal(denied.status, 401); assert.equal(denied.headers['www-authenticate'], undefined);
    const loginBody = {username: 'native_http', password: runtime.password};
    assert.equal((await request('/api/browser/session', {method: 'POST', cookie: preAuth, body: loginBody})).status, 403);
    assert.equal((await request('/api/browser/session', {method: 'POST', cookie: preAuth, csrf: anonymousCsrf, body: {...loginBody, password: 'wrong'}})).status, 401);
    const login = await request('/api/browser/session', {method: 'POST', cookie: preAuth, csrf: anonymousCsrf, body: loginBody});
    assert.equal(login.status, 200, login.text); assert.equal(login.json().authenticated, true);
    const cookie = login.cookie, csrf = login.json().csrfToken;
    assert.equal((await request('/api/legacy/sysopGetUsers', {cookie, csrf})).status, 403, 'A signed-in non-Sysop cannot use the Sysop API.');
    assert.ok(cookie && cookie !== preAuth); assert.notEqual(csrf, anonymousCsrf);
    assert.equal(login.headers['www-authenticate'], undefined);
    const legacyCsrf = await request('/api/legacy/getProjects', {cookie});
    assert.equal(legacyCsrf.status, 403); assert.equal(legacyCsrf.headers['x-yenda-csrf'], 'invalid');
    const projects = await request('/api/legacy/getProjects', {cookie, csrf});
    assert.equal(projects.status, 200); assert.equal(projects.json().length, 2);
    assert.equal((await request('/api/legacy/getProjects', {cookie, csrf, headers: {Authorization: 'Basic '+Buffer.from('native_http:stale').toString('base64')}})).status, 200);
    assert.equal((await request('/api/legacy/authenticate', {headers: {Authorization: 'Basic '+Buffer.from('native_http:'+runtime.password).toString('base64')}})).status, 200);
    const fanout = await Promise.all([1, 2].flatMap(id => ['getGroups', 'getImportGroup', 'getTrashGroup'].flatMap(method => [request(`/api/legacy/${method}/${id}`, {cookie, csrf}), request(`/api/legacy/${method}/${id}`, {cookie, csrf})])));
    for (const result of fanout) { assert.equal(result.status, 200, result.text); assert.equal(result.headers['www-authenticate'], undefined); }
    const outsider = await request('/api/legacy/getGroups/3', {cookie, csrf});
    assert.ok([403, 404].includes(outsider.status), `Nonmember response ${outsider.status}`);
    assert.equal((await request('/api/browser/session', {method: 'DELETE', cookie, csrf: anonymousCsrf})).status, 403);
    const native = JSON.parse(await state(a, 'verify'));
    assert.ok(native.nativeSessions > 0 && native.hasAuthenticationRecord && native.tokenFiles > 0);

    const blocked = await request('/api/browser/session');
    const attempt = n => request('/api/browser/session', {method: 'POST', cookie: blocked.cookie, csrf: blocked.json().csrfToken, body: {username: 'blocked_fixture', password: `guess-${n}`}});
    for (let i = 0; i < 5; i++) assert.equal((await attempt(i)).status, 401);
    const limited = await attempt(5); assert.equal(limited.status, 429); assert.ok(Number(limited.headers['retry-after']) > 0);
    console.error('Native login and project fan-out passed; checking release switch, outage, rollback and revocation…');
    await activate(b);
    fpm.kill('SIGUSR2'); // The native deployment's graceful FPM reload semantics.
    await waitFor(async () => request('/api/browser/session', {cookie, csrf}).then(result => result.headers['x-yenda-qualification-release'] === 'b', () => false));
    const afterSwitch = await request('/api/browser/session', {cookie, csrf});
    assert.equal(afterSwitch.json().authenticated, true); assert.equal(afterSwitch.json().csrfToken, csrf);
    assert.equal((await attempt(6)).status, 429, 'Release switch must not clear failed-login history.');
    assert.equal((await request('/api/legacy/getProjects', {cookie, csrf})).status, 200);
    await stop(fpm);
    const outage = await request('/api/legacy/getProjects', {cookie, csrf});
    assert.equal(outage.status, 503); assert.equal(outage.headers['www-authenticate'], undefined); assert.equal(outage.headers['set-cookie'], undefined);
    fpm = start(fpmBinary, ['--nodaemonize', '--fpm-config', fpmConfig]);
    await waitFor(async () => request('/api/browser/session', {cookie, csrf}).then(result => result.status === 200, () => false));
    assert.equal((await request('/api/browser/session', {cookie, csrf})).json().authenticated, true);
    await activate(a); fpm.kill('SIGUSR2');
    await waitFor(async () => request('/api/browser/session', {cookie, csrf}).then(result => result.headers['x-yenda-qualification-release'] === 'a', () => false));
    assert.equal((await request('/api/legacy/getProjects', {cookie, csrf})).status, 200);
    const probe = async (sessionCookie, token) => writeFile(path.join(root, 'probe.json'), JSON.stringify({cookie: sessionCookie, notificationToken: token}), {mode: 0o600});
    await probe(cookie, login.json().notificationToken);
    assert.equal(JSON.parse(await state(a, 'token')).valid, true, 'Notification credential must survive release changes.');
    await state(a, 'renewable');
    const renewed = await request('/api/browser/session', {cookie});
    assert.equal(renewed.json().authenticated, true); assert.equal(renewed.json().csrfToken, csrf);
    assert.notEqual(renewed.json().notificationToken, login.json().notificationToken);
    assert.equal(JSON.parse(await state(a, 'token')).valid, false, 'Renewal must revoke the former notification credential.');
    await probe(cookie, renewed.json().notificationToken);
    assert.equal(JSON.parse(await state(a, 'token')).valid, true);
    const logout = await request('/api/browser/session', {method: 'DELETE', cookie, csrf});
    assert.equal(logout.status, 204);
    assert.equal(JSON.parse(await state(a, 'token')).valid, false, 'Logout must revoke the renewed notification credential.');
    const replay = await request('/api/legacy/getProjects', {cookie, csrf});
    assert.equal(replay.status, 401); assert.equal(replay.headers['www-authenticate'], undefined);
    const relogin = async () => {
        const anonymous = await request('/api/browser/session');
        const result = await request('/api/browser/session', {method: 'POST', cookie: anonymous.cookie, csrf: anonymous.json().csrfToken, body: loginBody});
        assert.equal(result.status, 200); assert.equal(result.json().authenticated, true);
        await probe(result.cookie, result.json().notificationToken);
        return result;
    };
    const expiring = await relogin(); await state(a, 'expired');
    assert.equal((await request('/api/browser/session', {cookie: expiring.cookie})).json().authenticated, false, 'Genuine seven-day inactivity must still expire.');
    assert.equal(JSON.parse(await state(a, 'token')).valid, false);
    const revoked = await relogin(); await state(a, 'revoke');
    await activate(b); fpm.kill('SIGUSR2');
    await waitFor(async () => request('/api/browser/session').then(result => result.headers['x-yenda-qualification-release'] === 'b', () => false));
    assert.equal((await request('/api/browser/session', {cookie: revoked.cookie})).json().authenticated, false, 'Release changes must not undo deliberate account revocation.');
    assert.equal(JSON.parse(await state(b, 'token')).valid, false);
    assert.equal((await request('/sysop')).status, dockerSite ? 301 : 308);
    assert.equal((await request('/sysop/')).status, 200);
    const asset = await request('/js/util/ClientVersion.js'); assert.equal(asset.status, 200);
    if (!dockerSite) assert.match(asset.headers['cache-control'], /no-cache/);
    for (const route of ['/.env', '/.git/config', '/wp-login.php', '/composer.json']) assert.ok([403, 404].includes((await request(route)).status));
    assert.equal(await fingerprint(), initial, 'HTTP/session lifecycle must not change any legacy database byte.');
    completed = true;
    console.log(JSON.stringify({passed: true, apache: apacheVersion.split('\n')[0], php: await run('php', ['-r', 'echo PHP_VERSION;']),
        runtime: 'prod Symfony / native PHP sessions / verified loopback TLS / Apache proxy_fcgi / FPM',
        site: dockerSite ? 'Docker Apache routing (local FPM transport adapter)' : 'native managed Apache routing',
        cookie: 'Secure, HttpOnly, SameSite=Strict, session-only; rotated at login', parallelProjectRequests: fanout.length,
        releaseSwitch: 'A -> B graceful FPM reload -> cold FPM restart -> A rollback; same authenticated session',
        security: 'CSRF, no browser Basic challenge, Java Basic compatibility, limiter continuity, membership, renewable credentials, genuine idle expiry, logout and account revocation',
        legacyDatabaseSha256: initial, scope: 'Synthetic SQLite fixture and current-source release paths; not production, full browser UX, historical-code rollback, WebSockets or signed Docker qualification.'}, null, 2));
} finally {
    await Promise.all([...children].map(stop));
    if (completed) await rm(root, {recursive: true, force: true});
    else console.error(`Native HTTP qualification failed; private synthetic logs retained at ${root}`);
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
}
