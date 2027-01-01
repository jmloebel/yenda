#!/usr/bin/env node
// Synthetic loopback-only check. No application, database or credentials.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve, sep, extname} from 'node:path';

if (process.argv.length !== 2) throw new Error('No host, root or credentials may be supplied.');
const root = fileURLToPath(new URL('../', import.meta.url));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.woff2': 'font/woff2'};
const server = createServer(async (request, response) => {
    try {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        const fixture = {'/': 'index.html', '/check.js': 'check.js', '/mirador.html': 'mirador.html', '/mirador-check.js': 'mirador-check.js'}[pathname];
        const publicAsset = /^\/(?:libs|models)\//.test(pathname)
            || ['/js/gui/LayerSmartSelectionTool.js', '/js/vendor/SummernoteJQuery4Compat.js'].includes(pathname);
        if (request.method !== 'GET' || (!fixture && !publicAsset) || /%|\\/.test(pathname)) {
            response.writeHead(404).end(); return;
        }
        const base = resolve(root, fixture ? 'tests/fixtures/browser-dependencies' : 'public');
        const file = resolve(base, fixture ?? pathname.slice(1));
        if (!file.startsWith(base + sep)) { response.writeHead(404).end(); return; }
        const bytes = await readFile(file);
        response.writeHead(200, {
            'Content-Type': types[extname(file)] ?? 'application/octet-stream',
            'Cache-Control': 'no-store',
            'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:",
        }).end(bytes);
    } catch { response.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1', () => console.log(`Synthetic dependency check: http://127.0.0.1:${server.address().port}/`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close());
