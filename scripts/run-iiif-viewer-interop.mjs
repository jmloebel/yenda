#!/usr/bin/env node

import {createHash, randomBytes} from 'node:crypto';
import {chmodSync, createReadStream, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync} from 'node:fs';
import {createServer, request as httpRequest} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname, extname, join, normalize, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn, spawnSync} from 'node:child_process';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Temporary synthetic fixture only: never point this harness at research storage.
let testRoot = null;
const harnessRoot = join(repositoryRoot, 'tests', 'interop');
const miradorRoot = join(repositoryRoot, 'public', 'libs');
const universalViewerRoot = join(harnessRoot, 'node_modules', 'universalviewer', 'dist');
const host = '127.0.0.1';
const interopPort = parsePort('--port', 8099);
const upstreamPort = parsePort('--upstream-port', interopPort + 1);
const origin = `http://${host}:${interopPort}`;
const upstreamOrigin = `http://${host}:${upstreamPort}`;
const keepFixture = process.argv.includes('--keep-fixture');
testRoot = realpathSync(mkdtempSync(join(tmpdir(), 'yenda-iiif-viewer-interop-')));
const password = randomBytes(24).toString('base64url');
const username = `interop-${randomBytes(8).toString('hex')}`;
const applicationEnvironment = {
    ...process.env,
    APP_ENV: 'test',
    APP_DEBUG: '1',
    APP_SECRET: `iiif-viewer-interop-${randomBytes(16).toString('hex')}`,
    DATABASE_URL: `sqlite:///${join(testRoot, 'interop.sqlite')}`,
    LOCK_DSN: 'flock',
    YENDA_STORAGE_DIR: join(testRoot, 'storage'),
    YENDA_CANONICAL_ORIGIN: origin,
	YENDA_PUBLICATION_ENABLED: '1',
	YENDA_PUBLIC_IIIF_ENABLED: '1',
    YENDA_PUBLICATION_ORIGIN: origin,
    YENDA_PUBLICATION_STORAGE_DIR: join(testRoot, 'publication-artifacts'),
    YENDA_PUBLICATION_MIN_FREE_BYTES: '1',
    YENDA_INTEROP_PASSWORD: password,
    YENDA_INTEROP_USERNAME: username,
};

for (const requiredPath of [miradorRoot, universalViewerRoot, join(repositoryRoot, 'vendor', 'autoload.php')]) {
    if (!existsSync(requiredPath)) {
        fail(`Missing harness dependency: ${requiredPath}. Run npm ci and npm run iiif:viewer-install (synthetic tests only).`);
    }
}

const fixtureProcess = spawnSync(
    'php',
    [join(repositoryRoot, 'tests', 'php', 'iiif_viewer_interop_fixture.php'), testRoot, origin],
    {cwd: repositoryRoot, env: applicationEnvironment, encoding: 'utf8'}
);
if (fixtureProcess.status !== 0) {
    process.stderr.write(fixtureProcess.stderr || fixtureProcess.stdout);
    fail('Could not create the synthetic interoperability fixture.');
}
let runtimeFixture;
try {
    const marker = '__YENDA_INTEROP_FIXTURE__';
    const markerOffset = fixtureProcess.stdout.lastIndexOf(marker);
    if (markerOffset === -1) throw new Error('fixture marker missing');
    runtimeFixture = JSON.parse(fixtureProcess.stdout.slice(markerOffset + marker.length));
} catch (error) {
    fail(`Fixture returned invalid JSON: ${error.message}`);
}
const initialFingerprint = fingerprintFixture(testRoot);

const phpServer = spawn(
    'php',
    ['-S', `${host}:${upstreamPort}`, '-t', 'public', 'tests/interop/symfony-router.php'],
    {cwd: repositoryRoot, env: applicationEnvironment, stdio: ['ignore', 'pipe', 'pipe']}
);
phpServer.stdout.on('data', (chunk) => process.stdout.write(`[symfony] ${chunk}`));
phpServer.stderr.on('data', (chunk) => {
    const message = String(chunk);
    if (/(?:\[(?:error|critical|warning)\]|PHP (?:Fatal|Warning))/i.test(message)) {
        process.stderr.write(`[symfony] ${message}`);
    }
});
phpServer.on('exit', (code, signal) => {
    if (!shuttingDown) {
        process.stderr.write(`Symfony test server exited unexpectedly (${signal || code}).\n`);
        shutdown(1);
    }
});

let shuttingDown = false;
const harnessServer = createServer((request, response) => {
    const url = new URL(request.url || '/', origin);
	if (url.pathname === '/favicon.ico') {
		response.writeHead(204, {'Cache-Control': 'no-store'});
		return response.end();
	}
    if (url.pathname === '/interop/runtime.json') {
        return sendJson(response, runtimeFixture);
    }
    if (url.pathname === '/interop/fingerprint.json') {
        const current = fingerprintFixture(testRoot);
        return sendJson(response, {
            unchanged: current === initialFingerprint,
            lifecycleMutationExpected: true,
            before: initialFingerprint,
            after: current,
        });
    }
    const staticRoute = resolveStaticRoute(url.pathname);
    if (staticRoute !== null) {
        return sendFile(response, staticRoute);
    }
    proxyToSymfony(request, response);
});

harnessServer.on('clientError', (_error, socket) => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'));
harnessServer.listen(interopPort, host, async () => {
    try {
        await waitForSymfony();
        process.stdout.write([
            '',
            'Yenda IIIF viewer interoperability harness is ready.',
            `Landing page:      ${origin}/interop/`,
            `Shipped Mirador:  ${origin}/interop/mirador/`,
            `Universal Viewer:  ${origin}/interop/universal-viewer/`,
            `Synthetic project: ${runtimeFixture.projectId}`,
            `Temporary state:   ${testRoot}`,
            'The server is bound to 127.0.0.1 and is not a production route.',
            '',
        ].join('\n'));
    } catch (error) {
        process.stderr.write(`${error.message}\n`);
        shutdown(1);
    }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => shutdown(0));
}

function parsePort(flag, fallback) {
    const index = process.argv.indexOf(flag);
    if (index === -1) return fallback;
    const port = Number.parseInt(process.argv[index + 1] || '', 10);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        fail(`${flag} must be an unprivileged TCP port.`);
    }
    return port;
}

function resolveStaticRoute(pathname) {
    const routes = new Map([
        ['/interop/', join(harnessRoot, 'index.html')],
        ['/interop/mirador/', join(harnessRoot, 'mirador.html')],
        ['/interop/universal-viewer/', join(harnessRoot, 'universal-viewer.html')],
        ['/interop/viewer-common.js', join(harnessRoot, 'viewer-common.js')],
        ['/interop/viewer.css', join(harnessRoot, 'viewer.css')],
        // Exercise the real page and its CSP without routing static HTML through
        // Symfony Runtime on PHP's built-in test server. No general file serving.
        ['/app/iiif-viewer/index.html', join(repositoryRoot, 'public/app/iiif-viewer/index.html')],
        ['/app/iiif-viewer/viewer.js', join(repositoryRoot, 'public/app/iiif-viewer/viewer.js')],
        ['/app/iiif-viewer/viewer.css', join(repositoryRoot, 'public/app/iiif-viewer/viewer.css')],
        ['/libs/mirador.min.js', join(miradorRoot, 'mirador.min.js')],
        ['/libs/mirador.min.js.map', join(miradorRoot, 'mirador.min.js.map')],
    ]);
    if (routes.has(pathname)) return routes.get(pathname);
    if (pathname.startsWith('/interop/assets/mirador/')) {
        return safeAsset(miradorRoot, pathname.slice('/interop/assets/mirador/'.length));
    }
    if (pathname.startsWith('/interop/assets/universalviewer/')) {
        return safeAsset(universalViewerRoot, pathname.slice('/interop/assets/universalviewer/'.length));
    }
    return pathname.startsWith('/interop/') ? false : null;
}

function safeAsset(root, requestPath) {
    const candidate = resolve(root, normalize(requestPath));
    return candidate.startsWith(`${resolve(root)}/`) && existsSync(candidate) && statSync(candidate).isFile()
        ? candidate
        : false;
}

function sendFile(response, path) {
    if (path === false || !existsSync(path) || !statSync(path).isFile()) {
        response.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'});
        return response.end('Not found');
    }
    const types = {
        '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
        '.ico': 'image/x-icon', '.js': 'text/javascript; charset=utf-8',
        '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
        '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff': 'font/woff', '.woff2': 'font/woff2',
    };
    response.writeHead(200, {
        'Content-Type': types[extname(path).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
    });
    createReadStream(path).pipe(response);
}

function sendJson(response, value) {
    response.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
    });
    response.end(JSON.stringify(value));
}

function proxyToSymfony(incoming, outgoing) {
    const headers = {...incoming.headers, host: `${host}:${upstreamPort}`};
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    const upstream = httpRequest(`${upstreamOrigin}${incoming.url || '/'}`, {
        method: incoming.method,
        headers,
    }, (response) => {
        const responseHeaders = {...response.headers};
        outgoing.writeHead(response.statusCode || 502, responseHeaders);
        response.pipe(outgoing);
    });
    upstream.on('error', (error) => {
        if (!outgoing.headersSent) outgoing.writeHead(502, {'Content-Type': 'text/plain; charset=utf-8'});
        outgoing.end(`Local Symfony proxy error: ${error.message}`);
    });
    incoming.pipe(upstream);
}

async function waitForSymfony() {
    for (let attempt = 0; attempt < 40; attempt += 1) {
        const status = await new Promise((resolveStatus) => {
            const probe = httpRequest(`${upstreamOrigin}/api/browser/session`, {method: 'GET'}, (response) => {
                response.resume();
                resolveStatus(response.statusCode || 0);
            });
            probe.on('error', () => resolveStatus(0));
            probe.end();
        });
        if (status === 200) return;
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
    throw new Error('Symfony test server did not become ready.');
}

function fingerprintFixture(root) {
    const files = walk(root).sort();
    const hash = createHash('sha256');
    for (const path of files) {
        hash.update(relative(root, path));
        hash.update(readFileSync(path));
    }
    return hash.digest('hex');
}

function walk(root) {
    if (!existsSync(root)) return [];
    const entries = statSync(root).isDirectory() ? readdirSync(root) : [];
    return entries.flatMap((entry) => {
        const path = join(root, entry);
        return statSync(path).isDirectory() ? walk(path) : [path];
    });
}

function shutdown(exitCode) {
    if (shuttingDown) return;
    shuttingDown = true;
    harnessServer.close();
    phpServer.kill('SIGTERM');
    const finalFingerprint = existsSync(testRoot) ? fingerprintFixture(testRoot) : 'missing';
    process.stdout.write(`Synthetic fixture lifecycle: ${finalFingerprint === initialFingerprint ? 'UNCHANGED (no lifecycle change completed)' : 'CHANGED (expected after deliberate test publication)'}\n`);
    if (!keepFixture) {
        makeFixtureRemovable(testRoot);
        rmSync(testRoot, {recursive: true, force: true});
    }
    process.exit(exitCode);
}

function fail(message) {
    process.stderr.write(`${message}\n`);
    if (testRoot !== null && existsSync(testRoot)) {
        makeFixtureRemovable(testRoot);
        rmSync(testRoot, {recursive: true, force: true});
    }
    process.exit(1);
}

function makeFixtureRemovable(path) {
    if (!existsSync(path)) return;
    const stat = statSync(path);
    if (!stat.isDirectory()) {
        chmodSync(path, 0o600);
        return;
    }
    chmodSync(path, 0o700);
    for (const entry of readdirSync(path)) makeFixtureRemovable(join(path, entry));
}
